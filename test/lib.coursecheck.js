var assert = require('assert');
var fs = require('fs');
var path = require('path');
var checker = require('../lib/lightcourse/courseCheck');
var fields = require('../lib/lightcourse/courseCheckFields');
var results = require('../frontend/src/modules/lightCourseEditor/courseCheckResults');
var dismissals = require('../lib/lightcourse/courseCheckDismissals');

function run(fields, settings) {
  return checker.check(fields.map(function(field, index) {
    return Object.assign({ nodeId: 'node-' + index, componentId: 'text', title: 'Example', field: 'body' }, field);
  }), Object.assign({ variant: 'en-GB', acronymFirstUseOnly: true }, settings));
}

describe('local course checks', function() {
  it('remembers dismissals per course and finding, and makes changed content active', async function() {
    var records = new Map();
    var db = { conn: { db: { collection: function(name) {
      assert.strictEqual(name, 'course_check_dismissals');
      return {
        find: function(query) { return { toArray: async function() {
          return query._id.$in.filter(function(id) { return records.has(id); }).map(function(id) { return { _id: id }; });
        } }; },
        updateOne: async function(query, update) { records.set(query._id, update.$setOnInsert); },
        deleteOne: async function(query) { records.delete(query._id); }
      };
    } } } };
    var fields = [{ nodeId: 'c', field: 'body', location: 'Page / Component', text: 'A  sentence.' }];
    var finding = { nodeId: 'c', componentId: 'c', field: 'body', location: 'Page / Component',
      category: 'Spacing', message: 'Extra spaces', excerpt: 'A  sentence.', _courseCheckSourceIndex: 0 };
    var first = await dismissals.apply(db, 'light', 'course', [finding, finding], fields);
    assert.notStrictEqual(first[0].id, first[1].id);
    assert.strictEqual(first[0]._courseCheckSourceIndex, undefined);
    await dismissals.set(db, 'light', 'course', first[0].id, true);
    var again = await dismissals.apply(db, 'light', 'course', [finding, finding], fields);
    assert.deepStrictEqual(again.map(function(item) { return item.dismissed; }), [true, false]);
    assert.strictEqual((await dismissals.apply(db, 'light', 'other', [finding], fields))[0].dismissed, false);
    assert.strictEqual((await dismissals.apply(db, 'full', 'course', [finding], fields))[0].dismissed, false);
    assert.strictEqual((await dismissals.apply(db, 'light', 'course', [finding],
      [Object.assign({}, fields[0], { text: 'Changed content.' })]))[0].dismissed, false);
    await dismissals.set(db, 'light', 'course', first[0].id, false);
    assert.strictEqual((await dismissals.apply(db, 'light', 'course', [finding], fields))[0].dismissed, false);
    await assert.rejects(dismissals.set(db, 'light', 'course', 'bad', true), /valid finding/);
    await assert.rejects(dismissals.apply(db, 'light', 'course', [finding], []), /matching content field/);
  });

  it('distinguishes content sources even when legacy items lack IDs', function() {
    var fields = dismissals.indexFields([
      { field: 'description', location: 'Resources', text: 'First  text.' },
      { field: 'description', location: 'Resources', text: 'Second  text.' }
    ]);
    var findings = checker.check(fields, { variant: 'en-GB', acronymFirstUseOnly: true })
      .filter(function(item) { return item.category === 'Spacing'; });
    var ids = dismissals.identify(findings, fields);
    fields[1].text = 'Changed  text.';
    var changed = dismissals.identify(findings, fields);
    assert.strictEqual(ids[0].id, changed[0].id);
    assert.notStrictEqual(ids[1].id, changed[1].id);
  });

  it('groups findings and safely escapes spreadsheet formulas and quoted text in CSV', function() {
    var findings = [
      { category: 'Spacing', location: '=1+1', componentId: 'c', uniqueId: 'u', title: 'A "title"',
        field: 'body', message: '+test', excerpt: 'one\ntwo' },
      { category: 'Spacing', message: 'Another finding' },
      { category: 'HTML', message: 'Markup' }
    ];
    assert.deepStrictEqual(results.groups(findings).map(function(item) { return item.findings.length; }), [2, 1]);
    findings[1].dismissed = true;
    var csv = results.csv(findings, ['Category', 'Location', 'ID', 'Unique ID', 'Title', 'Field', 'Finding', 'Excerpt', 'Suggestion', 'Status'],
      { active: 'Active', dismissed: 'Dismissed' });
    assert(csv.includes("\"'=1+1\""));
    assert(csv.includes("\"'+test\""));
    assert(csv.includes('"A ""title"""'));
    assert(csv.includes('"one\ntwo"'));
    assert(csv.includes('"Active"'));
    assert(csv.includes('"Dismissed"'));
  });

  it('escapes course content in the findings display', function() {
    var handlebars = require('handlebars').create();
    handlebars.registerHelper('t', function(key) { return key; });
    var template = handlebars.compile(fs.readFileSync(path.join(__dirname,
      '../frontend/src/modules/lightCourseEditor/templates/lightCourseCheckResults.hbs'), 'utf8'));
    var output = template({ sections: [{ groups: results.groups([{ category: 'HTML', location: '<img src=x onerror=alert(1)>',
      title: '<script>bad</script>', message: 'Review', excerpt: '<script>bad</script>' }]) }] });
    assert(!output.includes('<script>'));
    assert(output.includes('&lt;script&gt;'));
    assert(!output.includes('<img src=x'));
  });

  it('renders separate active and dismissed categories with restore controls', function() {
    var handlebars = require('handlebars').create();
    handlebars.registerHelper('t', function(key) { return key; });
    var template = handlebars.compile(fs.readFileSync(path.join(__dirname,
      '../frontend/src/modules/lightCourseEditor/templates/lightCourseCheckResults.hbs'), 'utf8'));
    var active = { id: 'one', category: 'Spacing', message: 'Active finding' };
    var dismissed = { id: 'two', category: 'Spacing', message: 'Dismissed finding', dismissed: true };
    var output = template({ sections: [
      { groups: results.groups([active]) }, { dismissed: true, groups: results.groups([dismissed]) }
    ] });
    assert(output.indexOf('Active finding') < output.indexOf('<hr>'));
    assert(output.indexOf('Dismissed finding') > output.indexOf('<hr>'));
    assert(output.includes('app.coursecheckdismiss'));
    assert(output.includes('app.coursecheckrestore'));
    assert(output.includes('data-section="dismissed"'));
    assert.strictEqual((output.match(/<details /g) || []).length, 2);
  });

  it('runs checking outside the server event loop and returns failures explicitly', async function() {
    var runner = require('../lib/lightcourse/courseCheckRunner');
    var eventLoopRan = false;
    var result = runner.run([{ text: 'Example  text.', field: 'body', _courseCheckSourceIndex: 7 }],
      { variant: 'en-GB', acronymFirstUseOnly: true });
    await new Promise(function(resolve) { setImmediate(function() { eventLoopRan = true; resolve(); }); });
    assert(eventLoopRan);
    assert((await result).some(function(item) { return item.category === 'Spacing' && item._courseCheckSourceIndex === 7; }));
    await assert.rejects(runner.run([], { variant: 'invalid' }), /UK or US English/);
  });

  it('collects learner content and keeps component location while excluding notes', function(done) {
    var data = {
      title: 'Course',
      pluginSelections: { extensions: ['uniqueId'] },
      contentTree: { children: [{ _id: 'p', type: 'page', title: 'Page', children: [
        { _id: 'a', type: 'article', children: [
          { _id: 'b', type: 'block', children: [
            { _id: 'c', type: 'component', _component: 'text', title: 'Component', body: 'Learner  content',
              uniqueId: 'U1', developerNotes: 'Private notes', children: [] }
          ] }
        ] }
      ] }] },
      glossaryItems: [{ _id: 'g', term: 'Term', description: 'Definition' }],
      resourceItems: [], helpContent: {}
    };
    var db = { retrieve: function(type, query, options, callback) {
      assert.strictEqual(type, 'componenttype');
      callback(null, [{ properties: {} }]);
    } };
    fields.light(data, db, function(error, result) {
      if (error) return done(error);
      var body = result.find(function(field) { return field.nodeId === 'c' && field.field === 'body'; });
      assert(body);
      assert.strictEqual(body.uniqueId, 'U1');
      assert.strictEqual(body.componentId, 'c');
      assert.strictEqual(body.componentType, 'text');
      assert(body.location.includes('Page'));
      assert(result.some(function(field) { return field.location === 'Glossary'; }));
      assert(!result.some(function(field) { return /Notes|uniqueId/.test(field.field); }));
      result = dismissals.indexFields(result);
      var findings = checker.check(result, { variant: 'en-GB', acronymFirstUseOnly: true });
      assert(findings.length > 0);
      assert.strictEqual(dismissals.identify(findings, result).length, findings.length);
      done();
    });
  });

  it('excludes Light Course glossary and resources only from acronym checks', function(done) {
    var data = {
      title: 'Course',
      contentTree: { children: [] },
      glossaryItems: [{ _id: 'g', term: 'LMS', description: 'Learning Management System (LMS)  text.' }],
      resourceItems: [{ _id: 'r', title: 'ERP', description: 'Enterprise Resource Planning (ERP)  text.' }],
      helpContent: { items: [{ _id: 'h', title: 'Support', body: 'Use ERP now.' }] }
    };
    fields.light(data, {}, function(error, extracted) {
      if (error) return done(error);
      var findings = checker.check(extracted, { variant: 'en-GB', acronymFirstUseOnly: true });
      assert(!findings.some(function(item) {
        return item.category === 'Acronyms' && ['Glossary', 'Resources'].includes(item.location);
      }));
      ['Glossary', 'Resources'].forEach(function(location) {
        assert(findings.some(function(item) { return item.category === 'Spacing' && item.location === location; }));
      });
      assert(findings.some(function(item) {
        return item.category === 'Acronyms' && item.location === 'Help' && /ERP/.test(item.message);
      }));
      done();
    });
  });

  it('finds spelling and punctuation issues without checking HTML attributes', function() {
    var findings = run([{ text: '<p>A mispelled word , and  spaces!.</p>' }]);
    assert(findings.some(function(item) { return item.category === 'Spelling' && item.excerpt === 'mispelled'; }));
    assert(findings.some(function(item) { return item.category === 'Spacing'; }));
    assert(findings.some(function(item) { return item.category === 'Punctuation'; }));
    assert(findings.every(function(item) { return item.nodeId === 'node-0' && item.title === 'Example'; }));
  });

  it('checks brackets, visible HTML, Word formatting and malformed markup', function() {
    var findings = run([{ text: '<p class="MsoNormal">Check (this &lt;b&gt; example.</p><strong>Unclosed' }]);
    assert(findings.some(function(item) { return item.category === 'Brackets'; }));
    assert(findings.some(function(item) { return item.category === 'Word formatting'; }));
    assert(findings.filter(function(item) { return item.category === 'HTML'; }).length >= 2);
  });

  it('flags inconsistent bullet punctuation and ellipsis spacing using the majority', function() {
    var findings = run([
      { text: '<ul><li>First point.</li><li>Second point.</li><li>Third point;</li></ul>' },
      { text: '<p>One... Two... Three ...</p>' }
    ]);
    assert(findings.some(function(item) { return item.category === 'Bullet points' && /Third point/.test(item.excerpt); }));
    assert(findings.some(function(item) { return item.category === 'Ellipses' && /Three \.{3}/.test(item.excerpt); }));
  });

  it('checks acronym first use and later expansions, respecting exceptions and disabled settings', function() {
    var fields = [
      { text: '<p>Learning Management System (LMS) is useful.</p>' },
      { text: '<p>Learning Management System (LMS) works with API and PDF.</p>' }
    ];
    var findings = run(fields, { acronymExceptions: ['API'] });
    assert.strictEqual(findings.filter(function(item) { return item.category === 'Acronyms'; }).length, 1);
    assert(!run(fields, { acronymFirstUseOnly: false }).some(function(item) { return item.category === 'Acronyms'; }));
  });

  it('ignores excluded fields for acronym first-use tracking', function() {
    var findings = run([
      { nodeId: 'excluded', skipAcronymCheck: true, text: 'Enterprise Resource Planning (ERP)  text.' },
      { nodeId: 'included', text: 'Use ERP now.' },
      { nodeId: 'excluded-again', skipAcronymCheck: true, text: 'Enterprise Resource Planning (ERP).' }
    ]);
    assert(findings.some(function(item) { return item.category === 'Spacing' && item.nodeId === 'excluded'; }));
    var acronymFindings = findings.filter(function(item) { return item.category === 'Acronyms'; });
    assert.strictEqual(acronymFindings.length, 1);
    assert.strictEqual(acronymFindings[0].nodeId, 'included');
    assert(/first use/.test(acronymFindings[0].message));
  });

  it('only treats an adjacent full term followed by a closing bracket as an expansion', function() {
    var findings = run([{ text: 'Learning Management System matters. See the (LMS) guide.' }]);
    assert(findings.some(function(item) { return item.category === 'Acronyms' && /first use/.test(item.message); }));
  });

  it('accepts familiar linking words in a first-use acronym expansion', function() {
    var findings = run([{ text: 'Health and Safety Executive (HSE) guidance applies.' }]);
    assert(!findings.some(function(item) { return item.category === 'Acronyms'; }));
  });

  it('also detects inconsistent punctuation within a component', function() {
    var findings = run([
      { nodeId: 'one', componentId: 'text', text: '<p>First sentence.</p><p>Second sentence.</p><p>Third sentence.</p>' },
      { nodeId: 'two', componentId: 'text', text: '<p>Fourth sentence.</p><p>Fifth sentence</p>' }
    ]);
    var local = findings.filter(function(item) { return item.category === 'Full stops' && item.nodeId === 'two'; });
    assert.strictEqual(local.length, 2);
    assert(local.some(function(item) { return /evenly split/.test(item.message); }));
  });

  it('uses the selected dictionary and checks instruction and button-label consistency', function() {
    var findings = run([
      { field: 'instruction', text: 'Select "Submit" to continue.' },
      { field: 'instruction', text: 'Select "Submit" to continue.' },
      { field: 'instruction', text: 'Click "submit" to continue.' },
      { text: 'The color is bright.' }
    ]);
    assert(findings.some(function(item) { return item.category === 'Spelling' && item.excerpt === 'color'; }));
    assert(findings.filter(function(item) { return item.category === 'Instructions'; }).length >= 2);
    assert(!run([{ text: 'The color is bright.' }], { variant: 'en-US' })
      .some(function(item) { return item.category === 'Spelling' && item.excerpt === 'color'; }));
  });

  it('flags uncommon instruction endings when a recognisable style is used consistently elsewhere', function() {
    var findings = run([
      { field: 'instruction', text: 'Select each tab to find out more.' },
      { field: 'instruction', text: 'Select each section to find out more.' },
      { field: 'instruction', text: 'Select each image to learn more.' }
    ]);
    assert(findings.some(function(item) {
      return item.category === 'Instructions' && /learn more/.test(item.excerpt);
    }));
  });
});
