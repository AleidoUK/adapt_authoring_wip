var assert = require('assert');
var fs = require('fs');
var path = require('path');
var vm = require('vm');
var createRequire = require('module').createRequire;
var unzipper = require('unzipper');
var Handlebars = require('handlebars');
var Backbone = require('../frontend/src/libraries/backbone');
var filestorage = require('../lib/filestorage');
var storyboard = require('../lib/storyboard');
var generator = require('../lib/lightcourse/documentGenerator');
var documentImport = require('../lib/lightcourse/documentImport');
var wordImages = require('../lib/lightcourse/wordImages');
var ROOT = path.join(__dirname, '..');
var courseCheckHighlights = require('../frontend/src/modules/lightCourseEditor/courseCheckHighlights');
var IMAGE = '1234567890abcdef12345678';
var png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aYZkAAAAASUVORK5CYII=', 'base64');
var text = { type: 'string', translatable: true };
var graphic = { type: 'object', properties: {
  src: { type: 'string', inputType: 'Asset:image' }, alt: text
} };

function copy(value) { return JSON.parse(JSON.stringify(value)); }
function load(file, dependencies, globals) {
  var filename = path.join(ROOT, file), module = { exports: {} }, nativeRequire = createRequire(filename);
  function resolve(name) { return Object.prototype.hasOwnProperty.call(dependencies, name) ? dependencies[name] : nativeRequire(name); }
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), Object.assign({
    module: module, exports: module.exports, require: resolve,
    define: function(factory) { module.exports = factory(resolve); }
  }, globals), { filename: filename });
  return module.exports;
}
function fixture() {
  var h = { queries: [], schemaQueries: [] };
  h.course = { _id: 'course', _tenantId: 'tenant', title: 'E-bikes', displayTitle: 'Bicycle training',
    body: '<p>Course introduction</p>', heroImage: IMAGE,
    _extensions: { _help: { body: '<p>Help text</p>' }, _disabled: { body: 'Do not export disabled text' } } };
  h.records = {
    contentobject: [
      { _id: 'page-2', _parentId: 'course', _type: 'page', _sortOrder: 20, title: 'Last page' },
      { _id: 'page-1', _parentId: 'course', _type: 'page', _sortOrder: 10, title: 'First page', pageBody: '<p>Page text</p>' },
      { _id: 'menu', _parentId: 'course', _type: 'menu', _sortOrder: 0, title: 'Submenu' },
      { _id: 'nested-page', _parentId: 'menu', _type: 'page', _sortOrder: 1, title: 'Nested page' }
    ],
    article: [{ _id: 'article', _parentId: 'page-1', title: 'Article title', body: '<p>Article body</p>' }],
    block: [{ _id: 'block', _parentId: 'article', title: 'Block title', body: '<p>Block body</p>' }],
    component: [
      { _id: 'right', _parentId: 'block', _sortOrder: 2, _component: 'text', _layout: 'right', title: 'Right component', body: '<p>Right body</p>' },
      { _id: 'left', _parentId: 'block', _sortOrder: 1, _component: 'text', _layout: 'left', title: 'Left component',
        body: '<p>Left body<img src="course/assets/example.png" alt="Inline image"></p>',
        _extensions: { _uniqueId: { _id: 'c-01' } },
        _graphic: { src: 'course/assets/example.png', alt: 'Component image' },
        properties: { _items: [{ title: 'Item title', body: '<p>Item body</p>', _graphic: { src: 'course/assets/example.png', alt: 'Item image' } }] } }
    ],
    config: [{ _courseId: 'course', _enabledExtensions: { help: { targetAttribute: '_help' }, id: { targetAttribute: '_uniqueId' } } }],
    asset: [{ _id: IMAGE, filename: 'example.png', path: 'stored/image.png', repository: 'test', mimeType: 'image/png' }]
  };
  h.plugins = {
    componenttype: [{ component: 'text', displayName: 'Text', properties: { _items: { type: 'array', items: { type: 'object',
      properties: { title: text, body: text, _graphic: graphic } } } } }],
    extensiontype: [
      { extension: 'help', properties: { pluginLocations: { properties: {
        course: { properties: { _help: { type: 'object', properties: { body: text } } } }
      } } } },
      { extension: 'disabled', properties: { pluginLocations: { properties: {
        course: { properties: { _disabled: { type: 'object', properties: { body: text } } } }
      } } } }
    ],
    menutype: [], themetype: []
  };
  h.schemas = {};
  ['course', 'contentobject', 'article', 'block', 'component'].forEach(function(type) {
    h.schemas[type] = { properties: { title: text, displayTitle: text, body: text, pageBody: text, _graphic: graphic } };
  });
  h.schemas.course.properties.heroImage = { type: 'string', inputType: 'Asset:image' };
  h.db = { retrieve: function(type, query, options, callback) {
    h.queries.push({ type: type, query: query });
    if (h.readError === type) return callback(new Error('Read failed'));
    if (type !== 'asset') assert.deepStrictEqual(copy(query), { _courseId: 'course' });
    else {
      assert.deepStrictEqual(copy(query), {});
      assert(options.fields.includes('_id'));
    }
    callback(null, copy(h.records[type].filter(function(record) {
      return Object.keys(query).every(function(key) { return record[key] === query[key] || key === '_courseId'; });
    })));
  } };
  h.schemaDb = { retrieve: function(type, query, options, callback) {
    h.schemaQueries.push(type);
    callback(null, copy(h.plugins[type]));
  } };
  return h;
}
function generate(h, implementation) {
  return new Promise(function(resolve, reject) {
    (implementation || storyboard).generate(h.course, h.db, h.schemaDb, h.schemas, function(error, result) {
      if (error) reject(error); else resolve(result);
    });
  });
}

function preview(h, options, word) {
  return new Promise(function(resolve, reject) {
    storyboard[word ? 'generateReadDocx' : 'generateRead'](h.course, h.db, h.schemaDb, h.schemas, function(error, result) {
      if (error) reject(error); else resolve(result);
    }, options);
  });
}

function renderPreview(content) {
  var handlebars = Handlebars.create();
  handlebars.registerHelper('ifValueEquals', function(left, right, options) {
    return left === right ? options.fn(this) : options.inverse(this);
  });
  handlebars.registerHelper('t', function() { return ''; });
  var templateContext = { Handlebars: handlebars };
  templateContext.define = function(dependencies, factory) { factory.call(templateContext, handlebars); };
  vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'frontend/src/templates/templates.js'), 'utf8'), templateContext);
  return handlebars.templates.lightCourseReadContent(content);
}

describe('full-course content preview', function() {
  it('collects full-course checker fields with component identity and location', async function() {
    var h = fixture();
    h.records.component[1].developerNotes = 'Private notes';
    h.records.config[0]._enabledExtensions.resources = { targetAttribute: '_resources' };
    h.records.config[0]._enabledExtensions.glossary = { targetAttribute: '_glossary' };
    h.course._extensions._help._popup = { title: 'Help popup', body: 'Popup content' };
    h.course._extensions._resources = { _resourcesItems: [
      { title: 'Resource', description: 'Resource content', filename: 'resource.pdf', _link: 'https://example.test' }
    ] };
    h.course._extensions._glossary = { _glossaryItems: [{ term: 'Torque', description: 'Turning force' }] };
    h.plugins.extensiontype[0].properties.pluginLocations.properties.course.properties._help.properties._popup = {
      type: 'object', properties: { title: text, body: text }
    };
    h.plugins.extensiontype.push.apply(h.plugins.extensiontype, ['resources', 'glossary'].map(function(name) {
      var properties = {};
      properties['_' + name] = { type: 'object', properties: {} };
      return { extension: name, properties: { pluginLocations: { properties: {
        course: { properties: properties }
      } } } };
    }));
    var result = await require('../lib/lightcourse/courseCheckFields').full(h.course, h.db, h.schemaDb, h.schemas);
    var body = result.find(function(field) { return field.nodeId === 'left' && field.field === 'body'; });
    assert(body);
    assert.strictEqual(body.componentId, 'left');
    assert.strictEqual(body.componentType, 'text');
    assert.strictEqual(body.uniqueId, 'c-01');
    assert(body.location.includes('First page'));
    assert.deepStrictEqual(body.ancestorIds, ['block', 'article', 'page-1']);
    assert(result.some(function(field) { return field.text === '<p>Help text</p>'; }));
    assert(result.some(function(field) { return field.text === 'Popup content' && field.location.includes('Help'); }));
    assert(result.some(function(field) { return field.text === 'Resource content' && field.location.includes('Resources'); }));
    assert(result.some(function(field) { return field.text === 'Turning force' && field.location.includes('Glossary'); }));
    assert(result.some(function(field) { return field.nodeId === 'article' && field.text === 'Article title'; }));
    assert(result.some(function(field) { return field.nodeId === 'left' && field.text === 'Component image'; }));
    assert(!result.some(function(field) { return /Private notes|resource\.pdf|example\.test/.test(field.text); }));
    h.course._extensions._glossary._glossaryItems.push({
      term: 'LMS', description: 'Learning Management System (LMS)  text.'
    });
    h.course._extensions._resources._resourcesItems.push({
      title: 'ERP', description: 'Enterprise Resource Planning (ERP)  text.'
    });
    h.course._extensions._help._popup.body = 'Use ERP now.';
    result = await require('../lib/lightcourse/courseCheckFields').full(h.course, h.db, h.schemaDb, h.schemas);
    result = require('../lib/lightcourse/courseCheckDismissals').indexFields(result);
    var findings = require('../lib/lightcourse/courseCheck').check(result, { variant: 'en-GB', acronymFirstUseOnly: true });
    assert.strictEqual(require('../lib/lightcourse/courseCheckDismissals').identify(findings, result).length, findings.length);
    assert(!findings.some(function(item) {
      return item.category === 'Acronyms' && /^(Glossary|Resources)/.test(item.location);
    }));
    ['Glossary', 'Resources'].forEach(function(location) {
      assert(findings.some(function(item) {
        return item.category === 'Spacing' && item.location.startsWith(location);
      }));
    });
    assert(findings.some(function(item) {
      return item.category === 'Acronyms' && item.location.includes('Help') && /ERP/.test(item.message);
    }));
    delete h.records.config[0]._enabledExtensions.id;
    result = await require('../lib/lightcourse/courseCheckFields').full(h.course, h.db, h.schemaDb, h.schemas);
    assert.strictEqual(result.find(function(field) { return field.nodeId === 'left' && field.field === 'body'; }).uniqueId, '');
  });
  it('adds the same page breakdown to the storyboard and preview Word documents', async function() {
    var h = fixture();
    h.records.contentobject[1].title = 'Internal page title';
    h.records.contentobject[1].displayTitle = 'Published page title';
    h.records.config[0]._enabledExtensions.resources = { targetAttribute: '_resources' };
    h.records.config[0]._enabledExtensions.glossary = { targetAttribute: '_glossary' };
    h.course._extensions._resources = { _resourcesItems: [
      { title: 'Resource title', description: '<p>Resource description</p>', filename: 'ignored.pdf', _link: 'https://example.com' },
      { title: 'Disabled resource', description: 'Excluded words', _isEnabled: false }
    ] };
    h.course._extensions._glossary = { _glossaryItems: [
      { term: 'Torque', description: '<p>Turning force</p>' },
      { term: 'Disabled term', description: 'Excluded words', _isEnabled: false }
    ] };
    h.records.component = [
      { _id: 'left', _parentId: 'block', _sortOrder: 1, _component: 'text', _layout: 'left',
        title: 'Alpha', body: 'one two' },
      { _id: 'right', _parentId: 'block', _sortOrder: 2, _component: 'text', _layout: 'right',
        title: 'Beta', body: 'three' }
    ];
    for (var buffer of [await generate(h), await preview(h, {}, true)]) {
      var zip = await unzipper.Open.buffer(buffer);
      var xml = (await zip.files.find(function(file) { return file.path === 'word/document.xml'; }).buffer()).toString();
      var heading = xml.match(/<w:p(?:\s[^>]*)?>[\s\S]*?<\/w:p>/g).find(function(value) {
        return value.includes('WORD COUNT BREAKDOWN BY TOPIC');
      });
      assert(heading.includes('w:val="Heading2"'));
      assert(heading.includes('<w:pageBreakBefore'));
      var tables = xml.match(/<w:tbl(?:\s[^>]*)?>[\s\S]*?<\/w:tbl>/g);
      var rows = tables[tables.length - 1].match(/<w:tr(?:\s[^>]*)?>[\s\S]*?<\/w:tr>/g);
      function values(row) {
        return (row.match(/<w:tc(?:\s[^>]*)?>[\s\S]*?<\/w:tc>/g) || []).map(function(cell) {
          return (cell.match(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>/) || [null, ''])[1];
        });
      }
      assert.deepStrictEqual(rows.map(values), [
        ['Title', 'Screens', 'Wordcount', 'Duration', 'Comments'],
        ['Course and menu', '', '18', '', ''],
        ['Nested page', '0', '0', '0 mins', ''],
        ['Published page title', '1', '5', '1 min', ''],
        ['Last page', '0', '0', '0 mins', ''],
        ['Resources', '', '4', '', ''],
        ['Glossary', '', '3', '', ''],
        ['TOTAL', '1', '30', '1 min', '']
      ]);
      assert.strictEqual((rows[7].match(/w:fill="E5E5E5"/g) || []).length, 5);
      assert.strictEqual((rows[7].match(/<w:b\/>/g) || []).length, 5);
      if (xml.includes('Total word count:')) assert(xml.includes('>Total word count: 30<'));
    }
    h.course._extensions._resources._isEnabled = false;
    delete h.records.config[0]._enabledExtensions.glossary;
    for (var disabled of [await generate(h), await preview(h, {}, true)]) {
      var disabledZip = await unzipper.Open.buffer(disabled);
      var disabledXml = (await disabledZip.files.find(function(file) { return file.path === 'word/document.xml'; }).buffer()).toString();
      var disabledTables = disabledXml.match(/<w:tbl(?:\s[^>]*)?>[\s\S]*?<\/w:tbl>/g);
      var disabledRows = disabledTables[disabledTables.length - 1].match(/<w:tr(?:\s[^>]*)?>[\s\S]*?<\/w:tr>/g);
      assert.deepStrictEqual(disabledRows.slice(-3).map(values), [
        ['Resources', '', '0', '', ''], ['Glossary', '', '0', '', ''], ['TOTAL', '1', '23', '1 min', '']
      ]);
    }
    h.course.displayTitle = h.course.title;
    h.records.contentobject[1].displayTitle = h.records.contentobject[1].title;
    for (var duplicated of [await generate(h), await preview(h, {}, true)]) {
      var duplicateZip = await unzipper.Open.buffer(duplicated);
      var duplicateXml = (await duplicateZip.files.find(function(file) { return file.path === 'word/document.xml'; }).buffer()).toString();
      var duplicateTables = duplicateXml.match(/<w:tbl(?:\s[^>]*)?>[\s\S]*?<\/w:tbl>/g);
      var duplicateRows = duplicateTables[duplicateTables.length - 1].match(/<w:tr(?:\s[^>]*)?>[\s\S]*?<\/w:tr>/g);
      assert.deepStrictEqual(values(duplicateRows[1]), ['Course and menu', '', '13', '', '']);
      assert.deepStrictEqual(values(duplicateRows[duplicateRows.length - 1]), ['TOTAL', '1', '18', '1 min', '']);
    }
  });

  it('includes course content without article/block titles or component extensions and without mutating saved content', async function() {
    var h = fixture();
    h.records.component[1].properties._items.push({ title: 'Second item title', body: 'Second item body' });
    h.records.component[1].graphicsNotes = 'Review graphics notes';
    h.records.component[1].developerNotes = 'Review developer notes';
    h.schemas.component.properties._extensions = { type: 'object', properties: {
      _tutor: { type: 'object', properties: { hideFeedback: text } }
    } };
    h.records.component[1]._extensions._tutor = {
      hideFeedback: '{{_globals._extensions._tutor.hideFeedback}}'
    };
    var source = JSON.stringify([h.course, h.records, h.plugins, h.schemas]);
    var content = await preview(h), values = content.entries.map(function(entry) { return entry.text; });
    assert.strictEqual(content.title, 'Bicycle training');
    ['Course introduction', 'Page text', 'Article body', 'Block body', 'Left body', 'Right body',
      'Item body', 'Second item title', 'Second item body', 'Help text']
      .forEach(function(value) { assert(values.includes(value), value); });
    var headings = content.entries.filter(function(entry) { return entry.type === 'heading'; });
    assert(headings.findIndex(function(entry) { return entry.text === 'Nested page'; }) <
      headings.findIndex(function(entry) { return entry.text === 'First page'; }));
    [
      ['First page', 1], ['Left component', 2], ['Item title', 3], ['Last page', 1]
    ].forEach(function(expected) {
      assert(headings.some(function(entry) { return entry.text === expected[0] && entry.level === expected[1]; }), expected[0]);
    });
    var html = renderPreview(content);
    assert(html.includes('<h2>First page</h2>'));
    assert(html.includes('<h3>Left component</h3>'));
    assert(html.includes('<h4>Item title</h4>'));
    ['Article title', 'Block title', '{{_globals._extensions._tutor.hideFeedback}}'].forEach(function(value) {
      assert(!JSON.stringify(content).includes(value), value);
    });
    var index = content.entries.findIndex(function(entry) { return entry.text === 'Left component'; });
    assert.deepStrictEqual(content.entries[index - 1], { type: 'componentType', text: 'Text' });
    assert(!content.entries.slice(0, index).some(function(entry, entryIndex) {
      return entry.type === 'pageBreak' && entryIndex > content.entries.findIndex(function(candidate) {
        return candidate.type === 'heading' && candidate.text === 'First page';
      });
    }));
    ['Nested page', 'First page', 'Last page'].forEach(function(title) {
      var pageIndex = content.entries.findIndex(function(entry) { return entry.text === title; });
      assert.deepStrictEqual(content.entries[pageIndex - 1], { type: 'pageBreak' });
    });
    var secondComponentIndex = content.entries.findIndex(function(entry) { return entry.text === 'Right component'; });
    assert.deepStrictEqual(content.entries[secondComponentIndex - 2], { type: 'pageBreak' });
    var secondItemIndex = content.entries.findIndex(function(entry) { return entry.text === 'Second item title'; });
    assert.strictEqual(content.entries[secondItemIndex - 1].type, 'separator');
    ['c-01', 'Review graphics notes', 'Review developer notes', 'Do not export disabled text']
      .forEach(function(value) { assert(!values.includes(value), value); });
    var docx = await preview(h, {}, true), zip = await unzipper.Open.buffer(docx);
    var xml = (await zip.files.find(function(file) { return file.path === 'word/document.xml'; }).buffer()).toString();
    var paragraphs = xml.match(/<w:p(?:\s[^>]*)?>[\s\S]*?<\/w:p>/g);
    [['First page', 'Heading2'], ['Left component', 'Heading3'], ['Item title', 'Heading4']]
      .forEach(function(expected) {
        assert(paragraphs.some(function(paragraph) {
          return paragraph.includes('>' + expected[0] + '<') &&
            paragraph.includes('<w:pStyle w:val="' + expected[1] + '"/>');
        }), expected[0]);
      });
    ['Article title', 'Block title', '{{_globals._extensions._tutor.hideFeedback}}'].forEach(function(value) {
      assert(!xml.includes(value), value);
    });
    assert.strictEqual(JSON.stringify([h.course, h.records, h.plugins, h.schemas]), source);
  });

  it('omits extension fields and uses round bullets in full-course previews and Word exports', async function() {
    var h = fixture(), getStorage = filestorage.getStorage;
    var page = h.records.contentobject[1];
    page.pageBody = '<ul><li>Round bullet</li></ul>';
    page._extensions = { _menuButton: {
      ariaLabel: 'Extension aria label', navTooltip: 'Extension tooltip', navLabel: 'Extension navigation label'
    } };
    h.records.config[0]._enabledExtensions.menuButton = { targetAttribute: '_menuButton' };
    h.plugins.extensiontype.push({ extension: 'menuButton', targetAttribute: '_menuButton',
      properties: { pluginLocations: { properties: {
        contentobject: { properties: { _menuButton: { type: 'object', properties: {
          ariaLabel: text, navTooltip: text, navLabel: text
        } } } }
      } } } });
    filestorage.getStorage = function(repository, callback) {
      callback(null, { getFileContents: function(file, callback) { callback(null, png); } });
    };
    try {
      var content = await preview(h);
      assert(JSON.stringify(content).includes('\u2022 Round bullet'));
      ['Extension aria label', 'Extension tooltip', 'Extension navigation label'].forEach(function(value) {
        assert(!JSON.stringify(content).includes(value), value);
      });
      var previewZip = await unzipper.Open.buffer(await preview(h, {}, true));
      var previewXml = (await previewZip.files.find(function(file) { return file.path === 'word/document.xml'; }).buffer()).toString();
      assert(previewXml.includes('\u2022 Round bullet'));
      var wordZip = await unzipper.Open.buffer(await generate(h));
      var wordXml = (await wordZip.files.find(function(file) { return file.path === 'word/document.xml'; }).buffer()).toString();
      var numberingXml = (await wordZip.files.find(function(file) { return file.path === 'word/numbering.xml'; }).buffer()).toString();
      ['Extension aria label', 'Extension tooltip', 'Extension navigation label'].forEach(function(value) {
        assert(!wordXml.includes(value), value);
      });
      assert(wordXml.includes('Round bullet'));
      assert(numberingXml.includes('w:val="\u2022"'));
    } finally { filestorage.getStorage = getStorage; }
  });

  it('shows only the large image for Splash components in preview and Word exports', async function() {
    var h = fixture(), getStorage = filestorage.getStorage, files = [];
    var large = '4234567890abcdef12345678', medium = '2234567890abcdef12345678';
    var small = '3234567890abcdef12345678';
    var variants = { type: 'object', properties: {
      large: { type: 'string', inputType: 'Asset:image' },
      medium: { type: 'string', inputType: 'Asset:image' },
      smallPortrait: { type: 'string', inputType: 'Asset:image' }
    } };
    h.plugins.componenttype.push({ component: 'splash', displayName: 'Splash', properties: { _graphic: variants } });
    h.records.component[1]._component = 'splash';
    h.records.component[1]._graphic = {
      large: large, medium: medium, smallPortrait: small
    };
    [[large, 'large.png'], [medium, 'medium.png'], [small, 'small.png']].forEach(function(entry) {
      h.records.asset.push({ _id: entry[0], filename: entry[1], path: 'stored/' + entry[1],
        repository: 'test', mimeType: 'image/png' });
    });
    filestorage.getStorage = function(repository, callback) {
      callback(null, { getFileContents: function(file, callback) {
        files.push(file);
        callback(null, png);
      } });
    };
    try {
      var content = await preview(h, { images: true });
      assert(files.includes('stored/large.png'));
      assert(!files.includes('stored/medium.png'));
      assert(!files.includes('stored/small.png'));
      files.length = 0;
      var zip = await unzipper.Open.buffer(await generate(h));
      assert(zip.files.some(function(file) { return file.path === 'word/document.xml'; }));
      assert(files.includes('stored/large.png'));
      assert(!files.includes('stored/medium.png'));
      assert(!files.includes('stored/small.png'));
    } finally { filestorage.getStorage = getStorage; }
  });

  it('includes the original source in unavailable-image notices and preview Word exports', async function() {
    var h = fixture(), source = 'course/assets/vector.svg', getStorage = filestorage.getStorage;
    h.records.component[1].body = '<p>Left body<img src="' + source + '"></p>';
    h.records.asset.push({ _id: 'vector', filename: 'vector.svg', repository: 'test',
      path: 'stored/vector.svg', mimeType: 'image/svg+xml' });
    filestorage.getStorage = function(repository, callback) {
      callback(null, { getFileContents: function(file, callback) { callback(null, png); } });
    };
    try {
      var content = await preview(h, { images: true });
      var notice = content.entries.find(function(entry) {
        return entry.type === 'notice' && entry.text.includes(source);
      });
      assert(notice);
      assert.strictEqual(notice.text, 'Image unavailable: Word image previews support PNG, JPEG, GIF and BMP files. Source: ' + source);
      var buffer = await preview(h, { images: true }, true), zip = await unzipper.Open.buffer(buffer);
      var xml = (await zip.files.find(function(file) { return file.path === 'word/document.xml'; }).buffer()).toString();
      assert(xml.includes('Image unavailable:'));
      assert(xml.includes('Source: ' + source));
    } finally { filestorage.getStorage = getStorage; }
  });

  it('filters empty, disabled and accessibility fields using actual selected schemas', async function() {
    var h = fixture(), node = h.records.component[1];
    h.schemas.component.properties._popup = { type: 'object', properties: {
      _isEnabled: { type: 'boolean', default: false }, title: text, body: text, _graphic: graphic
    } };
    h.schemas.component.properties.ariaLabel = text;
    node.ariaLabel = 'Accessibility-only label';
    node._popup = { title: 'Disabled popup', body: 'Disabled popup body', _graphic: { src: IMAGE } };
    var content = JSON.stringify(await preview(h, { images: false }));
    assert(!content.includes('Disabled popup'));
    assert(!content.includes('Accessibility-only label'));
    assert(!content.includes('Image unavailable'));
    node._popup._isEnabled = true;
    assert(JSON.stringify(await preview(h)).includes('Disabled popup body'));
  });

  it('includes only enabled glossary, resource and help content, with nested enablement respected', async function() {
    var h = fixture(), config = h.records.config[0], help = h.course._extensions._help;
    config._enabledExtensions.resources = { targetAttribute: '_resources' };
    config._enabledExtensions.glossary = { targetAttribute: '_glossary' };
    h.course._extensions._resources = { title: 'Useful resources',
      _resourcesItems: [
        { _id: 'resource-01', title: 'Resource title', description: 'Resource description', _link: 'https://example.com' },
        { _id: 'resource-02', title: 'Second resource', description: 'Second resource description' }
      ] };
    h.course._extensions._glossary = { _glossaryItems: [{ term: 'Torque', description: 'Turning force' }] };
    Object.assign(h.plugins.extensiontype[0].properties.pluginLocations.properties.course.properties._help.properties, {
      _popup: { type: 'object', properties: {
        _isEnabled: { type: 'boolean', default: false }, title: text, body: text, instruction: text
      } },
      _items: { type: 'array', items: { type: 'object', properties: {
        _isEnabled: { type: 'boolean', default: true }, title: text, body: text
      } } }
    });
    help._popup = { title: 'Help popup', body: 'Help popup body', instruction: 'Help instruction' };
    help._items = [{ title: 'Help item', body: 'Help item body' },
      { _isEnabled: false, title: 'Hidden help item', body: 'Hidden help content' }];
    var content = await preview(h);
    var serialized = JSON.stringify(content);
    ['Unique ID: resource-01', 'Resource description', 'https://example.com', 'Second resource',
      'Second resource description', 'Torque', 'Turning force', 'Help item body']
      .forEach(function(value) { assert(serialized.includes(value), value); });
    assert(!serialized.includes('Useful resources'));
    var headings = content.entries.filter(function(entry) { return entry.type === 'heading'; });
    assert.deepStrictEqual(headings.find(function(entry) { return entry.text === 'Torque'; }),
      { type: 'heading', text: 'Torque', level: 2 });
    assert(renderPreview(content).includes('<h3>Torque</h3>'));
    assert(headings.findIndex(function(entry) { return entry.text === 'Resources'; }) <
      headings.findIndex(function(entry) { return entry.text === 'Resource title'; }));
    ['Glossary', 'Resources'].forEach(function(title) {
      var index = content.entries.findIndex(function(entry) {
        return entry.type === 'heading' && entry.text === title;
      });
      assert.deepStrictEqual(content.entries[index - 1], { type: 'pageBreak' });
    });
    var firstResourceIndex = content.entries.findIndex(function(entry) { return entry.text === 'Resource title'; });
    assert.strictEqual(content.entries[firstResourceIndex - 1].type, 'separator');
    var secondResourceIndex = content.entries.findIndex(function(entry) { return entry.text === 'Second resource'; });
    assert.strictEqual(content.entries[secondResourceIndex - 1].type, 'separator');
    var zip = await unzipper.Open.buffer(await preview(h, {}, true));
    var xml = (await zip.files.find(function(file) { return file.path === 'word/document.xml'; }).buffer()).toString();
    var glossaryHeading = xml.match(/<w:p(?:\s[^>]*)?>[\s\S]*?<\/w:p>/g).find(function(paragraph) {
      return paragraph.includes('>Torque<');
    });
    assert(glossaryHeading.includes('<w:pStyle w:val="Heading3"/>'));
    assert(xml.includes('Unique ID: resource-01'));
    assert(!serialized.includes('Help popup'));
    assert(!serialized.includes('Hidden help'));
    help._popup._isEnabled = true;
    assert(JSON.stringify(await preview(h)).includes('Help instruction'));
    h.course._extensions._resources._isEnabled = false;
    delete config._enabledExtensions.glossary;
    help._isEnabled = false;
    content = JSON.stringify(await preview(h));
    ['Useful resources', 'Unique ID: resource-01', 'Torque', 'Help item body', 'Help text']
      .forEach(function(value) { assert(!content.includes(value), value); });
  });

  it('does not add an empty Help heading when a course page is already named Help', async function() {
    var h = fixture();
    h.records.contentobject[1].title = 'Help';
    h.course._extensions._help = { body: '', _popup: { _isEnabled: false, title: '', body: '' }, _items: [] };
    Object.assign(h.plugins.extensiontype[0].properties.pluginLocations.properties.course.properties._help.properties, {
      _popup: { type: 'object', properties: {
        _isEnabled: { type: 'boolean', default: false }, title: text, body: text
      } },
      _items: { type: 'array', items: { type: 'object', properties: { title: text, body: text } } }
    });
    var content = await preview(h);
    var helpHeadings = content.entries.filter(function(entry) {
      return entry.type === 'heading' && entry.text === 'Help';
    });
    assert.strictEqual(helpHeadings.length, 1);
    assert.strictEqual(helpHeadings[0].level, 1);
  });

  it('keeps only the first Hero asset and omits Hero labels from the content preview', async function() {
    var h = fixture(), getStorage = filestorage.getStorage;
    h.records.config[0]._enabledExtensions.hero = { targetAttribute: '_hero' };
    h.plugins.extensiontype.push({ extension: 'hero', properties: { pluginLocations: { properties: {
      contentobject: { properties: { _hero: { type: 'object', properties: {
        _backgroundImage: { type: 'object', properties: {
          src: { type: 'string', inputType: 'Asset:image' }, alt: text
        } },
        buttonLabel: text
      } } } }
    } } } });
    var secondHero = '2234567890abcdef12345678';
    h.records.contentobject[1]._extensions = { _hero: {
      _backgroundImage: { src: IMAGE, alt: 'First Hero image' }, buttonLabel: 'View'
    } };
    h.records.contentobject[0]._extensions = { _hero: {
      _backgroundImage: { src: secondHero, alt: 'Second Hero image' }, buttonLabel: 'Continue'
    } };
    h.records.asset.push({ _id: secondHero, filename: 'second.png', path: 'stored/second.png',
      repository: 'test', mimeType: 'image/png' });
    filestorage.getStorage = function(repository, callback) {
      callback(null, { getFileContents: function(file, callback) { callback(null, png); } });
    };
    try {
      var content = await preview(h, { images: true });
      var images = content.entries.filter(function(entry) { return entry.type === 'image'; });
      assert.strictEqual(images.length, 4, JSON.stringify(images));
      assert.strictEqual(images.filter(function(entry) { return entry.alt === 'First Hero image'; }).length, 1);
      assert.strictEqual(images.filter(function(entry) { return entry.alt === 'Second Hero image'; }).length, 0);
      assert.strictEqual(images[0].alt, 'First Hero image');
      var serialized = JSON.stringify(content.entries);
      ['View', 'Continue', 'Second Hero image'].forEach(function(value) {
        assert(!serialized.includes(value), value);
      });
      var wordZip = await unzipper.Open.buffer(await generate(h));
      var wordXml = (await wordZip.files.find(function(file) { return file.path === 'word/document.xml'; }).buffer()).toString();
      assert(wordXml.includes('First Hero image'));
      ['Second Hero image', 'View', 'Continue'].forEach(function(value) {
        assert(!wordXml.includes(value), value);
      });
    } finally { filestorage.getStorage = getStorage; }
  });

  it('deduplicates matching component variants and places distinct item variants side-by-side', async function() {
    var h = fixture(), getStorage = filestorage.getStorage;
    var secondAsset = '2234567890abcdef12345678';
    var variantGraphic = { type: 'object', properties: {
      large: { type: 'string', inputType: 'Asset:image' },
      small: { type: 'string', inputType: 'Asset:image' }
    } };
    h.plugins.componenttype[0].properties._graphic = variantGraphic;
    h.plugins.componenttype[0].properties._items.items.properties._graphic = variantGraphic;
    h.records.component[1].properties._graphic = { large: IMAGE, small: IMAGE };
    h.records.component[1].properties._items[0]._graphic = { large: IMAGE, small: secondAsset };
    h.records.asset.push({ _id: secondAsset, filename: 'second.png', path: 'stored/second.png',
      repository: 'test', mimeType: 'image/png' });
    filestorage.getStorage = function(repository, callback) {
      callback(null, { getFileContents: function(file, callback) { callback(null, png); } });
    };
    try {
      var content = await preview(h, { images: true });
      assert.strictEqual(content.entries.filter(function(entry) { return entry.type === 'image'; }).length, 2);
      var groups = content.entries.filter(function(entry) { return entry.type === 'imageGroup'; });
      assert.strictEqual(groups.length, 1);
      assert.strictEqual(groups[0].images.length, 2);
      var zip = await unzipper.Open.buffer(await generate(h));
      var xml = (await zip.files.find(function(file) { return file.path === 'word/document.xml'; }).buffer()).toString();
      assert.strictEqual((xml.match(/<w:drawing>/g) || []).length, 4);
      var paragraphs = xml.match(/<w:p(?:\s[^>]*)?>[\s\S]*?<\/w:p>/g);
      assert(paragraphs.some(function(paragraph) {
        return (paragraph.match(/<w:drawing>/g) || []).length === 2;
      }));
    } finally { filestorage.getStorage = getStorage; }
  });

  it('shares independently selected tenant images and screenshots with the Word export', async function() {
    var h = fixture(), getStorage = filestorage.getStorage, reads = 0;
    h.records.component[1].properties.screenshotAssetId = IMAGE;
    filestorage.getStorage = function(repository, callback) {
      assert.strictEqual(repository, 'test'); reads++;
      callback(null, { getFileContents: function(file, callback) {
        assert.strictEqual(file, 'stored/image.png'); callback(null, png);
      } });
    };
    try {
      for (var settings of [
        { images: false, screenshots: false, count: 0 },
        { images: true, screenshots: false, count: 3 },
        { images: false, screenshots: true, count: 1 },
        { images: true, screenshots: true, count: 4 }
      ]) {
        reads = 0;
        var content = await preview(h, settings);
        var images = content.entries.filter(function(entry) { return entry.type === 'image'; });
        assert.strictEqual(images.length, settings.count);
        assert.strictEqual(reads, Number(settings.images) + Number(settings.screenshots));
        assert.strictEqual(images.some(function(entry) { return entry.alt === 'Component screenshot'; }), settings.screenshots);
        assert(!content.entries.some(function(entry) { return entry.type === 'notice'; }));
        images.forEach(function(entry) { assert.strictEqual(entry.src, 'data:image/png;base64,' + png.toString('base64')); });
        var buffer = await preview(h, settings, true), zip = await unzipper.Open.buffer(buffer);
        var xml = (await zip.files.find(function(file) { return file.path === 'word/document.xml'; }).buffer()).toString();
        assert.strictEqual((xml.match(/<w:drawing>/g) || []).length, settings.count);
        assert(!xml.includes('Total word count'));
        assert(!xml.includes('bookmarkStart'));
        assert(!xml.includes('commentReference'));
        var parsed = await new Promise(function(resolve, reject) {
          generator.parseDocx(buffer, function(error, value) { if (error) reject(error); else resolve(value); });
        });
        assert(parsed.errors.length > 0);
      }
    } finally { filestorage.getStorage = getStorage; }
  });

  it('reports incomplete course structures and schema/database failures explicitly', async function() {
    for (var change of [
      function(h) { h.records.component[0]._parentId = 'missing'; },
      function(h) { h.plugins.componenttype = []; },
      function(h) { h.readError = 'component'; }
    ]) {
      var h = fixture(); change(h);
      await assert.rejects(preview(h), /detached|schema|Read failed/);
    }
  });
});

describe('full-course storyboard generation', function() {
  it('preserves course order and nested fields while omitting article/block information and course settings without modifying stored content', async function() {
    var h = fixture(), before = JSON.stringify([h.course, h.records, h.plugins, h.schemas]);
    var implementation = load('lib/storyboard.js', {
      './lightcourse/wordDocument': { generate: function(data, blocks, callback) { callback(null, { data: data, blocks: blocks }); } }
    });
    var result = await generate(h, implementation);
    assert.deepStrictEqual(Array.from(result.blocks, function(block) { return block.id; }),
      ['course', 'menu', 'nested-page', 'page-1', 'left', 'right', 'page-2']);
    var fields = result.blocks.find(function(block) { return block.id === 'left'; }).fields;
    assert.strictEqual(fields[0].path, 'uniqueId');
    assert.strictEqual(fields[0].text, 'c-01');
    assert(fields.some(function(field) { return field.path === '_items[0].body' && field.text === '<p>Item body</p>'; }));
    assert.deepStrictEqual(Array.from(result.blocks[0].fields, function(field) { return field.path; }), ['title', 'displayTitle']);
    assert.strictEqual(result.blocks.find(function(block) { return block.id === 'left'; }).heading, 'Text');
    assert.strictEqual(result.blocks.find(function(block) { return block.id === 'page-1'; }).heading, 'Page 2');
    assert.strictEqual(result.blocks.find(function(block) { return block.id === 'nested-page'; }).heading, 'Page 1.1');
    assert.strictEqual(result.blocks.find(function(block) { return block.id === 'menu'; }).heading, 'Menu 1');
    assert.strictEqual(result.blocks.find(function(block) { return block.id === 'left'; }).headingLevel, 2);
    assert(!result.blocks.find(function(block) { return block.id === 'right'; }).fields.some(function(field) {
      return field.path === 'uniqueId';
    }));
    assert(!JSON.stringify(result.blocks).includes('Help text'));
    assert(!JSON.stringify(result.blocks).includes('Do not export disabled text'));
    assert.strictEqual(result.data.storyboard, true);
    assert.strictEqual(result.data.totalWordCount, 30);
    assert.strictEqual(result.data._lightCourseId, undefined);
    assert.strictEqual(h.queries.length, 6);
    assert.strictEqual(h.schemaQueries.length, 4);
    assert.strictEqual(JSON.stringify([h.course, h.records, h.plugins, h.schemas]), before);
  });

  it('embeds tenant-library image bytes and uses light-course component layout without article/block details or import mapping', async function() {
    this.timeout(10000);
    var h = fixture(), getStorage = filestorage.getStorage;
    h.records.contentobject[1].displayTitle = 'First display';
    h.records.contentobject[1].linkText = 'First link';
    h.records.contentobject[3].displayTitle = 'Nested page';
    h.records.contentobject[0].displayTitle = 'Last display';
    h.records.contentobject[0].linkText = 'Last link';
    h.schemas.contentobject.properties.linkText = text;
    h.schemas.component.properties._extensions = { type: 'object', properties: {
      _tutor: { type: 'object', properties: { _button: { type: 'object', properties: {
        text: text, ariaLabel: text
      } } } }
    } };
    h.records.component[1]._extensions._tutor = { _button: {
      text: 'Tutor button text', ariaLabel: 'Tutor button aria label'
    } };
    filestorage.getStorage = function(repository, callback) {
      assert.strictEqual(repository, 'test');
      callback(null, { getFileContents: function(file, callback) {
        assert.strictEqual(file, 'stored/image.png'); callback(null, png);
      } });
    };
    try {
      var buffer = await generate(h), zip = await unzipper.Open.buffer(buffer);
      var xml = (await zip.files.find(function(file) { return file.path === 'word/document.xml'; }).buffer()).toString();
      var paragraphs = xml.match(/<w:p(?:\s[^>]*)?>[\s\S]*?<\/w:p>/g);
      var titleIndex = paragraphs.findIndex(function(paragraph) { return paragraph.includes('<w:pStyle w:val="Heading1"/>'); });
      assert(titleIndex !== -1);
      var tables = xml.match(/<w:tbl(?:\s[^>]*)?>[\s\S]*?<\/w:tbl>/g);
      var rows = tables[tables.length - 1].match(/<w:tr(?:\s[^>]*)?>[\s\S]*?<\/w:tr>/g);
      var totalCells = rows[rows.length - 1].match(/<w:tc(?:\s[^>]*)?>[\s\S]*?<\/w:tc>/g);
      var total = /<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>/.exec(totalCells[2])[1];
      assert(paragraphs[titleIndex + 1].includes('>Total word count: ' + total + '<'));
      ['Bicycle training', 'Page text', 'Left body', 'Right body', 'Item body', 'c-01', '| 12 words | left', '>4 words | right<']
        .forEach(function(value) { assert(xml.includes(value), value); });
      ['Course introduction', 'Article title', 'Article body', 'Block title', 'Block body', 'Help text', 'Hero image', '>Tags<']
        .forEach(function(value) { assert(!xml.includes(value), value); });
      var headings = paragraphs.filter(function(paragraph) {
        return paragraph.includes('<w:pStyle w:val="Heading3"/>');
      });
      assert.strictEqual(headings.length, 2);
      headings.forEach(function(heading, index) {
        assert(heading.includes('>Text<'));
        assert.strictEqual(heading.includes('<w:pageBreakBefore'), index === 1);
        assert(!heading.includes('Left component'));
        assert(!heading.includes('Right component'));
      });
      assert(!xml.includes('<w:pStyle w:val="Heading4"/>'));
      assert(!xml.includes('<w:pStyle w:val="Heading5"/>'));
      ['First display', 'Nested page', 'Last display'].forEach(function(value) {
        assert(xml.includes('>' + value + '<'), value);
      });
      ['Page 2', 'First page', 'Last page', 'First link', 'Last link',
        'Link Text', 'Tutor button text', 'Tutor button aria label', 'Extensions _tutor']
        .forEach(function(value) { assert(!xml.includes(value), value); });
      assert(xml.indexOf('Left body') < xml.indexOf('Right body'));
      assert(!xml.includes('Storyboard (export only)'));
      assert(!xml.includes('Developer information'));
      ['Add unique id here', 'Add graphics notes here', 'Add developer notes here'].forEach(function(value) {
        assert(!xml.includes(value), value);
      });
      assert(!xml.includes('Image unavailable:'));
      assert.strictEqual((xml.match(/<w:drawing>/g) || []).length, 3);
      assert(xml.indexOf('descr="Component image"') < xml.indexOf('>Left body'));
      assert(xml.indexOf('>Item body') < xml.indexOf('descr="Item image"'));
      var media = zip.files.filter(function(file) { return file.path.startsWith('word/media/') && !file.path.endsWith('/'); });
      assert(media.length >= 2);
      assert(media.some(function(file) { return file.path.endsWith('.svg'); }));
      assert((await Promise.all(media.map(function(file) { return file.buffer(); }))).some(function(buffer) { return buffer.equals(png); }));
      var custom = zip.files.find(function(file) { return file.path === 'docProps/custom.xml'; });
      if (custom) assert(!(await custom.buffer()).toString().includes('LightCourseWord'));
      var parsed = await new Promise(function(resolve, reject) {
        generator.parseDocx(buffer, function(error, parsed) { if (error) reject(error); else resolve(parsed); });
      });
      assert.notStrictEqual(parsed.formatVersion, 2);
      assert(documentImport.validateStructure(parsed, ['light-course-page']).length > 0);
    } finally { filestorage.getStorage = getStorage; }
  });

  it('includes course body words in the opening total even without course pages', async function() {
    var h = fixture();
    h.course.title = '';
    h.course.displayTitle = '';
    ['contentobject', 'article', 'block', 'component'].forEach(function(type) { h.records[type] = []; });
    var zip = await unzipper.Open.buffer(await generate(h));
    var xml = (await zip.files.find(function(file) { return file.path === 'word/document.xml'; }).buffer()).toString();
    assert(xml.includes('>Total word count: 2<'));
    assert(xml.indexOf('Untitled course') < xml.indexOf('Total word count: 2'));
    assert(!xml.includes('Storyboard (export only)'));
    assert(xml.indexOf('Total word count: 2') < xml.indexOf('Course content'));
  });

  it('omits empty component fields including nested items, but keeps configured text, zero strings and review notes', async function() {
    var h = fixture();
    var component = h.records.component[1];
    component.displayTitle = '<p>&nbsp;<br></p>';
    component.graphicsNotes = ' \n ';
    component.developerNotes = '<p>Keep this note</p>';
    component.properties._items.push({ title: '', body: '<p><br></p>' });
    h.schemas.component.properties.instruction = text;
    component.instruction = '0';
    var implementation = load('lib/storyboard.js', {
      './lightcourse/wordDocument': { generate: function(data, blocks, callback) { callback(null, blocks); } }
    });
    var blocks = await generate(h, implementation);
    var fields = blocks.find(function(block) { return block.id === 'left'; }).fields;
    ['displayTitle', 'graphicsNotes', '_items[1].title', '_items[1].body'].forEach(function(path) {
      assert(!fields.some(function(field) { return field.path === path; }), path);
    });
    assert(fields.some(function(field) { return field.path === 'instruction' && field.text === '0'; }));
    assert(fields.some(function(field) { return field.path === 'developerNotes' && field.text === '<p>Keep this note</p>'; }));
  });

  it('keeps image-only component content without empty field boxes or unique-ID placeholders', async function() {
    var h = fixture(), getStorage = filestorage.getStorage;
    h.records.component = [{
      _id: 'image-only', _parentId: 'block', _component: 'text', title: '', displayTitle: ' ',
      body: '<p><img src="course/assets/example.png" alt="Image-only content"></p>'
    }];
    filestorage.getStorage = function(repository, callback) {
      callback(null, { getFileContents: function(file, callback) { callback(null, png); } });
    };
    try {
      var zip = await unzipper.Open.buffer(await generate(h));
      var xml = (await zip.files.find(function(file) { return file.path === 'word/document.xml'; }).buffer()).toString();
      assert(xml.includes('>0 words | full<'));
      assert(xml.includes('descr="Image-only content"'));
      assert.strictEqual((xml.match(/<w:drawing>/g) || []).length, 1);
      ['Add title here', 'Add display title here', 'Add body here', 'Add unique id here',
        'Add graphics notes here', 'Add developer notes here'].forEach(function(value) {
        assert(!xml.includes(value), value);
      });
    } finally { filestorage.getStorage = getStorage; }
  });

  function collectBlocks(h) {
    return generate(h, load('lib/storyboard.js', {
      './lightcourse/wordDocument': { generate: function(data, blocks, callback) { callback(null, blocks); } }
    }));
  }

  function optionSchema(defaultEnabled) {
    return { type: 'object', properties: {
      _isEnabled: { type: 'boolean', default: defaultEnabled },
      title: text, body: text, ariaLabel: text, _graphic: graphic
    } };
  }

  ['text', 'graphic', 'simulation'].forEach(function(type) {
    [
      { name: 'disabled', stored: false, defaultValue: true, visible: false },
      { name: 'disabled by default', defaultValue: false, visible: false },
      { name: 'enabled', stored: true, defaultValue: false, visible: true },
      { name: 'enabled by default', defaultValue: true, visible: true }
    ].forEach(function(state) {
      it('respects ' + state.name + ' option groups for ' + type + ' components without changing saved content', async function() {
        var h = fixture(), component = h.records.component[1];
        if (type !== 'text') {
          var plugin = copy(h.plugins.componenttype[0]);
          plugin.component = type;
          h.plugins.componenttype.push(plugin);
          component._component = type;
        }
        h.schemas.component.properties._popup = optionSchema(state.defaultValue);
        component._popup = { title: 'Popup title', body: '<p>Popup body</p>', ariaLabel: 'Popup aria label',
          _graphic: { src: 'course/assets/example.png', alt: 'Popup image' } };
        if (state.stored !== undefined) component._popup._isEnabled = state.stored;
        var before = JSON.stringify([h.course, h.records, h.plugins, h.schemas]);
        var blocks = await collectBlocks(h);
        var block = blocks.find(function(block) { return block.id === 'left'; });
        assert.strictEqual(block.fields.some(function(field) { return field.path === '_popup.ariaLabel'; }), state.visible);
        assert.strictEqual(block.fields.some(function(field) { return field.path === '_popup.body'; }), state.visible);
        assert.strictEqual(block.images.some(function(image) { return image.path === '_popup._graphic.src'; }), state.visible);
        assert.strictEqual(block.wordCount, state.visible ? 21 : 12);
        assert(block.fields.some(function(field) { return field.path === 'body'; }));
        assert.strictEqual(JSON.stringify([h.course, h.records, h.plugins, h.schemas]), before);
      });
    });
  });

  it('recursively filters disabled ancestors and individual item options, including extensions and theme settings', async function() {
    var h = fixture(), component = h.records.component[1];
    h.schemas.component.properties._navigation = optionSchema(false);
    h.schemas.component.properties._navigation.properties._popup = optionSchema(true);
    component._navigation = { _isEnabled: false, ariaLabel: 'Hidden navigation',
      _popup: { _isEnabled: true, body: 'Hidden descendant' } };
    h.plugins.componenttype[0].properties._items.items.properties._tooltip = optionSchema(false);
    component.properties._items[0]._tooltip = { _isEnabled: false, ariaLabel: 'Hidden tooltip' };
    component.properties._items.push({ title: 'Second item', _tooltip: { _isEnabled: true, body: 'Visible tooltip' } });
    h.schemas.component.properties._extensions = { type: 'object', properties: { _option: optionSchema(false) } };
    component._extensions._option = { _isEnabled: false, ariaLabel: 'Hidden extension' };
    h.schemas.component.properties.themeSettings = { type: 'object', properties: { _option: optionSchema(false) } };
    component.themeSettings = { _option: { _isEnabled: false, body: 'Hidden theme text' } };
    var blocks = await collectBlocks(h);
    var block = blocks.find(function(block) { return block.id === 'left'; });
    assert(!JSON.stringify(block).includes('Hidden'));
    assert(block.fields.some(function(field) { return field.path === '_items[1]._tooltip.body' && field.text === 'Visible tooltip'; }));
    assert.strictEqual(block.wordCount, 16);
  });

  it('omits media labels and descriptions when no asset source is configured, without dropping other content', async function() {
    var h = fixture(), component = h.records.component[1];
    h.schemas.component.properties._graphic = copy(graphic);
    Object.assign(h.schemas.component.properties._graphic.properties, {
      ariaLabel: text, longdescription: text, attribution: text, description: text
    });
    component._graphic = { src: '', alt: 'Unused alternative text', ariaLabel: 'Unused aria label',
      longdescription: 'Unused long description', attribution: 'Unused attribution', description: 'Other configured text' };
    var block = (await collectBlocks(h)).find(function(block) { return block.id === 'left'; });
    assert(!JSON.stringify(block).includes('Unused'));
    assert(block.fields.some(function(field) { return field.path === '_graphic.description' && field.text === 'Other configured text'; }));
    assert(!block.images.some(function(image) { return image.path === '_graphic.src'; }));
    assert.strictEqual(block.wordCount, 13);
  });

  it('does not render or load disabled content/images and excludes them from the exported word count', async function() {
    var h = fixture(), getStorage = filestorage.getStorage, reads = 0;
    h.records.component = [h.records.component[0]];
    h.schemas.component.properties._popup = optionSchema(false);
    h.records.component[0]._popup = { _isEnabled: false, title: 'Hidden popup title',
      ariaLabel: 'Hidden accessibility label', body: '<p>Hidden popup body<img src="course/assets/example.png"></p>',
      _graphic: { src: 'course/assets/example.png', alt: 'Hidden popup image' } };
    filestorage.getStorage = function(repository, callback) {
      reads++;
      callback(null, { getFileContents: function(file, callback) { callback(null, png); } });
    };
    try {
      var zip = await unzipper.Open.buffer(await generate(h));
      var xml = (await zip.files.find(function(file) { return file.path === 'word/document.xml'; }).buffer()).toString();
      assert(!xml.includes('Hidden'));
      assert(!xml.includes('Image unavailable:'));
      assert(!xml.includes('<w:drawing>'));
      assert(xml.includes('>4 words | right<'));
      assert(xml.includes('>Total word count: 18<'));
      assert(xml.includes('Right body'));
      assert.strictEqual(reads, 0);
    } finally { filestorage.getStorage = getStorage; }
  });

  it('includes selected menu/theme locations but not course globals or unselected plugins', async function() {
    var h = fixture();
    h.records.config[0]._menu = 'adapt-menu-box';
    h.records.config[0]._theme = 'adapt-theme-vanilla';
    h.plugins.menutype.push({ name: 'adapt-menu-box', menu: 'box', globals: { label: text },
      properties: { pluginLocations: { properties: {
        contentobject: { properties: { intro: text } }
      } } } });
    h.plugins.themetype.push({ name: 'adapt-theme-vanilla', theme: 'vanilla',
      properties: { pluginLocations: { properties: {
        component: { properties: { caption: text } }, text: { properties: { detail: text } }
      } } } });
    h.plugins.themetype.push({ name: 'adapt-theme-unused', theme: 'unused',
      properties: { pluginLocations: { properties: { component: { properties: { hidden: text } } } } } });
    h.plugins.extensiontype[0].globals = { label: text };
    h.course._globals = { _menu: { _box: { label: 'Menu global text' } }, _extensions: { _help: { label: 'Help global text' } } };
    h.records.contentobject[1].menuSettings = { intro: 'Menu introduction' };
    h.records.component[1].themeSettings = { caption: 'Theme caption', detail: 'Text-specific detail', hidden: 'Unselected theme text' };
    var implementation = load('lib/storyboard.js', {
      './lightcourse/wordDocument': { generate: function(data, blocks, callback) { callback(null, blocks); } }
    });
    var blocks = await generate(h, implementation);
    var rootFields = blocks[0].fields;
    assert.deepStrictEqual(Array.from(rootFields, function(field) { return field.path; }), ['title', 'displayTitle']);
    assert(!JSON.stringify(blocks).includes('Menu global text'));
    assert(!JSON.stringify(blocks).includes('Help global text'));
    var pageFields = blocks.find(function(block) { return block.id === 'page-1'; }).fields;
    assert(pageFields.some(function(field) { return field.path === 'menuSettings.intro' && field.text === 'Menu introduction'; }));
    var componentFields = blocks.find(function(block) { return block.id === 'left'; }).fields;
    assert(componentFields.some(function(field) { return field.path === 'themeSettings.caption' && field.text === 'Theme caption'; }));
    assert(componentFields.some(function(field) { return field.path === 'themeSettings.detail' && field.text === 'Text-specific detail'; }));
    assert(!JSON.stringify(blocks).includes('Unselected theme text'));
  });

  it('uses the same fields and word count for nested and flat component properties', async function() {
    var h = fixture();
    h.plugins.componenttype[0].properties = { properties: {
      type: 'object', properties: h.plugins.componenttype[0].properties
    } };
    var implementation = load('lib/storyboard.js', {
      './lightcourse/wordDocument': { generate: function(data, blocks, callback) { callback(null, blocks); } }
    });
    var nested = await generate(h, implementation);
    h.plugins.componenttype[0].properties = h.plugins.componenttype[0].properties.properties.properties;
    var flat = await generate(h, implementation);
    assert.deepStrictEqual(copy(nested), copy(flat));
    assert.strictEqual(nested.find(function(block) { return block.id === 'left'; }).wordCount, 12);
  });

  function withCourseExtensions() {
    var h = fixture();
    h.records.config[0]._enabledExtensions.resources = { targetAttribute: '_resources' };
    h.records.config[0]._enabledExtensions.glossary = { targetAttribute: '_glossary' };
    h.course._extensions._resources = {
      _isEnabled: true, title: 'Useful resources', displayTitle: 'Reference library',
      description: 'Resources description', body: '<p>Resources introduction</p>', instruction: 'Choose a resource',
      _filterButtons: { all: 'Do not export filter labels' }, _drawerOrder: 3,
      _resourcesItems: [
        { _id: 'reference-sheet-01', title: 'Reference sheet', description: '<p>Resource details</p>',
          filename: 'reference.pdf', _link: 'course/assets/reference.pdf', _forceDownload: true,
          _isGlobal: true, _type: 'document' },
        { _id: 'reference-sheet-02', title: 'Second reference', description: 'Second details' }
      ]
    };
    h.course._extensions._glossary = {
      _isEnabled: true, title: 'Key terms', description: 'Glossary description',
      clearSearch: 'Do not export clear-search text', searchPlaceholder: 'Do not export search text',
      _glossaryItems: [
        { term: 'Torque', description: '<p>Turning force<img src="course/assets/example.png"></p>' },
        { term: 'Power', description: 'Rate of work' }
      ]
    };
    return h;
  }

  it('exports only Resources and Glossary headings and items, without extension settings', async function() {
    var h = withCourseExtensions(), getStorage = filestorage.getStorage;
    filestorage.getStorage = function(repository, callback) {
      callback(null, { getFileContents: function(file, callback) { callback(null, png); } });
    };
    try {
      var zip = await unzipper.Open.buffer(await generate(h));
      var xml = (await zip.files.find(function(file) { return file.path === 'word/document.xml'; }).buffer()).toString();
      ['Resources', 'Reference sheet', 'Unique ID: reference-sheet-01', 'Resource details', 'reference.pdf', 'course/assets/reference.pdf',
        'Second reference', 'Second details', 'Glossary', 'Torque', 'Turning force', 'Power', 'Rate of work']
        .forEach(function(value) { assert(xml.includes(value), value); });
      ['Useful resources', 'Reference library', 'Resources description', 'Resources introduction', 'Choose a resource',
        'Key terms', 'Glossary description'].forEach(function(value) { assert(!xml.includes(value), value); });
      ['Do not export', 'Filter buttons', 'Drawer order', 'Clear search', 'Search placeholder', 'Force download', 'Is global',
        'Image unavailable:'].forEach(function(value) { assert(!xml.includes(value), value); });
      assert.strictEqual((xml.match(/<w:drawing>/g) || []).length, 4);
      var paragraphs = xml.match(/<w:p(?:\s[^>]*)?>[\s\S]*?<\/w:p>/g);
      ['Glossary', 'Resources'].forEach(function(title) {
        assert(paragraphs.some(function(paragraph) {
          return paragraph.includes('<w:pStyle w:val="Heading2"/>') &&
            paragraph.includes('>' + title + '<') && paragraph.includes('<w:pageBreakBefore');
        }));
      });
      var horizontalRules = paragraphs.filter(function(paragraph) {
        return paragraph.includes('<w:pBdr>') && paragraph.includes('<w:bottom') &&
          !paragraph.includes('<w:top') && !paragraph.includes('<w:left') && !paragraph.includes('<w:right');
      });
      assert(horizontalRules.length >= 2);
      [['Reference sheet', 'Heading3'], ['Second reference', 'Heading3'], ['Torque', 'Heading3'], ['Power', 'Heading3']]
        .forEach(function(expected) {
        assert(paragraphs.some(function(paragraph) {
          return paragraph.includes('<w:pStyle w:val="' + expected[1] + '"/>') &&
            paragraph.includes('>' + expected[0] + '<');
        }), expected[0]);
      });
      assert(!xml.includes('<w:pStyle w:val="Heading4"/>'));
      assert(!xml.includes('<w:pStyle w:val="Heading5"/>'));
    } finally { filestorage.getStorage = getStorage; }
  });

  ['_resources', '_glossary'].forEach(function(attribute) {
    ['not-selected', 'disabled', 'absent', 'empty'].forEach(function(state) {
      it('handles ' + state + ' ' + attribute + ' content', async function() {
        var h = withCourseExtensions();
        if (state === 'not-selected') delete h.records.config[0]._enabledExtensions[attribute.slice(1)];
        if (state === 'disabled') h.course._extensions[attribute]._isEnabled = false;
        if (state === 'absent') delete h.course._extensions[attribute];
        if (state === 'empty') h.course._extensions[attribute][attribute + 'Items'] = [];
        var implementation = load('lib/storyboard.js', {
          './lightcourse/wordDocument': { generate: function(data, blocks, callback) { callback(null, blocks); } }
        });
        var blocks = await generate(h, implementation);
        assert.strictEqual(blocks.some(function(block) { return block.id === 'course:' + attribute; }), state === 'empty');
        assert(!blocks.some(function(block) { return block.id.startsWith('course:' + attribute + ':'); }));
      });
    });
  });

  it('resolves main-library IDs and paths but reports external, ambiguous and unsupported image references', async function() {
    var h = fixture(), getStorage = filestorage.getStorage, reads = 0;
    filestorage.getStorage = function(repository, callback) {
      callback(null, { getFileContents: function(file, callback) { reads++; callback(null, png); } });
    };
    try {
      var images = [IMAGE, '/api/asset/serve/' + IMAGE, 'assets/example.png', 'course/assets/example.png',
        'https://example.com/image.png', '/etc/image.png', 'assets/duplicate.png', 'assets/vector.svg']
        .map(function(src) { return { src: src }; });
      var assets = h.records.asset.concat([
        { filename: 'duplicate.png' }, { filename: 'duplicate.png' },
        { filename: 'vector.svg', mimeType: 'image/svg+xml' }
      ]);
      await wordImages.load(images, null, assets);
      images.slice(0, 4).forEach(function(image) { assert(image.options.data.equals(png)); });
      images.slice(4).forEach(function(image) { assert(image.error); });
      assert(images[6].error.includes('multiple'));
      assert(images[7].error.includes('support'));
      assert.strictEqual(reads, 4);
    } finally { filestorage.getStorage = getStorage; }
  });

  [
    function(h) { h.records.config = []; },
    function(h) { h.records.component[0]._parentId = 'missing'; },
    function(h) { h.plugins.componenttype = []; },
    function(h) { h.readError = 'article'; }
  ].forEach(function(breakSource, index) {
    it('reports invalid or unreadable course content explicitly (' + index + ')', async function() {
      var h = fixture();
      breakSource(h);
      await assert.rejects(generate(h), /configuration|detached|schema|Read failed/);
    });
  });
});

function routeHarness() {
  var h = { routes: {}, user: { _id: 'user', tenant: { _id: 'tenant' } }, roleAllowed: true, courseAllowed: true,
    course: { _id: 'course', _tenantId: 'tenant', title: 'E-bikes', tags: [{ title: 'Training' }] }, reads: 0, generated: 0 };
  var schemaDb = {};
  var db = { retrieve: function(type, query, options, callback) {
    h.reads++;
    h.courseOptions = options;
    assert.strictEqual(type, 'course');
    assert.strictEqual(query._tenantId, 'tenant');
    callback(h.readError, h.course ? [h.course] : []);
  } };
  var dismissed = new Set();
  db.conn = { db: { collection: function() { return {
    find: function(query) { return { toArray: async function() {
      if (h.storageError) throw h.storageError;
      return query._id.$in.filter(function(id) { return dismissed.has(id); }).map(function(id) { return { _id: id }; });
    } }; },
    updateOne: async function(query) { if (h.storageError) throw h.storageError; dismissed.add(query._id); },
    deleteOne: async function(query) { dismissed.delete(query._id); }
  }; } } };
  load('routes/document-export/index.js', {
    express: function() { return { get: function(route, callback) { h.routes[route] = callback; },
      post: function(route, callback) { h.routes[route] = callback; } }; },
    '../../lib/database': { getDatabase: function(callback, tenant) {
      assert(['tenant', 'master'].includes(tenant)); callback(null, tenant === 'master' ? schemaDb : db);
    } },
    '../../lib/permissions': {
      ignoreRoute: function() {}, buildResourceString: function(tenant, resource) { return tenant + resource; },
      hasPermission: function(user, action, resource, callback) {
        assert(['read', 'update'].includes(action)); callback(null, h.roleAllowed && (action !== 'update' || h.updateAllowed !== false));
      }
    },
    '../../lib/usermanager': { getCurrentUser: function() { return h.user; } },
    '../../lib/configuration': { getConfig: function(key) { assert.strictEqual(key, 'dbName'); return 'master'; } },
    '../../lib/logger': { log: function() {} }, '../../lib/lightcourse/documentGenerator': {},
    '../../lib/lightcourse/courseCheckFields': { full: async function() {
      h.generated++;
      if (h.generateError) throw h.generateError;
      return [{ text: 'Content', field: 'body' }];
    } },
    '../../lib/lightcourse/courseCheckRunner': { run: async function(fields, settings) {
      h.checkSettings = settings;
      return [{ category: 'Spacing', message: 'Review spacing', field: 'body',
        _courseCheckSourceIndex: fields[0]._courseCheckSourceIndex }];
    } },
    '../../lib/lightcourse/courseCheckDismissals': require('../lib/lightcourse/courseCheckDismissals'),
    '../../lib/fullCourseTranslationInventory': { build: async function(course, actualDb, actualSchemaDb) {
      h.generated++;
      assert.strictEqual(actualDb, db);
      assert.strictEqual(actualSchemaDb, schemaDb);
      if (h.generateError) throw h.generateError;
      return { version: 1, courseId: 'course', sourceLanguage: 'en', snapshot: 'a'.repeat(64),
        warnings: h.inventoryWarnings || [], fields: [{ id: 'field', recordType: 'course', recordId: 'course',
          location: [], path: ['title'], value: 'E-bikes' }] };
    } },
    '../../lib/storyboard': { generate: function(course, actualDb, actualSchemaDb, schemas, callback) {
      h.generated++;
      assert.strictEqual(actualDb, db); assert.strictEqual(actualSchemaDb, schemaDb);
      callback(h.generateError, Buffer.from('storyboard'));
    }, generateRead: function(course, actualDb, actualSchemaDb, schemas, callback, options) {
      h.generated++; h.options = options;
      assert.strictEqual(actualDb, db); assert.strictEqual(actualSchemaDb, schemaDb);
      callback(h.generateError, { title: 'E-bikes', entries: [] });
    }, generateReadDocx: function(course, actualDb, actualSchemaDb, schemas, callback, options) {
      h.generated++; h.options = options;
      assert.strictEqual(actualDb, db); assert.strictEqual(actualSchemaDb, schemaDb);
      callback(h.generateError, Buffer.from('content-only'));
    }, generateAudioScriptDocx: function(course, actualDb, actualSchemaDb, schemas, callback) {
      h.generated++;
      assert.strictEqual(actualDb, db); assert.strictEqual(actualSchemaDb, schemaDb);
      callback(h.generateError, Buffer.from('audio-script'));
    } },
    '../../': function() { return { contentmanager: {
      _contentSchemas: {}, getContentPlugin: function(type, callback) {
        assert.strictEqual(type, 'course');
        callback(null, { hasPermission: function(action, user, tenant, course, next) {
          next(null, h.courseAllowed && (action !== 'update' || h.pluginUpdateAllowed !== false));
        } });
      },
      create: function() { assert.fail('Full storyboard exports must not create light-course records'); }
    } }; }
  });
  h.request = function(tenant, query, preview) {
    return new Promise(function(resolve) {
      var res = { code: 200, headers: {},
        status: function(code) { this.code = code; return this; },
        setHeader: function(key, value) { this.headers[key] = value; },
        send: function(output) { resolve({ status: this.code, output: output, headers: this.headers }); },
        json: function(body) { resolve({ status: this.code, body: body, headers: this.headers }); }
      };
      h.routes['/document-export/:tenant/:id/' + (preview === 'check' ? 'course-check/full' : preview === 'translation' ? 'translation' :
        preview === 'audio' ? 'audio-script.docx' : preview ? 'content-preview' : 'storyboard.docx')]({
        params: { tenant: tenant || 'tenant', id: 'course' }, query: query || {}
      }, res);
    });
  };
  h.requestPreview = function(query) { return h.request('tenant', query, true); };
  h.dismiss = function(body, type, tenant) {
    return new Promise(function(resolve) {
      var res = { code: 200, status: function(code) { this.code = code; return this; },
        setHeader: function() {}, json: function(value) { resolve({ status: this.code, body: value }); } };
      h.routes['/document-export/:tenant/:id/course-check/:type/dismissals']({
        params: { tenant: tenant || 'tenant', id: 'course', type: type || 'full' },
        body: body, is: function() { return true; }
      }, res);
    });
  };
  return h;
}

describe('full-course storyboard route', function() {
  it('saves and restores dismissals only with update and course-sharing permission', async function() {
    var h = routeHarness();
    var checked = await h.request('tenant', {}, 'check');
    var body = { findingId: checked.body.findings[0].id, dismissed: true };
    assert.strictEqual((await h.dismiss(body, 'full', 'other')).status, 401);
    h.updateAllowed = false; assert.strictEqual((await h.dismiss(body)).status, 403);
    h.updateAllowed = true; h.pluginUpdateAllowed = false; assert.strictEqual((await h.dismiss(body)).status, 403);
    h.pluginUpdateAllowed = true;
    assert.strictEqual((await h.dismiss({ findingId: 'bad', dismissed: true })).status, 400);
    assert.strictEqual((await h.dismiss(body)).status, 200);
    assert.strictEqual((await h.request('tenant', {}, 'check')).body.findings[0].dismissed, true);
    body.dismissed = false;
    assert.strictEqual((await h.dismiss(body)).status, 200);
    assert.strictEqual((await h.request('tenant', {}, 'check')).body.findings[0].dismissed, false);
    h.storageError = new Error('Dismissal storage unavailable');
    assert.strictEqual((await h.dismiss(Object.assign({}, body, { dismissed: true }))).status, 500);
    var failedCheck = await h.request('tenant', {}, 'check');
    assert.strictEqual(failedCheck.status, 500);
    assert.strictEqual(failedCheck.body.message, 'Dismissal storage unavailable');
  });
  it('checks a full course only after role, tenant and course-sharing permissions', async function() {
    var h = routeHarness();
    h.course._courseCheck = { variant: 'en-US', acronymExceptions: ['API'] };
    var result = await h.request('tenant', {}, 'check');
    assert.strictEqual(result.status, 200);
    assert.strictEqual(result.body.findings[0].category, 'Spacing');
    assert.strictEqual(result.headers['Cache-Control'], 'no-store');
    assert.strictEqual(h.checkSettings.variant, 'en-US');
    h.roleAllowed = false;
    assert.strictEqual((await h.request('tenant', {}, 'check')).status, 403);
    h.roleAllowed = true; h.courseAllowed = false;
    assert.strictEqual((await h.request('tenant', {}, 'check')).status, 403);
    assert.strictEqual((await h.request('other', {}, 'check')).status, 401);
  });
  it('downloads DOCX using course access, tenant data, master schemas and a safe tagged filename', async function() {
    var h = routeHarness(), result = await h.request();
    assert.strictEqual(result.status, 200);
    assert.strictEqual(result.headers['Content-Type'], 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
    assert(result.headers['Content-Disposition'].includes('Training_E-bikes_storyboard.docx'));
    assert.strictEqual(result.output.toString(), 'storyboard');
  });
  it('rejects anonymous, cross-tenant, read-denied and unshared-course requests without generating a document', async function() {
    var h = routeHarness();
    h.user = null; assert.strictEqual((await h.request()).status, 401);
    h.user = { _id: 'user', tenant: { _id: 'other' } }; assert.strictEqual((await h.request()).status, 401);
    h.user.tenant._id = 'tenant'; h.roleAllowed = false; assert.strictEqual((await h.request()).status, 403);
    assert.strictEqual(h.reads, 0);
    h.roleAllowed = true; h.courseAllowed = false; assert.strictEqual((await h.request()).status, 403);
    assert.strictEqual(h.generated, 0);
  });
  it('returns explicit missing-course and generation errors', async function() {
    var h = routeHarness(); h.course = null;
    assert.strictEqual((await h.request()).status, 404);
    h = routeHarness(); h.generateError = new Error('Cannot build storyboard');
    var result = await h.request();
    assert.strictEqual(result.status, 500);
    assert.strictEqual(result.body.message, 'Cannot build storyboard');
  });
});

describe('full-course translation export route', function() {
  it('downloads each format after course permission checks using unpopulated source data', async function() {
    for (var format of ['xliff', 'csv', 'json']) {
      var h = routeHarness(), result = await h.request('tenant', { format: format }, 'translation');
      assert.strictEqual(result.status, 200);
      assert.strictEqual(result.headers['Cache-Control'], 'no-store');
      assert(result.headers['Content-Disposition'].includes('_translation.' + (format === 'xliff' ? 'xlf' : format)));
      assert(result.output.includes('E-bikes'));
      assert.strictEqual(h.courseOptions.populate, undefined);
      assert.strictEqual(h.generated, 1);
    }
  });

  it('rejects invalid formats, unauthorized users and incomplete inventories', async function() {
    var h = routeHarness();
    assert.strictEqual((await h.request('tenant', { format: 'pdf' }, 'translation')).status, 400);
    assert.strictEqual(h.reads, 0);
    h.roleAllowed = false;
    assert.strictEqual((await h.request('tenant', { format: 'json' }, 'translation')).status, 403);
    h.roleAllowed = true; h.courseAllowed = false;
    assert.strictEqual((await h.request('tenant', { format: 'json' }, 'translation')).status, 403);
    h.courseAllowed = true; h.inventoryWarnings = [{ code: 'unmapped', recordType: 'component',
      recordId: 'component', path: ['properties', 'missing'] }];
    var result = await h.request('tenant', { format: 'json' }, 'translation');
    assert.strictEqual(result.status, 422);
    assert(result.body.message.includes('unmapped'));
    assert(result.body.message.includes('missing'));
  });

  it('downloads an importable Word translation with the correct content type', async function() {
    var h = routeHarness(), result = await h.request('tenant', { format: 'docx' }, 'translation');
    assert.strictEqual(result.status, 200);
    assert.strictEqual(result.headers['Content-Type'], 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
    assert(result.headers['Content-Disposition'].includes('_translation.docx'));
    var parsed = await require('../lib/fullCourseTranslationWord').parse(result.output);
    assert.strictEqual(parsed.fields[0].target, 'E-bikes');
  });
});

describe('full-course content preview route', function() {
  it('uses the existing course permissions for uncached JSON and content-only Word downloads', async function() {
    var h = routeHarness(), result = await h.requestPreview({ images: 'true', screenshots: 'false' });
    assert.strictEqual(result.status, 200);
    assert.strictEqual(result.body.title, 'E-bikes');
    assert.strictEqual(result.headers['Cache-Control'], 'no-store');
    assert.deepStrictEqual(copy(h.options), { images: true });
    result = await h.requestPreview({ format: 'docx', images: 'false', screenshots: 'true' });
    assert.strictEqual(result.status, 200);
    assert.strictEqual(result.output.toString(), 'content-only');
    assert(result.headers['Content-Disposition'].includes('Training_E-bikes_content-preview.docx'));
    assert.deepStrictEqual(copy(h.options), { images: false });
  });

  it('rejects anonymous, cross-tenant and denied access without generating preview content', async function() {
    var h = routeHarness();
    h.user = null; assert.strictEqual((await h.requestPreview()).status, 401);
    h.user = { _id: 'user', tenant: { _id: 'other' } }; assert.strictEqual((await h.requestPreview()).status, 401);
    h.user.tenant._id = 'tenant'; h.roleAllowed = false; assert.strictEqual((await h.requestPreview()).status, 403);
    assert.strictEqual(h.reads, 0);
    h.roleAllowed = true; h.courseAllowed = false; assert.strictEqual((await h.requestPreview()).status, 403);
    assert.strictEqual(h.generated, 0);
  });

  it('rejects malformed options and explicitly reports missing courses and failed generation', async function() {
    var h = routeHarness();
    for (var query of [{ format: 'html' }, { images: 'yes' }, { screenshots: ['true', 'false'] }]) {
      assert.strictEqual((await h.requestPreview(query)).status, 400);
    }
    assert.strictEqual(h.reads, 0);
    h.course = null; assert.strictEqual((await h.requestPreview()).status, 404);
    h = routeHarness(); h.generateError = new Error('Cannot build content preview');
    var result = await h.requestPreview();
    assert.strictEqual(result.status, 500);
    assert.strictEqual(result.body.message, 'Cannot build content preview');
  });
});

describe('full-course audio script', function() {
  it('exports component and item transcripts with correct word counts and rejects disabled audio', async function() {
    var h = fixture();
    function audio() {
      return new Promise(function(resolve, reject) {
        storyboard.generateAudioScriptDocx(h.course, h.db, h.schemaDb, h.schemas, function(error, result) {
          if (error) reject(error); else resolve(result);
        });
      });
    }
    await assert.rejects(audio(), /audio extension is not enabled/);
    h.records.config[0]._enabledExtensions.audio = { targetAttribute: '_audio' };
    h.records.component[1]._extensions._audio = {
      transcript: '<p>Hello there</p>',
      _componentItems: { _items: [{ transcript: '<p>Item narration here</p>' }] }
    };
    var zip = await unzipper.Open.buffer(await audio());
    var xml = (await zip.files.find(function(file) { return file.path === 'word/document.xml'; }).buffer()).toString();
    assert(xml.includes('Hello there'));
    assert(xml.includes('Item narration here'));
    assert(xml.includes('Item title'));
    assert(xml.includes('Total word count: 5'));
    assert(!xml.includes('Left body'));
  });

  it('uses full-course permissions and reports disabled audio on the audio route', async function() {
    var h = routeHarness(), result = await h.request('tenant', {}, 'audio');
    assert.strictEqual(result.status, 200);
    assert.strictEqual(result.output.toString(), 'audio-script');
    assert(result.headers['Content-Disposition'].includes('Training_E-bikes_audio-script.docx'));
    h.courseAllowed = false;
    assert.strictEqual((await h.request('tenant', {}, 'audio')).status, 403);
    h.courseAllowed = true;
    h.generateError = Object.assign(new Error('Audio disabled'), { statusCode: 400 });
    result = await h.request('tenant', {}, 'audio');
    assert.strictEqual(result.status, 400);
    assert.strictEqual(result.body.message, 'Audio disabled');
  });
});

describe('full-course document export overlay (isolated)', function() {
  it('closes the course check modal and aborts a pending request', function() {
    var aborted = 0, removed = 0, closed = 0, scrollRestored = 0;
    var origin = { trigger: function(event) {
      if (event === 'modal:closed') closed++;
    } };
    var checkProto = load('frontend/src/modules/lightCourseEditor/views/lightCourseCheckView.js', {
      'core/origin': origin,
      'core/views/originView': { extend: function(value) { return value; }, prototype: { remove: function() { removed++; } } },
      '../languageSettings': {}, '../courseCheckResults': {}
    });
    var modalProto = load('frontend/src/modules/modal/views/modalView.js', { 'core/origin': origin }, {
      Backbone: { View: { extend: function(value) { return value; } } },
      $: function() { return { removeClass: function(name) {
        assert.strictEqual(name, 'no-scroll'); scrollRestored++;
      } }; }
    });
    var check = Object.create(checkProto);
    check.request = { abort: function() { assert(check.disposed); aborted++; } };
    var modal = Object.create(modalProto);
    modal.modalView = check;
    modal.options = {};
    modal.remove = function() { removed++; };
    var prevented = false;
    modal.onCloseButtonClicked({ preventDefault: function() { prevented = true; } });
    assert(prevented);
    assert.strictEqual(aborted, 1);
    assert.strictEqual(removed, 2);
    assert.strictEqual(closed, 1);
    assert.strictEqual(scrollRestored, 1);
  });

  it('marks only affected Full Course components without a count', function() {
    var appended, count = 0;
    var origin = { editor: { data: { course: new Backbone.Model({ _id: 'course' }),
      _courseCheckResult: { courseId: 'course', components: { component: ['body'] } } } },
      l10n: { t: function() { return 'Course check'; } } };
    var target = { first: function() { return this; }, children: function() {
      return { remove: function() { appended = null; } };
    }, append: function(value) { appended = value.textValue; } };
    var proto = load('frontend/src/modules/editor/global/views/editorOriginView.js', {
      'core/origin': origin,
      'core/views/originView': { extend: function(value) { return value; } },
      'core/helpers': {},
      'modules/lightCourseEditor/courseCheckHighlights': courseCheckHighlights
    }, { $: function() { return { attr: function() { return this; },
      text: function(value) { this.textValue = value; return this; } }; } });
    var view = Object.create(proto);
    view.model = new Backbone.Model({ _id: 'component' });
    view.$el = { is: function() { return true; }, find: function() { count++; return target; } };
    view.renderCourseCheckMarker();
    assert.strictEqual(appended, 'Course check');
    delete origin.editor.data._courseCheckResult;
    view.renderCourseCheckMarker();
    assert.strictEqual(appended, null);
    assert.strictEqual(count, 2);
    view.$el.is = function() { return false; };
    view.renderCourseCheckMarker();
    assert.strictEqual(count, 2);
  });

  it('highlights Full Course component forms and clears only a successfully saved component', function() {
    var classes = [], events = [];
    var body = { $el: { addClass: function(name) { classes.push(name); } }, editor: {} };
    var result = { courseId: 'course', components: { component: ['body'], other: ['title'] } };
    var origin = { editor: { data: { course: new Backbone.Model({ _id: 'course' }), _courseCheckResult: result } },
      trigger: function(event) { events.push(event); } };
    var proto = load('frontend/src/modules/editor/global/views/editorOriginView.js', {
      'core/origin': origin,
      'core/views/originView': { extend: function(value) { return value; } },
      'core/helpers': {},
      'modules/lightCourseEditor/courseCheckHighlights': courseCheckHighlights
    }, { _: { bind: function(fn, context) { return fn.bind(context); }, delay: function() {} } });
    var view = Object.assign(Object.create(proto), {
      model: new Backbone.Model({ _id: 'component' }), form: { fields: { body: body }, el: {} },
      $el: { is: function(selector) { return selector === '.component-edit'; } },
      $: function() { return { append: function() {} }; },
      scrollToPendingFieldset: function() {}, setViewToReady: function() {}
    });
    view.postRender();
    assert.deepStrictEqual(classes, ['course-check-field']);
    view.onSaveSuccess();
    assert.deepStrictEqual(result.components, { other: ['title'] });
    assert.deepStrictEqual(events, ['courseCheck:results', 'editor:refreshData']);
  });

  it('waits for saves, rejects stale check results and saves changed Full Course language settings', function() {
    var elements = {}, requests = [], saveOptions, saved, flagged = 0;
    function element(selector) {
      return elements[selector] || (elements[selector] = {
        value: '', checked: false,
        prop: function(key, value) { if (arguments.length === 1) return this[key]; this[key] = value; return this; },
        val: function(value) { if (!arguments.length) return this.value; this.value = value; return this; },
        text: function(value) { this.value = value; return this; },
        empty: function() { this.value = ''; return this; },
        html: function(value) { this.value = value; return this; }
      });
    }
    var jquery = { ajax: function(options) {
      var request = { options: options, done: function(callback) { this.success = callback; return this; },
        fail: function(callback) { this.failure = callback; return this; } };
      requests.push(request); return request;
    } };
    var origin = { sessionModel: { get: function() { return 'tenant'; } },
      l10n: { t: function(key) { return key; } } };
    var proto = load('frontend/src/modules/lightCourseEditor/views/lightCourseCheckView.js', {
      'core/origin': origin,
      'core/views/originView': { extend: function(value) { return value; }, prototype: { remove: function() {} } },
      '../languageSettings': require('../frontend/src/modules/lightCourseEditor/languageSettings'),
      '../courseCheckResults': require('../frontend/src/modules/lightCourseEditor/courseCheckResults')
    }, { $: jquery, Handlebars: { templates: { lightCourseCheckResults: function() { return 'results'; } } } });
    var view = Object.create(proto);
    view.$ = element; view.$el = { attr: function() {} };
    view.model = new Backbone.Model({ _id: 'course', revision: 3 });
    view.prepare = function(callback) { callback({ responseJSON: { message: 'Save failed' } }); };
    view.run();
    assert.strictEqual(requests.length, 0);
    assert.strictEqual(element('.course-check-status').value, 'Save failed');
    view.prepare = function(callback) { callback(); };
    view.onFindings = function() { flagged++; return false; };
    view.run();
    assert(requests[0].options.url.includes('course-check/light?revision=3'));
    requests[0].success({ findings: [{ category: 'Spacing', id: 'a'.repeat(64), dismissed: false }] });
    assert.strictEqual(view.findings, null);
    assert.strictEqual(element('.course-check-status').value, 'app.coursecheckstale');
    view.onFindings = function() { flagged++; };
    view.run();
    requests[1].success({ findings: [{ category: 'Spacing', id: 'a'.repeat(64), dismissed: false }] });
    assert.strictEqual(flagged, 2);
    assert.strictEqual(view.findings.length, 1);
    assert.strictEqual(element('.course-check-download').disabled, false);

    view.isFull = true;
    view.model.save = function(data, options) { saved = data; saveOptions = options; };
    element('.course-check-variant').val('en-US');
    element('.course-check-acronym').prop('checked', false);
    element('.course-check-exceptions').val('api, LMS');
    view.run();
    assert.strictEqual(saved._courseCheck.variant, 'en-US');
    assert.deepStrictEqual(Array.from(saved._courseCheck.acronymExceptions), ['API', 'LMS']);
    assert.strictEqual(requests.length, 2);
    saveOptions.success();
    assert(requests[2].options.url.endsWith('course-check/full'));
  });

  it('moves findings only after a successful dismissal or restore and updates component indicators', function() {
    var requests = [], elements = {}, rendered, marked;
    function element(selector) {
      return elements[selector] || (elements[selector] = {
        prop: function() { return this; }, text: function(value) { this.value = value; return this; },
        html: function(value) { this.value = value; return this; }, each: function() { return this; }
      });
    }
    function jquery(target) { return { attr: function() { return target.id; } }; }
    jquery.ajax = function(options) {
      var request = { options: options, done: function(callback) { this.success = callback; return this; },
        fail: function(callback) { this.failure = callback; return this; } };
      requests.push(request); return request;
    };
    var origin = { sessionModel: { get: function() { return 'tenant'; } },
      l10n: { t: function(key) { return key; } } };
    var proto = load('frontend/src/modules/lightCourseEditor/views/lightCourseCheckView.js', {
      'core/origin': origin,
      'core/views/originView': { extend: function(value) { return value; }, prototype: { remove: function() {} } },
      '../languageSettings': require('../frontend/src/modules/lightCourseEditor/languageSettings'),
      '../courseCheckResults': require('../frontend/src/modules/lightCourseEditor/courseCheckResults')
    }, { $: jquery, Handlebars: { templates: { lightCourseCheckResults: function(context) {
      rendered = context; return 'results';
    } } } });
    var finding = { id: 'a'.repeat(64), category: 'Spacing', componentId: 'component', field: 'body', dismissed: false };
    var view = Object.assign(Object.create(proto), {
      $: element, $el: { attr: function() {} }, model: new Backbone.Model({ _id: 'course' }),
      checkRevision: 3, findings: [finding], onFindings: function(items) { marked = items; }
    });
    function click() { view.toggleDismissal({ preventDefault: function() {}, currentTarget: { id: finding.id } }); }
    click();
    assert.strictEqual(finding.dismissed, false);
    assert.deepStrictEqual(JSON.parse(requests[0].options.data), { findingId: finding.id, dismissed: true, revision: 3 });
    requests[0].failure({ responseJSON: { message: 'Not permitted' } });
    assert.strictEqual(finding.dismissed, false);
    assert.strictEqual(element('.course-check-status').value, 'Not permitted');
    click(); requests[1].success({ success: true });
    assert.strictEqual(finding.dismissed, true);
    assert.strictEqual(marked.length, 0);
    assert.strictEqual(rendered.sections[1].dismissed, true);
    click(); requests[2].success({ success: true });
    assert.strictEqual(finding.dismissed, false);
    assert.strictEqual(marked.length, 1);
    assert.strictEqual(rendered.sections.length, 1);
  });

  it('only checks AI translation availability when the feature is enabled', function() {
    var requests = [], button = { length: 1, hidden: true, prop: function(key, value) { this[key] = value; } };
    var origin = { constants: {}, sessionModel: { get: function() { return 'tenant'; } } };
    function jquery() { return { on: function() {} }; }
    jquery.ajax = function(options) {
      var request = { options: options, done: function(callback) { this.success = callback; return this; },
        fail: function(callback) { this.failure = callback; return this; } };
      requests.push(request);
      return request;
    };
    var proto = load('frontend/src/modules/sidebar/views/sidebarItemView.js', {
      'core/origin': origin, 'core/views/originView': { extend: function(value) { return value; } },
      './sidebarFieldsetFilterView': {}, backbone: {}, 'core/helpers': {},
      'modules/editor/global/views/editorDocumentExportView': {},
      'modules/lightCourseEditor/views/lightCourseCheckView': {},
      'modules/lightCourseEditor/courseCheckHighlights': courseCheckHighlights,
      'modules/editor/global/views/editorAITranslationView': {},
      'modules/editor/global/views/editorTranslationManagementView': {}
    }, { $: jquery, window: {} });
    var view = Object.create(proto);
    view.$ = function(selector) { return selector === '.editor-common-sidebar-ai-translate' ? button : {}; };
    view.onWindowClick = function() {};
    view.postRender();
    assert.strictEqual(requests.length, 0);
    origin.constants.enableAITranslation = true;
    view.postRender();
    assert.strictEqual(requests.length, 1);
    assert.strictEqual(requests[0].options.url, 'ai-translation/tenant/availability');
    requests[0].success();
    assert.strictEqual(button.hidden, false);
    button.hidden = true;
    view.postRender();
    if (requests[1].failure) requests[1].failure({ status: 500 });
    assert.strictEqual(button.hidden, true);
  });

  it('enables AI translation by default but allows the server to disable it', function() {
    var config = new (require('../lib/configuration').constructor)();
    assert.strictEqual(config.getConfig('enableAITranslation'), true);
    assert.strictEqual(config.getAllClientSideConfigs().enableAITranslation, true);
    config.setConfig('enableAITranslation', false);
    assert.notStrictEqual(config.getConfig('enableAITranslation'), true);
    assert.notStrictEqual(config.getAllClientSideConfigs().enableAITranslation, true);
  });

  it('exposes the AI feature flag, but not unrelated server configuration, to the client', function() {
    var config = require('../lib/configuration'), previous = config.conf;
    try {
      config.conf = { enableAITranslation: true, translationSecret: 'not-for-client' };
      var exposed = config.getAllClientSideConfigs();
      assert.strictEqual(exposed.enableAITranslation, true);
      assert.strictEqual(exposed.translationSecret, undefined);
    } finally { config.conf = previous; }
  });

  it('opens course check from the sidebar above the document overlay', function() {
    var template = fs.readFileSync(path.join(ROOT, 'frontend/src/modules/editor/global/templates/partials/part_editorCommon.hbs'), 'utf8');
    assert(template.indexOf('editor-common-sidebar-document-export') > template.indexOf('editor-common-sidebar-export'));
    assert(template.indexOf('editor-common-sidebar-course-check') > template.indexOf('editor-common-sidebar-export'));
    assert(template.indexOf('editor-common-sidebar-course-check') < template.indexOf('editor-common-sidebar-document-export'));
    assert(template.indexOf('editor-common-sidebar-ai-translate') > template.indexOf('editor-common-sidebar-document-export'));
    assert(template.indexOf('editor-common-sidebar-document-export') < template.indexOf('class="separator"'));
    assert(!template.includes('editor-common-sidebar-storyboard'));
    var exportTemplate = fs.readFileSync(path.join(ROOT, 'frontend/src/modules/editor/global/templates/editorDocumentExport.hbs'), 'utf8');
    assert(!exportTemplate.includes('editor-document-course-check'));
    var opened, modalView = {}, checkView = {}, aiView = {}, managementView = {};
    var course = new Backbone.Model({ _id: 'course' }), editorData = { course: course };
    var proto = load('frontend/src/modules/sidebar/views/sidebarItemView.js', {
      'core/origin': {
        editor: { data: editorData },
        l10n: { t: function(key) { return key; } },
        trigger: function(event, view, options) { opened = { event: event, view: view, options: options }; }
      },
      'core/views/originView': { extend: function(proto) { return proto; } },
      './sidebarFieldsetFilterView': {}, backbone: {}, 'core/helpers': {},
      'modules/editor/global/views/editorDocumentExportView': modalView,
      'modules/lightCourseEditor/views/lightCourseCheckView': checkView,
      'modules/lightCourseEditor/courseCheckHighlights': courseCheckHighlights,
      'modules/editor/global/views/editorAITranslationView': aiView,
      'modules/editor/global/views/editorTranslationManagementView': managementView
    });
    proto[proto.events['click button.editor-common-sidebar-document-export']]();
    assert.strictEqual(opened.event, 'modal:open');
    assert.strictEqual(opened.view, modalView);
    assert.strictEqual(opened.options.model, course);
    assert.strictEqual(opened.options._shouldShowDoneButton, false);
    proto[proto.events['click button.editor-common-sidebar-course-check']]();
    assert.strictEqual(opened.event, 'modal:open');
    assert.strictEqual(opened.view, checkView);
    assert.strictEqual(opened.options.model, course);
    assert.strictEqual(opened.options.isFull, true);
    opened.options.onFindings([{ nodeId: 'component', componentId: 'component', field: 'body',
      ancestorIds: ['block', 'article'] }, { nodeId: 'article', field: 'body' }]);
    assert.strictEqual(opened.event, 'courseCheck:results');
    assert.deepStrictEqual(copy(editorData._courseCheckResult), {
      courseId: 'course', components: { component: ['body'] }
    });
    proto[proto.events['click button.editor-common-sidebar-ai-translate']]();
    assert.strictEqual(opened.view, aiView);
    assert.strictEqual(opened.options.model, course);
    proto[proto.events['click button.editor-common-sidebar-translations']]();
    assert.strictEqual(opened.view, managementView);
    assert.strictEqual(opened.options.model, course);
  });

  it('gates audio, opens the preview and safely handles downloads and errors', function() {
    var options, calls = 0, aborted = 0, removed = false, events = [];
    var elements = {};
    function element(selector) {
      return elements[selector] || (elements[selector] = {
        prop: function(key, value) { this[key] = value; return this; },
        text: function(value) { this.value = value; return this; },
        val: function() { return this.value; }
      });
    }
    var course = new Backbone.Model({ _id: 'course', title: 'E-bikes' });
    var config = new Backbone.Model({ _enabledExtensions: {} }), previewView = {};
    var proto = load('frontend/src/modules/editor/global/views/editorDocumentExportView.js', {
      'core/origin': { editor: { data: { config: config } }, sessionModel: { get: function() { return 'tenant'; } },
        l10n: { t: function(key) { return key; } }, trigger: function() { events.push(Array.from(arguments)); } },
      'core/views/originView': { extend: function(proto) { return proto; }, prototype: { remove: function() { removed = true; } } },
      'modules/lightCourseEditor/views/lightCourseReadView': previewView,
      'modules/lightCourseEditor/wordExport': function(model, actual) {
        calls++; assert.strictEqual(model, course); options = actual; return { abort: function() { aborted++; } };
      }
    });
    var view = Object.create(proto);
    view.model = course; view.$ = element; view.setViewToReady = function() {};
    view.postRender(); assert.strictEqual(element('.editor-document-audio-section').hidden, true);
    config.set('_enabledExtensions', { audio: { targetAttribute: '_audio' } });
    view.postRender(); assert.strictEqual(element('.editor-document-audio-section').hidden, false);
    view.exportStoryboard(); view.exportStoryboard();
    assert.strictEqual(calls, 1);
    assert.strictEqual(options.url, 'document-export/tenant/course/storyboard.docx');
    assert.strictEqual(element('button').disabled, true);
    options.error({ responseJSON: { message: 'Export failed' } });
    assert.strictEqual(element('.editor-document-status').value, 'Export failed');
    assert.strictEqual(element('button').disabled, false);
    view.showContentPreview();
    assert.strictEqual(events[0][0], 'modal:onCancel');
    assert.strictEqual(events[1][1], previewView);
    assert.strictEqual(events[1][2].sourceUrl, 'document-export/tenant/course/content-preview');
    view.exportAudio(); assert.strictEqual(options.url, 'document-export/tenant/course/audio-script.docx');
    options.success(); assert.strictEqual(view.busy, false);
    view.exportAudio(); view.remove();
    assert.strictEqual(aborted, 1); assert.strictEqual(removed, true); assert.strictEqual(options.isDisposed(), true);
  });

  it('starts with no client selected and resets selection after saving credentials', function() {
    var elements = {}, requests = [], selectedOnLoad = [];
    function element(selector) {
      return elements[selector] || (elements[selector] = {
        value: '', options: [],
        val: function(value) { if (!arguments.length) return this.value; this.value = value; return this; },
        text: function(value) { this.textValue = value; return this; },
        prop: function(key, value) { if (arguments.length === 1) return this[key]; this[key] = value; return this; },
        empty: function() { this.options = []; this.value = ''; return this; }
      });
    }
    function jquery() {
      return { val: function(value) { this.value = value; return this; },
        text: function(value) { this.label = value; return this; },
        appendTo: function(select) { select.options.push(this); return this; } };
    }
    jquery.ajax = function(options) {
      var request = { options: options, done: function(callback) { this.onDone = callback; return this; },
        fail: function(callback) { this.onFail = callback; return this; } };
      requests.push(request); return request;
    };
    var proto = load('frontend/src/modules/editor/global/views/editorAITranslationView.js', {
      'core/origin': { sessionModel: { get: function() { return 'tenant'; } },
        l10n: { t: function(key) { return key; } } },
      'core/views/originView': { extend: function(value) { return value; } }
    }, { $: jquery });
    var view = Object.create(proto); view.$ = element;
    view.setBusy = function() {};
    view.loadGlossaries = function() { selectedOnLoad.push(element('.ai-translation-client').value); };
    view.loadClients();
    requests[0].onDone({ clients: ['ILO', 'LUDIAN'], canManage: true });
    var select = element('.ai-translation-client');
    assert.deepStrictEqual(select.options.map(function(option) { return option.value; }), ['', 'ILO', 'LUDIAN']);
    assert.strictEqual(select.options[0].label, 'app.aitranslationselectclient');
    assert.strictEqual(select.value, '');
    assert.deepStrictEqual(selectedOnLoad, ['']);
    select.value = 'ILO';
    element('.ai-client-name').value = 'LUDIAN';
    element('.ai-client-endpoint').value = 'https://example.test';
    element('.ai-client-region').value = 'region';
    element('.ai-client-key').value = 'key';
    view.saveClient();
    requests[1].onDone();
    requests[2].onDone({ clients: ['ILO', 'LUDIAN'], canManage: true });
    assert.strictEqual(select.value, '');
    assert.deepStrictEqual(selectedOnLoad, ['', '']);
  });

  it('protects unsaved glossary edits when the client is deselected', function() {
    var selected = '', pending, reset = false, aborted = false, status;
    var proto = load('frontend/src/modules/editor/global/views/editorAITranslationView.js', {
      'core/origin': { l10n: { t: function(key) { return key; } },
        Notify: { confirm: function(options) { pending = options.callback; } } },
      'core/views/originView': { extend: function(value) { return value; } }
    });
    var view = Object.create(proto);
    view.setBusy = function(value) { this.busy = value; };
    view.$ = function(selector) {
      return { val: function(value) {
        if (selector !== '.ai-translation-client') return '';
        if (!arguments.length) return selected;
        selected = value; return this;
      } };
    };
    view.glossaryClient = 'ILO';
    view.glossaryDirty = true;
    view.glossaryRequest = { abort: function() { aborted = true; } };
    view.resetGlossary = function() { reset = true; };
    view.renderGlossaries = view.renderGlossaryManagement = function() {};
    view.glossaryStatus = function(message) { status = message; };
    view.loadGlossaries();
    assert.strictEqual(view.busy, true);
    pending(false);
    assert.strictEqual(selected, 'ILO');
    assert.strictEqual(reset, false);
    assert.strictEqual(aborted, false);
    selected = '';
    view.loadGlossaries();
    pending(true);
    assert.strictEqual(reset, true);
    assert.strictEqual(aborted, true);
    assert.strictEqual(status, 'app.aiglossaryselectclient');
  });

  it('loads named glossaries for the selected client and filters them by both languages', function() {
    var elements = {}, requests = [];
    function element(selector) {
      return elements[selector] || (elements[selector] = {
        value: '', options: [],
        prop: function(key, value) { this[key] = value; return this; },
        text: function(value) { this.textValue = value; return this; },
        val: function(value) {
          if (!arguments.length) return this.value;
          this.value = this.options.length && !this.options.some(function(option) { return option.value === value; }) ? null : value;
          return this;
        },
        empty: function() { this.options = []; this.value = ''; return this; },
        append: function(option) { this.options.push(option); return this; }
      });
    }
    function jquery() {
      return { val: function(value) { this.value = value; return this; },
        text: function(value) { this.label = value; return this; },
        appendTo: function(select) { select.options.push(this); return this; } };
    }
    jquery.ajax = function() {
      var request = { done: function(callback) { this.onDone = callback; return this; },
        fail: function(callback) { this.onFail = callback; return this; },
        abort: function() { this.aborted = true; } };
      requests.push(request);
      return request;
    };
    var proto = load('frontend/src/modules/editor/global/views/editorAITranslationView.js', {
      'core/origin': { editor: { data: { config: new Backbone.Model({ _defaultLanguage: 'en' }) } },
        sessionModel: { get: function() { return 'tenant'; } }, l10n: { t: function(key) { return key; } } },
      'core/views/originView': { extend: function(proto) { return proto; } }
    }, { $: jquery });
    var view = Object.create(proto); view.$ = element;
    element('.ai-translation-client').value = 'client';
    element('.ai-translation-language').value = 'fr';
    view.loadGlossaries();
    assert.strictEqual(view.glossariesReady, false);
    requests[0].onDone({ glossaries: [
      { name: 'french', sourceLanguage: 'en', targetLanguage: 'fr' },
      { name: 'spanish', sourceLanguage: 'en', targetLanguage: 'es' },
      { name: 'other', sourceLanguage: 'de', targetLanguage: 'fr' }
    ] });
    assert.strictEqual(view.glossariesReady, true);
    assert.deepStrictEqual(element('.ai-translation-glossary').options.map(function(option) { return option.value; }), ['', 'french']);
    element('.ai-translation-glossary').val('french');
    element('.ai-translation-language').value = 'es';
    view.renderGlossaries();
    assert.deepStrictEqual(element('.ai-translation-glossary').options.map(function(option) { return option.value; }), ['', 'spanish']);
    assert.strictEqual(element('.ai-translation-glossary').value, '');
    view.loadGlossaries();
    requests[1].onFail({ status: 500, responseJSON: { message: 'Unavailable' } }, 'error');
    assert.strictEqual(view.glossariesReady, false);
    assert.strictEqual(element('.ai-translation-status').textValue, 'Unavailable');
    view.loadGlossaries();
    requests[2].onDone({});
    assert.strictEqual(view.glossariesReady, false);
    view.loadGlossaries('Glossary deleted.');
    requests[3].onDone({ glossaries: [] });
    assert.strictEqual(element('.ai-glossary-status').textValue, 'Glossary deleted.');
  });

  it('guides users through loading and starting glossaries and tracks edits to every field', function() {
    var elements = {}, requests = [], delegated = [];
    function element(selector) {
      return elements[selector] || (elements[selector] = {
        value: '',
        val: function(value) { if (!arguments.length) return this.value; this.value = value; return this; },
        prop: function(key, value) { if (arguments.length === 1) return this[key]; this[key] = value; return this; },
        text: function(value) { this.textValue = value; return this; },
        empty: function() { return this; },
        trigger: function(event) { this.triggered = event; return this; }
      });
    }
    var proto = load('frontend/src/modules/editor/global/views/editorAITranslationView.js', {
      'core/origin': { editor: { data: { config: new Backbone.Model({ _defaultLanguage: 'en' }) } },
        sessionModel: { get: function() { return 'tenant'; } },
        l10n: { t: function(key) { return key; } }, trigger: function() {} },
      'core/views/originView': { extend: function(value) { return value; } }
    }, { window: { confirm: function() { return true; } }, $: { ajax: function(options) {
      var item = { options: options, done: function(callback) { this.onDone = callback; return this; },
        fail: function(callback) { this.onFail = callback; return this; } };
      requests.push(item);
      return item;
    } } });
    var view = Object.create(proto);
    view.$ = element;
    view.cid = 'test';
    view.undelegateEvents = function() {};
    view.$el = { on: function(event, selector, handler) {
      delegated.push({ event: event.split('.')[0], selector: selector, handler: handler });
    } };
    view.renderGlossaryTerms = function(terms) { view.renderedTerms = terms; };
    view.glossariesReady = true;
    view.glossaries = [];
    view.loadGlossary();
    assert.strictEqual(element('.ai-glossary-status').textValue, 'app.aiglossaryselectclient');
    view.importGlossary();
    view.addGlossaryTerm();
    view.saveGlossary();
    view.deleteGlossary();
    assert.strictEqual(element('.ai-glossary-status').textValue, 'app.aiglossaryselectclient');
    assert.strictEqual(requests.length, 0);
    view.newGlossary();
    assert.strictEqual(element('.ai-glossary-status').textValue, 'app.aiglossaryselectclient');
    element('.ai-translation-client').value = 'client';
    element('.ai-translation-language').value = 'fr';
    view.newGlossary();
    assert.strictEqual(element('.ai-glossary-source').value, 'en');
    assert.strictEqual(element('.ai-glossary-target').value, 'fr');
    assert.strictEqual(element('.ai-glossary-name').triggered, 'focus');
    assert.strictEqual(element('.ai-glossary-status').textValue, 'app.aiglossarynewinstructions');
    view.glossaries = [{ name: 'french' }];
    view.loadGlossary();
    assert.strictEqual(element('.ai-glossary-status').textValue, 'app.aiglossarychooseload');
    element('.ai-glossary-manage-list').value = 'french';
    view.loadGlossary();
    assert.strictEqual(element('.ai-glossary-status').textValue, 'app.aiglossaryloading');
    assert.strictEqual(requests[0].options.url, 'ai-translation/tenant/clients/client/glossaries/french');
    requests[0].onDone({ glossary: { name: 'french', sourceLanguage: 'en', targetLanguage: 'fr',
      terms: [{ source: 'cat', target: 'chat', keepCapitalization: true }], revision: 'a'.repeat(32) } });
    assert.strictEqual(element('.ai-glossary-status').textValue, 'app.aiglossaryloaded');
    assert.strictEqual(view.renderedTerms[0].source, 'cat');
    Backbone.View.prototype.delegateEvents.call(view);
    ['ai-glossary-name', 'ai-glossary-source', 'ai-glossary-target', 'ai-glossary-term-input'].forEach(function(className) {
      var listener = delegated.find(function(item) { return item.event === 'input' && item.selector === '.' + className; });
      assert(listener, 'No delegated input listener for ' + className);
      view.glossaryDirty = false;
      listener.handler({});
      assert.strictEqual(view.glossaryDirty, true);
    });
  });

  it('imports glossary terms and saves or deletes them with a revision', function() {
    var elements = {}, requests = [], events = [], rendered, pending;
    function element(selector) {
      return elements[selector] || (elements[selector] = {
        value: '',
        val: function(value) { if (!arguments.length) return this.value; this.value = value; return this; },
        prop: function(key, value) { if (arguments.length === 1) return this[key]; this[key] = value; return this; },
        text: function(value) { this.textValue = value; return this; },
        empty: function() { this.emptied = true; return this; }
      });
    }
    function Reader() {}
    Reader.prototype.readAsDataURL = function() {
      this.result = 'data:text/csv;base64,' + Buffer.from('source,target,keep_capitalization\ncat,Chat,false').toString('base64');
      this.onload();
    };
    var proto = load('frontend/src/modules/editor/global/views/editorAITranslationView.js', {
      'core/origin': { sessionModel: { get: function() { return 'tenant'; } },
        l10n: { t: function(key) { return key; } }, trigger: function(event) { events.push(event); },
        Notify: { confirm: function(options) { pending = options.callback; } } },
      'core/views/originView': { extend: function(proto) { return proto; } }
    }, { FileReader: Reader,
      $: { ajax: function(options) {
        var item = { options: options, done: function(callback) { this.onDone = callback; return this; },
          fail: function(callback) { this.onFail = callback; return this; } };
        requests.push(item);
        return item;
      } } });
    var view = Object.create(proto);
    view.$ = element;
    view.jobLoaded = true;
    view.glossaryTerms = function() { return rendered || []; };
    view.renderGlossaryTerms = function(terms) { rendered = terms; };
    view.loadGlossaries = function() {};
    element('.ai-translation-client').value = 'client';
    element('.ai-glossary-name').value = 'french';
    element('.ai-glossary-source').value = 'en';
    element('.ai-glossary-target').value = 'fr';
    element('.ai-glossary-file').files = [{ size: 45 }];
    view.importGlossary();
    assert.strictEqual(requests[0].options.url, 'ai-translation/tenant/clients/client/glossary-import');
    assert(Buffer.from(JSON.parse(requests[0].options.data).csvBase64, 'base64').toString().includes('cat,Chat,false'));
    var terms = [{ source: 'cat', target: 'Chat', keepCapitalization: false }];
    requests[0].onDone({ terms: terms });
    assert.strictEqual(view.glossaryDirty, true);
    view.saveGlossary();
    var saved = JSON.parse(requests[1].options.data);
    assert.strictEqual(saved.revision, null);
    assert.deepStrictEqual(saved.glossary.terms, terms);
    requests[1].onDone({ glossary: { revision: 'a'.repeat(32) } });
    assert.strictEqual(view.glossaryDirty, false);
    assert.strictEqual(view.glossaryRevision, 'a'.repeat(32));
    element('.ai-glossary-manage-list').value = 'french';
    view.deleteGlossary();
    assert.strictEqual(requests.length, 2);
    pending(true);
    assert.strictEqual(requests[2].options.type, 'DELETE');
    assert.strictEqual(JSON.parse(requests[2].options.data).revision, 'a'.repeat(32));
    requests[2].onDone({ success: true });
    assert.strictEqual(view.glossaryName, null);
    assert.strictEqual(element('.ai-glossary-name').value, '');
    assert.strictEqual(element('.ai-glossary-name').readonly, false);
    assert.strictEqual(element('.ai-glossary-source, .ai-glossary-target, .ai-glossary-file').value, '');
    assert.strictEqual(element('.ai-glossary-manage-list').value, '');
    assert.strictEqual(element('.ai-glossary-terms').emptied, true);
    assert(events.includes('modal:disableCancelButton'));
  });

  it('reports save errors and starts a new glossary without a discard prompt after saving', function() {
    var elements = {}, requests = [], confirmations = 0, resets = 0;
    function element(selector) {
      return elements[selector] || (elements[selector] = {
        value: '',
        val: function(value) { if (!arguments.length) return this.value; this.value = value; return this; },
        prop: function(key, value) { this[key] = value; return this; },
        text: function(value) { this.textValue = value; return this; },
        trigger: function() { return this; }
      });
    }
    var proto = load('frontend/src/modules/editor/global/views/editorAITranslationView.js', {
      'core/origin': { editor: { data: { config: new Backbone.Model({ _defaultLanguage: 'en' }) } },
        sessionModel: { get: function() { return 'tenant'; } },
        l10n: { t: function(key) { return key; } }, trigger: function() {},
        Notify: { confirm: function() { confirmations++; } } },
      'core/views/originView': { extend: function(value) { return value; } }
    }, { $: { ajax: function(options) {
      var request = { options: options, done: function(callback) { this.onDone = callback; return this; },
        fail: function(callback) { this.onFail = callback; return this; } };
      requests.push(request);
      return request;
    } } });
    var view = Object.create(proto);
    view.$ = element;
    view.glossaryTerms = function() { return []; };
    view.loadGlossaries = function() {};
    view.resetGlossary = function() { resets++; this.glossaryDirty = false; };
    element('.ai-translation-client').value = 'client';
    element('.ai-glossary-name').value = 'invalid name';
    element('.ai-glossary-source').value = 'en';
    element('.ai-glossary-target').value = 'fr';
    view.glossaryDirty = true;
    view.saveGlossary();
    assert.strictEqual(requests.length, 0);
    assert.strictEqual(element('.ai-glossary-status').textValue, 'app.aiglossaryinvalid');
    assert.strictEqual(view.glossaryDirty, true);
    element('.ai-glossary-name').value = 'french';
    view.saveGlossary();
    assert.strictEqual(element('.ai-glossary-status').textValue, 'app.aiglossarysaving');
    requests[0].onFail({ responseJSON: { message: 'Save failed' } });
    assert.strictEqual(element('.ai-glossary-status').textValue, 'Save failed');
    assert.strictEqual(view.glossaryDirty, true);
    view.saveGlossary();
    requests[1].onDone({ glossary: { revision: 'a'.repeat(32) } });
    assert.strictEqual(element('.ai-glossary-status').textValue, 'app.aiglossarysaved');
    assert.strictEqual(view.glossaryDirty, false);
    view.newGlossary();
    assert.strictEqual(confirmations, 0);
    assert.strictEqual(resets, 1);
    view.markGlossaryDirty();
    assert.strictEqual(element('.ai-glossary-status').textValue, 'app.aiglossaryunsaved');
    view.newGlossary();
    assert.strictEqual(confirmations, 1);
  });

  it('deletes only the selected glossary after confirmation and protects unsaved changes', function() {
    var elements = {}, requests = [], confirmation, pending, message, resets = 0, reloads = 0;
    function element(selector) {
      return elements[selector] || (elements[selector] = {
        value: '', val: function(value) { if (!arguments.length) return this.value; this.value = value; return this; }
      });
    }
    var proto = load('frontend/src/modules/editor/global/views/editorAITranslationView.js', {
      'core/origin': { sessionModel: { get: function() { return 'tenant'; } },
        l10n: { t: function(key, options) { if (options) confirmation = options; return key; } },
        Notify: { confirm: function(options) { pending = options.callback; } } },
      'core/views/originView': { extend: function(value) { return value; } }
    }, { $: { ajax: function(options) {
      var item = { options: options, done: function(callback) { this.onDone = callback; return this; },
        fail: function(callback) { this.onFail = callback; return this; } };
      requests.push(item); return item;
    } } });
    var view = Object.create(proto); view.$ = element;
    view.setBusy = function(value) { this.busy = value; };
    view.glossaryMessage = function(value) { message = value; };
    view.showGlossaryError = function(response) { message = response.responseJSON.message; };
    view.resetGlossary = function() { resets++; };
    view.loadGlossaries = function() { reloads++; };
    element('.ai-translation-client').value = 'client';
    view.deleteGlossary();
    assert.strictEqual(message, 'app.aiglossarychoosedelete');
    element('.ai-glossary-manage-list').value = 'spanish';
    view.glossaryName = 'french'; view.glossaryRevision = 'a'.repeat(32); view.glossaryDirty = true;
    view.deleteGlossary();
    assert.strictEqual(message, 'app.aiglossarydeleteunsaved');
    assert.strictEqual(requests.length, 0);
    view.glossaryDirty = false;
    view.deleteGlossary();
    assert.strictEqual(requests.length, 0);
    assert.strictEqual(confirmation.name, 'spanish');
    assert.strictEqual(confirmation.client, 'client');
    pending(false);
    view.deleteGlossary();
    element('.ai-glossary-manage-list').value = 'other';
    pending(true);
    assert.strictEqual(message, 'app.aiglossaryselectionchanged');
    assert.strictEqual(requests.length, 0);
    element('.ai-glossary-manage-list').value = 'spanish';
    view.deleteGlossary();
    pending(true);
    assert.strictEqual(requests[0].options.url, 'ai-translation/tenant/clients/client/glossaries/spanish');
    assert.strictEqual(requests[0].options.type, 'GET');
    requests[0].onDone({ glossary: { name: 'french', revision: 'b'.repeat(32) } });
    assert.strictEqual(message, 'app.aiglossaryunavailable');
    assert.strictEqual(requests.length, 1);
    view.deleteGlossary();
    pending(true);
    requests[1].onDone({ glossary: { name: 'spanish', revision: 'b'.repeat(32) } });
    assert.strictEqual(requests[2].options.type, 'DELETE');
    assert.strictEqual(requests[2].options.url, 'ai-translation/tenant/clients/client/glossaries/spanish');
    assert.strictEqual(JSON.parse(requests[2].options.data).revision, 'b'.repeat(32));
    requests[2].onFail({ responseJSON: { message: 'Glossary changed' } });
    assert.strictEqual(message, 'Glossary changed');
    assert.strictEqual(reloads, 0);
    view.deleteGlossary();
    pending(true);
    requests[3].onDone({ glossary: { name: 'spanish', revision: 'c'.repeat(32) } });
    requests[4].onDone({ success: true });
    assert.strictEqual(message, 'app.aiglossarydeleted');
    assert.strictEqual(resets, 1);
    assert.strictEqual(reloads, 1);
    view.deleteGlossary();
    pending(true);
    requests[5].onDone({ glossary: { name: 'spanish', revision: 'd'.repeat(32) } });
    requests[6].onDone({});
    assert.strictEqual(message, 'app.aiglossarydeleteuncertain');
    assert.strictEqual(resets, 1);
    assert.strictEqual(reloads, 2);
  });

  it('discards changes only after confirmation and reloads the saved glossary', function() {
    var elements = {}, requests = [], pending, rendered;
    function element(selector) {
      return elements[selector] || (elements[selector] = {
        value: '', val: function(value) { if (!arguments.length) return this.value; this.value = value; return this; },
        prop: function(key, value) { if (arguments.length === 1) return this[key]; this[key] = value; return this; },
        text: function(value) { this.textValue = value; return this; },
        empty: function() { this.emptied = true; return this; }
      });
    }
    var proto = load('frontend/src/modules/editor/global/views/editorAITranslationView.js', {
      'core/origin': { sessionModel: { get: function() { return 'tenant'; } },
        l10n: { t: function(key) { return key; } }, trigger: function() {},
        Notify: { confirm: function(options) { pending = options.callback; } } },
      'core/views/originView': { extend: function(value) { return value; } }
    }, { $: { ajax: function(options) {
      var item = { options: options, done: function(callback) { this.onDone = callback; return this; },
        fail: function(callback) { this.onFail = callback; return this; } };
      requests.push(item); return item;
    } } });
    var view = Object.create(proto); view.$ = element;
    view.renderGlossaryTerms = function(terms) { rendered = terms; };
    element('.ai-translation-client').value = 'client';
    view.discardGlossary();
    assert.strictEqual(element('.ai-glossary-status').textValue, 'app.aiglossarynothingtodiscard');
    view.glossaryName = 'french'; view.glossaryRevision = 'a'.repeat(32); view.glossaryDirty = true;
    view.discardGlossary();
    assert.strictEqual(requests.length, 0);
    pending(false);
    assert.strictEqual(view.glossaryDirty, true);
    view.discardGlossary();
    pending(true);
    assert.strictEqual(requests[0].options.url, 'ai-translation/tenant/clients/client/glossaries/french');
    requests[0].onFail({ responseJSON: { message: 'Unavailable' } });
    assert.strictEqual(view.glossaryDirty, true);
    view.discardGlossary();
    pending(true);
    var terms = [{ source: 'cat', target: 'chat', keepCapitalization: true }];
    requests[1].onDone({ glossary: { name: 'french', revision: 'b'.repeat(32),
      sourceLanguage: 'en', targetLanguage: 'fr', terms: terms } });
    assert.strictEqual(view.glossaryDirty, false);
    assert.strictEqual(rendered, terms);
    assert.strictEqual(element('.ai-glossary-status').textValue, 'app.aiglossarydiscarded');
    view.glossaryName = null; view.glossaryDirty = true;
    view.discardGlossary();
    pending(true);
    assert.strictEqual(view.glossaryDirty, false);
    assert.strictEqual(element('.ai-glossary-terms').emptied, true);
    assert.strictEqual(element('.ai-glossary-status').textValue, 'app.aiglossarydiscarded');
  });

  it('continues new, load and import actions after asynchronous confirmation', function() {
    var elements = {}, requests = [], pending, rendered = [{ source: 'old', target: 'ancien' }];
    function element(selector) {
      return elements[selector] || (elements[selector] = {
        value: '', val: function(value) { if (!arguments.length) return this.value; this.value = value; return this; },
        prop: function(key, value) { if (arguments.length === 1) return this[key]; this[key] = value; return this; },
        text: function(value) { this.textValue = value; return this; },
        empty: function() { return this; }, trigger: function() { return this; }
      });
    }
    function Reader() {}
    Reader.prototype.readAsDataURL = function() {
      this.result = 'data:text/csv;base64,YQ==';
      this.onload();
    };
    var proto = load('frontend/src/modules/editor/global/views/editorAITranslationView.js', {
      'core/origin': { sessionModel: { get: function() { return 'tenant'; } },
        editor: { data: { config: new Backbone.Model({ _defaultLanguage: 'en' }) } },
        l10n: { t: function(key) { return key; } }, trigger: function() {},
        Notify: { confirm: function(options) { pending = options.callback; } } },
      'core/views/originView': { extend: function(value) { return value; } }
    }, { FileReader: Reader, $: { ajax: function(options) {
      var item = { options: options, done: function(callback) { this.onDone = callback; return this; },
        fail: function(callback) { this.onFail = callback; return this; } };
      requests.push(item); return item;
    } } });
    var view = Object.create(proto); view.$ = element;
    view.renderGlossaryTerms = function(terms) { rendered = terms; };
    view.glossaryTerms = function() { return rendered; };
    element('.ai-translation-client').value = 'client';
    element('.ai-translation-language').value = 'fr';
    view.glossaryDirty = true;
    view.newGlossary();
    pending(false);
    assert.strictEqual(view.glossaryDirty, true);
    view.newGlossary();
    pending(true);
    assert.strictEqual(view.glossaryDirty, false);
    assert.strictEqual(element('.ai-glossary-target').value, 'fr');
    view.glossaryDirty = true;
    element('.ai-glossary-manage-list').value = 'french';
    view.loadGlossary();
    assert.strictEqual(requests.length, 0);
    pending(true);
    assert.strictEqual(requests[0].options.url, 'ai-translation/tenant/clients/client/glossaries/french');
    requests[0].onDone({ glossary: { name: 'french', revision: 'a'.repeat(32),
      sourceLanguage: 'en', targetLanguage: 'fr', terms: rendered } });
    element('.ai-glossary-file').files = [{ size: 10 }];
    view.importGlossary();
    assert.strictEqual(requests.length, 1);
    pending(true);
    assert.strictEqual(requests[1].options.url, 'ai-translation/tenant/clients/client/glossary-import');
  });

  it('closes the AI translation overlay through the modal contract', function() {
    var events = [], removed = false, modalRemoved = false, noScrollRemoved = false, callbackData;
    var origin = { trigger: function(event) { events.push(event); } };
    var ai = load('frontend/src/modules/editor/global/views/editorAITranslationView.js', {
      'core/origin': origin,
      'core/views/originView': { extend: function(value) { return value; } }
    });
    var modal = load('frontend/src/modules/modal/views/modalView.js', { 'core/origin': origin }, {
      Backbone: { View: { extend: function(value) { return value; } } },
      $: function() { return { removeClass: function() { noScrollRemoved = true; } }; }
    });
    var wrapper = Object.create(modal);
    wrapper.modalView = Object.create(ai);
    wrapper.modalView.remove = function() { removed = true; };
    wrapper.options = { onCancel: function(data) { callbackData = data; } };
    wrapper.remove = function() { modalRemoved = true; };
    wrapper.onCloseButtonClicked();
    assert.strictEqual(Object.keys(callbackData).length, 0);
    assert(removed && modalRemoved && noScrollRemoved && events.includes('modal:closed'));
  });

  it('shows persistent job progress and requires confirmation to release a stale job', function() {
    var elements = {}, requests = [], timers = [];
    function element(selector) {
      return elements[selector] || (elements[selector] = {
        prop: function(key, value) { if (arguments.length === 1) return this[key]; this[key] = value; return this; },
        text: function(value) { this.value = value; return this; }
      });
    }
    var proto = load('frontend/src/modules/editor/global/views/editorAITranslationView.js', {
      'core/origin': { sessionModel: { get: function() { return 'tenant'; } },
        l10n: { t: function(key) { return key; } }, trigger: function() {} },
      'core/views/originView': { extend: function(proto) { return proto; } }
    }, { setTimeout: function(callback) { timers.push(callback); return timers.length; },
      clearTimeout: function() {}, $: { ajax: function(options) {
        var item = { options: options, done: function(callback) { this.onDone = callback; return this; },
          fail: function(callback) { this.onFail = callback; return this; }, abort: function() {} };
        requests.push(item); return item;
      } } });
    var view = Object.create(proto);
    view.model = new Backbone.Model({ _id: 'course' }); view.$ = element;
    view.loadJob();
    view.loadJob();
    requests[0].onDone({ job: null });
    assert.strictEqual(view.jobLoaded, undefined);
    requests[1].onDone({ job: { jobId: 'job', status: 'running', phase: 'translating',
      completedBatches: 1, totalBatches: 3, stale: true, owner: true,
      copyId: 'copy', canRecover: true } });
    assert.strictEqual(element('.ai-translation-start').disabled, true);
    assert(element('.ai-job-status').value.includes('1/3'));
    assert(element('.ai-job-status').value.includes('copy'));
    assert.strictEqual(element('.ai-job-recovery').hidden, false);
    view.recoverJob();
    assert.strictEqual(requests.length, 2);
    element('.ai-job-confirm').checked = true;
    view.recoverJob();
    assert.strictEqual(JSON.parse(requests[2].options.data).confirmed, true);
    requests[2].onDone();
    requests[3].onDone({ job: { jobId: 'job', status: 'interrupted', owner: true, copyId: 'copy' } });
    assert.strictEqual(element('.ai-translation-start').disabled, false);
    assert(element('.ai-job-status').value.includes('copy'));
    assert.strictEqual(element('.ai-job-recovery').hidden, true);
  });

  it('requires Azure consent, reports disconnects and opens the completed copy on request', function() {
    var elements = {}, requests = [], events = [], navigated;
    function element(selector) {
      return elements[selector] || (elements[selector] = {
        prop: function(key, value) { if (arguments.length === 1) return this[key]; this[key] = value; return this; },
        text: function(value) { this.value = value; return this; },
        val: function(value) { if (arguments.length) { this.value = value; return this; } return this.value; }
      });
    }
    var proto = load('frontend/src/modules/editor/global/views/editorAITranslationView.js', {
      'core/origin': { editor: { data: { config: new Backbone.Model({ _defaultLanguage: 'en' }) } },
        sessionModel: { get: function() { return 'tenant'; } },
        l10n: { t: function(key) { return key; } }, trigger: function(event) { events.push(event); },
        router: { navigateTo: function(path) { navigated = path; } } },
      'core/views/originView': { extend: function(proto) { return proto; } }
    }, { clearTimeout: function() {}, $: { ajax: function(options) {
      var item = { options: options, done: function(callback) { this.onDone = callback; return this; },
        fail: function(callback) { this.onFail = callback; return this; } };
      requests.push(item); return item;
    } } });
    var view = Object.create(proto);
    view.model = new Backbone.Model({ _id: 'course' }); view.$ = element;
    view.loadClients = function() {};
    view.loadJob = function() {};
    view.setViewToReady = function() {};
    view.postRender();
    view.jobLoaded = true;
    assert.strictEqual(element('.ai-translation-source-language').value, 'en');
    element('.ai-translation-language').value = 'fr';
    element('.ai-translation-direction').value = 'ltr';
    element('.ai-translation-consent').checked = true;
    view.translate();
    assert.strictEqual(requests.length, 0);
    assert.strictEqual(element('.ai-translation-status').value, 'app.aitranslationinvalid');
    element('.ai-translation-client').value = 'client';
    element('.ai-translation-consent').checked = false;
    view.translate();
    assert.strictEqual(requests.length, 0);
    element('.ai-translation-consent').checked = true;
    view.translate();
    assert.strictEqual(requests.length, 0);
    assert.strictEqual(element('.ai-translation-status').value, 'app.aiglossaryunavailable');
    view.glossariesReady = true;
    element('.ai-translation-glossary').value = 'french';
    view.translate();
    assert.strictEqual(requests[0].options.url, 'ai-translation/tenant/course/course');
    assert.strictEqual(JSON.parse(requests[0].options.data).consent, true);
    assert.strictEqual(JSON.parse(requests[0].options.data).glossary, 'french');
    assert.strictEqual(view.busy, true);
    requests[0].onFail({ status: 0 });
    assert.strictEqual(element('.ai-translation-status').value, 'app.aitranslationdisconnected');
    assert.strictEqual(view.busy, false);
    view.jobLoaded = true;
    view.translate();
    requests[1].onDone({ jobId: 'job' });
    view.job = { status: 'completed', owner: true, copyId: 'copy' };
    view.renderJob();
    assert.strictEqual(element('.ai-job-status').value, 'app.aitranslationcomplete');
    assert.strictEqual(navigated, undefined);
    view.openCopy();
    assert.strictEqual(navigated, 'editor/copy/menu');
    assert(events.includes('modal:disableCancelButton'));
    assert(events.includes('modal:enableCancelButton'));
    element('.ai-client-name').value = 'client';
    element('.ai-client-endpoint').value = 'https://test.cognitiveservices.azure.com';
    element('.ai-client-region').value = 'westus';
    element('.ai-client-key').value = 'synthetic-key';
    element('.ai-client-replace').checked = false;
    view.saveClient();
    assert.strictEqual(JSON.parse(requests[2].options.data).credentials.key, 'synthetic-key');
    requests[2].onFail({ status: 422, responseJSON: { message: 'Invalid endpoint' } });
    assert.strictEqual(element('.ai-client-key').value, '');
    assert.strictEqual(element('.ai-translation-status').value, 'Invalid endpoint');
  });
});
