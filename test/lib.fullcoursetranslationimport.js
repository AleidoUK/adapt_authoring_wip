var assert = require('assert');
var exporter = require('../lib/fullCourseTranslationExport');
var importer = require('../lib/fullCourseTranslationImport');

function inventory() {
  return { version: 1, courseId: 'course', snapshot: 'a'.repeat(64), sourceLanguage: 'en', warnings: [], fields: [
    { id: 'one', recordType: 'course', recordId: 'course', location: [], path: ['body'],
      value: '<p title="Greeting">Hello {{name}}</p>\r\n<a href="#/id/page">Continue</a>' },
    { id: 'two', recordType: 'component', recordId: 'component',
      location: [{ type: 'contentobject', id: 'page' }], path: ['properties', '_items', 0, 'title'],
      value: '=Example "quoted"\r\ntext' }
  ] };
}

function withTargets(data) {
  var exported = JSON.parse(exporter.generate(data, 'json'));
  exported.fields.forEach(function(field) { field.target = field.source; });
  return exported;
}

describe('full-course translation import', function() {
  it('omits standalone protected values in every format while accepting old exports and preserving mixed text', function() {
    var data = inventory();
    var standalone = ['{{_globals._extensions._tutor.hideFeedback}}', '${name}', 'https://example.test/a',
      '{{one}} {{two}}', '<p>{{_globals.label}}</p>'];
    standalone.forEach(function(value, index) {
      data.fields.push({ id: 'protected' + index, recordType: 'course', recordId: 'course',
        location: [], path: ['protected' + index], value: value });
    });
    data.fields.push({ id: 'mixed', recordType: 'course', recordId: 'course',
      location: [], path: ['mixed'], value: '{{one}} Translate this {{two}}' });
    data.fields.push({ id: 'accessible', recordType: 'course', recordId: 'course',
      location: [], path: ['accessible'], value: '<p title="Translate">{{one}}</p>' });
    ['json', 'csv', 'xliff'].forEach(function(format) {
      var file = importer.parse(format, exporter.generate(data, format));
      assert.deepStrictEqual(file.fields.map(function(field) { return field.id; }), ['one', 'two', 'mixed', 'accessible']);
      file.fields.forEach(function(field) { field.target = field.source; });
      assert.strictEqual(importer.validate(file, data).length, 4);
      file.fields.pop();
      assert.throws(function() { importer.validate(file, data); }, /Missing field/);
    });
    var legacy = withTargets(data);
    standalone.forEach(function(value, index) {
      var field = data.fields.find(function(item) { return item.id === 'protected' + index; });
      legacy.fields.push({ id: field.id, recordType: field.recordType, recordId: field.recordId,
        location: field.location, path: field.path, source: field.value, target: field.value });
    });
    assert.strictEqual(importer.validate(legacy, data).length, data.fields.length);
    legacy.fields.find(function(field) { return field.id === 'mixed'; }).target = '{{one}} Traduire';
    assert.throws(function() { importer.validate(legacy, data); }, /placeholders/);
  });

  it('round-trips JSON, CSV and XLIFF exports with exact CRLF and CSV formula escaping', function() {
    var data = inventory();
    var json = withTargets(data);
    var csvIndex = 0;
    var csv = exporter.generate(data, 'csv').replace(/,""\r\n/g, function() {
      return ',"' + data.fields[csvIndex++].value.replace(/"/g, '""') + '"\r\n';
    });
    var xmlIndex = 0;
    var xml = exporter.generate(data, 'xliff').replace(/<target state="new"><\/target>/g, function() {
      var value = data.fields[xmlIndex++].value.replace(/&/g, '&amp;').replace(/</g, '&lt;')
        .replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/\r/g, '&#13;');
      return '<target>' + value + '</target>';
    });
    [['json', JSON.stringify(json)], ['csv', csv], ['xliff', xml]].forEach(function(pair) {
      var translated = importer.validate(importer.parse(pair[0], pair[1]), data);
      assert.deepStrictEqual(translated.map(function(item) { return item.value; }),
        data.fields.map(function(field) { return field.value; }), pair[0]);
    });
  });

  it('imports CSV files using the previous source and escape column order', function() {
    var data = inventory();
    var rows = require('../lib/helpers').parseCsv(exporter.generate(data, 'csv'));
    var columns = ['version', 'course_id', 'snapshot', 'source_language', 'id', 'record_type',
      'record_id', 'location', 'path', 'source', 'source_escaped', 'target'];
    function csvRow(values) {
      return values.map(function(value) { return '"' + String(value).replace(/"/g, '""') + '"'; }).join(',');
    }
    var csv = [csvRow(columns)].concat(rows.map(function(row, index) {
      row.source = (row.source_escaped === '1' ? "'" : '') + data.fields[index].value;
      row.target = data.fields[index].value;
      return csvRow(columns.map(function(column) { return row[column]; }));
    })).join('\r\n') + '\r\n';
    var translated = importer.validate(importer.parse('csv', csv), data);
    assert.deepStrictEqual(translated.map(function(item) { return item.value; }),
      data.fields.map(function(field) { return field.value; }));
  });

  it('rejects blanks, missing or duplicate IDs and tampered metadata or sources', function() {
    var data = inventory();
    [
      function(file) { file.fields[0].target = ' \n'; },
      function(file) { file.fields.pop(); },
      function(file) { file.fields.push(file.fields[0]); },
      function(file) { file.fields[0].id = 'unexpected'; },
      function(file) { file.fields[0].path = ['__proto__', 'polluted']; },
      function(file) { file.fields[0].source += 'changed'; },
      function(file) { file.snapshot = 'b'.repeat(64); },
      function(file) { file.sourceLanguage = 'fr'; }
    ].forEach(function(mutate) {
      var file = withTargets(data);
      mutate(file);
      assert.throws(function() { importer.validate(file, data); }, function(error) { return error.statusCode === 422; });
    });
  });

  it('preserves formatting, links and placeholders while allowing attribute translations', function() {
    var data = inventory(), file = withTargets(data);
    file.fields[0].target = '<p title="Salutation">Bonjour {{name}}</p>\r\n<a href="#/id/page">Continuer</a>';
    assert.strictEqual(importer.validate(file, data).length, 2);
    [
      '<p title="Salutation">Bonjour</p>\r\n<a href="#/id/page">Continuer</a>',
      '<p title="Salutation">Bonjour {{name}}</p><a href="#/id/other">Continuer</a>',
      '<p onclick="evil()" title="Salutation">Bonjour {{name}}</p><a href="#/id/page">Continuer</a>',
      '<p title="Salutation">Bonjour {{name}}</p><script>evil()</script><a href="#/id/page">Continuer</a>',
      '<p title="Salutation">Bonjour {{name}}</p><a href="#/id/page">Continuer'
    ].forEach(function(target) {
      file.fields[0].target = target;
      assert.throws(function() { importer.validate(file, data); }, /Formatting|markup/);
    });
    data.fields[0].value = '<img alt="{{name}}">Hello';
    file = withTargets(data);
    file.fields[0].target = '<img alt="Bonjour">{{name}}';
    assert.throws(function() { importer.validate(file, data); }, /Formatting/);
  });

  it('reports all affected fields and imports only explicitly confirmed removals', function() {
    var data = inventory(), file = withTargets(data);
    data.fields[1].value = 'Welcome {{name}}';
    file = withTargets(data);
    file.fields[0].target = 'XXX';
    file.fields[1].target = 'XXX';
    assert.throws(function() { importer.validate(file, data); }, function(error) {
      assert.strictEqual(error.canImportAnyway, true);
      assert.strictEqual(error.issues.length, 2);
      assert.strictEqual(error.issues[0].source, data.fields[0].value);
      assert.strictEqual(error.issues[0].target, 'XXX');
      assert(error.issues[0].expected.tags.includes('<a href="#/id/page">'));
      assert(error.issues[1].expected.tokens.includes('{{name}}'));
      return true;
    });
    var result = importer.validate(file, data, { allowMissingProtected: true });
    assert.deepStrictEqual(result.map(function(item) { return item.value; }), ['XXX', 'XXX']);
    assert.strictEqual(result.importIssues.length, 2);
    file.fields[0].target = '<p title="Bonjour">Bonjour</p>\r\n<a href="#/id/page">Continuer</a>';
    assert.strictEqual(importer.validate(file, data, { allowMissingProtected: true }).importIssues.length, 2);
  });

  it('never overrides added or changed markup, tokens, metadata or blank fields', function() {
    var data = inventory();
    [
      function(file) { file.fields[0].target = '<script>alert(1)</script>'; },
      function(file) { file.fields[0].target = '<p onclick="evil()">X</p>'; },
      function(file) { file.fields[0].target = '<p title="Greeting">X {{name}}</p>'; },
      function(file) { file.fields[0].target = '<p title="Greeting">X {{other}}</p>\r\n<a href="#/id/page">X</a>'; },
      function(file) { file.fields[0].target = '<p title="Greeting">X {{name}}</p><a href="#/id/other">X</a>'; },
      function(file) { file.fields[0].target = 'XXX {{other}}'; },
      function(file) { file.fields[0].target = 'XXX'; file.fields[1].target = ''; },
      function(file) { file.fields[0].target = 'XXX'; file.fields[1].source = 'tampered'; },
      function(file) { file.fields[0].target = 'XXX'; file.fields.pop(); }
    ].forEach(function(mutate) {
      var file = withTargets(data); mutate(file);
      assert.throws(function() { importer.validate(file, data, { allowMissingProtected: true }); },
        function(error) { return error.statusCode === 422 && error.canImportAnyway === false; });
    });
  });

  it('rejects malformed and unsafe files', function() {
    assert.throws(function() { importer.parse('csv', '"unterminated'); }, /unterminated/);
    assert.throws(function() { importer.parse('json', '{'); }, /malformed/);
    assert.throws(function() { importer.parse('xliff', '<!DOCTYPE x [<!ENTITY x "x">]><x/>'); }, /safe XML/);
    var xml = exporter.generate(inventory(), 'xliff').replace('<target state="new"></target>', '<target><b>Text</b></target>');
    assert.throws(function() { importer.parse('xliff', xml); }, /plain text/);
  });

  it('updates trusted copied paths, remaps rich-text page links and leaves source records untouched', async function() {
    var data = inventory(), file = withTargets(data);
    file.fields[0].target = '<p title="Salutation">Bonjour {{name}}</p>\r\n<a href="#/id/page">Continuer</a>';
    var records = {
      course: { _id: 'new-course', body: data.fields[0].value },
      component: { _id: 'new-component', properties: { _items: [{ title: data.fields[1].value }] } }
    };
    var db = {
      retrieve: function(type, query, options, cb) { cb(null, [JSON.parse(JSON.stringify(records[type]))]); },
      update: function(type, query, updates, cb) { Object.assign(records[type], updates); cb(null, records[type]); }
    };
    await importer.apply(db, importer.validate(file, data), [
      { type: 'course', sourceId: 'course', copiedId: 'new-course' },
      { type: 'component', sourceId: 'component', copiedId: 'new-component' }
    ], { page: 'new-page' });
    assert(records.course.body.includes('href="#/id/new-page"'));
    assert.strictEqual(data.fields[0].value.includes('#/id/page'), true);
    assert.strictEqual(records.component.properties._items[0].title, data.fields[1].value);
  });
});
