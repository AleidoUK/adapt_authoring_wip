var assert = require('assert');
var fs = require('fs');
var path = require('path');
var inventory = require('../lib/fullCourseTranslationInventory');
var exporter = require('../lib/fullCourseTranslationExport');
var importer = require('../lib/fullCourseTranslationImport');
var word = require('../lib/fullCourseTranslationWord');

var text = { type: 'string', translatable: true };
var rich = '<p>Hello <a href="#/id/page">{{name}}</a></p>';
function clone(value) { return JSON.parse(JSON.stringify(value)); }
function schema(type) {
  return JSON.parse(fs.readFileSync(path.join(__dirname, '../plugins/content', type, 'model.schema')));
}
function fixture() {
  var h = {};
  h.schemas = {};
  ['course', 'contentobject', 'article', 'block', 'component', 'config'].forEach(function(type) {
    h.schemas[type] = schema(type);
  });
  var help = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures/lightcourse/adapt-aleido-help/properties.schema')));
  h.course = { _id: 'course', title: 'Course', body: rich,
    _globals: { _accessibility: { skipNavigationText: 'Skip' }, _extensions: { _help: { navLabel: 'Help label' } } },
    _extensions: { _help: { _isEnabled: true, _popup: { title: 'Help popup' }, _items: [
      { title: 'Help item', body: 'Help body', _graphic: { src: 'file.png', alt: 'Help image' } },
      { _isEnabled: false, title: 'Disabled item' }
    ] }, _old: { body: 'Disabled plugin' } } };
  h.records = {
    config: [{ _id: 'config', _defaultLanguage: 'en', _enabledExtensions: { help: { name: 'adapt-help', targetAttribute: '_help' } },
      _menu: 'adapt-menu', _theme: 'adapt-theme' }],
    contentobject: [
      { _id: 'page', _parentId: 'course', _type: 'page', _sortOrder: 2, title: 'Page' },
      { _id: 'menu', _parentId: 'course', _type: 'menu', _sortOrder: 1, title: 'Menu' },
      { _id: 'nested', _parentId: 'menu', _type: 'page', title: 'Nested' },
      { _id: 'off', _parentId: 'course', _type: 'page', _isAvailable: false, title: 'Unavailable' }
    ],
    article: [{ _id: 'article', _parentId: 'page', title: 'Article' },
      { _id: 'off-article', _parentId: 'off', title: 'Unavailable child' }],
    block: [{ _id: 'block', _parentId: 'article', title: 'Block' }],
    component: [{ _id: 'component', _parentId: 'block', _component: 'text', title: 'Component', body: '',
      properties: { _items: [{ title: 'First item', _graphic: { alt: 'Image description', src: 'picture.png' } },
        { title: 'Second item' }, { title: '  ' }, { title: '<p>&nbsp;</p>' },
        { title: '<img src="picture.png" alt="Inline description">' }] },
      _extensions: { _help: { label: 'Component extension' } },
      menuSettings: { _menuPlugin: { label: 'Menu setting' } },
      themeSettings: { _themePlugin: { label: 'Theme setting' } } }]
  };
  h.plugins = {
    componenttype: [{ name: 'adapt-text', component: 'text', globals: { label: text }, properties: {
      _items: { type: 'array', items: { type: 'object', properties: {
        title: text, _graphic: { type: 'object', properties: {
          src: { type: 'string', inputType: 'Asset:image' }, alt: text
        } }
      } } }
    } }],
    extensiontype: [{ name: 'adapt-help', extension: 'help', properties: help.properties, globals: help.globals }],
    menutype: [{ name: 'adapt-menu', menu: 'menuPlugin', properties: { pluginLocations: { properties: {
      component: { properties: { _menuPlugin: { type: 'object', properties: { label: text } } } }
    } } } }],
    themetype: [{ name: 'adapt-theme', theme: 'themePlugin', properties: { pluginLocations: { properties: {
      text: { properties: { _themePlugin: { type: 'object', properties: { label: text } } } }
    } } } }]
  };
  h.plugins.extensiontype[0].properties.pluginLocations.properties.text = { properties: {
    _help: { type: 'object', properties: { label: { type: 'string', _adapt: { translatable: true } } } }
  } };
  h.db = { retrieve: function(type, query, options, callback) {
    assert.strictEqual(String(query._courseId), 'course');
    if (h.failure === type) return callback(new Error('Database failed'));
    callback(null, clone(h.records[type]));
  } };
  h.schemaDb = { retrieve: function(type, query, options, callback) { callback(null, clone(h.plugins[type])); } };
  h.build = function() { return inventory.build(h.course, h.db, h.schemaDb, h.schemas); };
  return h;
}

describe('full course translation inventory', function() {
  it('walks stored content in display order including plugin, globals and accessible text without mutation', async function() {
    var h = fixture();
    var before = JSON.stringify([h.course, h.records, h.plugins, h.schemas]);
    var result = await h.build();
    assert.strictEqual(result.sourceLanguage, 'en');
    var values = result.fields.map(function(field) { return field.value; });
    ['Course', rich, 'Skip', 'Help label', 'Help popup', 'Help item', 'Help body', 'Help image',
      'Menu', 'Nested', 'Page', 'Article', 'Block', 'Component', 'First item', 'Second item',
      'Image description', '<img src="picture.png" alt="Inline description">',
      'Component extension', 'Menu setting', 'Theme setting'].forEach(function(value) {
      assert(values.includes(value), value);
    });
    ['Disabled item', 'Disabled plugin', 'Unavailable', 'Unavailable child', '', '  ', '<p>&nbsp;</p>', 'file.png', 'picture.png']
      .forEach(function(value) { assert(!values.includes(value), value); });
    assert(values.indexOf('Menu') < values.indexOf('Nested'));
    assert(values.indexOf('Nested') < values.indexOf('Page'));
    assert(values.indexOf('Page') < values.indexOf('Article'));
    assert(values.indexOf('Article') < values.indexOf('Block'));
    assert(values.indexOf('Block') < values.indexOf('Component'));
    assert(values.indexOf('First item') < values.indexOf('Second item'));
    var item = result.fields.find(function(field) { return field.value === 'Image description'; });
    assert.deepStrictEqual(item.path, ['properties', '_items', 0, '_graphic', 'alt']);
    assert.deepStrictEqual(item.location.map(function(part) { return part.id; }), ['page', 'article', 'block', 'component']);
    assert.strictEqual(item.recordType, 'component');
    assert.strictEqual(JSON.stringify([h.course, h.records, h.plugins, h.schemas]), before);
    assert.strictEqual(new Set(result.fields.map(function(field) { return field.id; })).size, result.fields.length);
    assert.deepStrictEqual(result.warnings, []);
  });

  it('is deterministic across retrieval ordering and changes its snapshot for edits and structural changes', async function() {
    var h = fixture(), first = await h.build();
    h.records.contentobject.reverse();
    h.plugins.componenttype.reverse();
    assert.deepStrictEqual(await h.build(), first);
    h.records.component[0].properties._items[0].title = 'Changed';
    var changed = await h.build();
    assert.notStrictEqual(changed.snapshot, first.snapshot);
    assert.strictEqual(changed.fields.find(function(field) { return field.value === 'Changed'; }).id,
      first.fields.find(function(field) { return field.value === 'First item'; }).id);
    h.records.contentobject.find(function(node) { return node._id === 'page'; })._sortOrder = 0;
    assert.notStrictEqual((await h.build()).snapshot, changed.snapshot);
    h.course.updatedAt = new Date('2024-01-01T00:00:00Z');
    changed = await h.build();
    h.course.updatedAt = new Date('2024-01-02T00:00:00Z');
    assert.notStrictEqual((await h.build()).snapshot, changed.snapshot);
  });

  it('rejects missing plugin schemas, unsupported schemas and detached or duplicate records', async function() {
    var h = fixture();
    h.plugins.extensiontype = [];
    await assert.rejects(h.build(), /enabled extension schema/);
    h = fixture();
    delete h.plugins.componenttype[0].properties._items;
    await assert.rejects(h.build(), /missing the stored property/);
    h = fixture();
    delete h.plugins.menutype[0].properties.pluginLocations.properties.component;
    await assert.rejects(h.build(), /menu translation schema is missing/);
    h = fixture();
    h.plugins.componenttype[0].properties._items.items.oneOf = [{ type: 'object' }];
    await assert.rejects(h.build(), /Unsupported translation schema/);
    h = fixture();
    h.records.article[0]._parentId = 'missing';
    await assert.rejects(h.build(), /detached/);
    h = fixture();
    h.records.block[0]._id = 'page';
    await assert.rejects(h.build(), /duplicate/);
    h = fixture();
    h.failure = 'block';
    await assert.rejects(h.build(), /Database failed/);
  });

  it('accepts empty plugin location placeholders without overlooking stored plugin data', async function() {
    var h = fixture();
    h.plugins.extensiontype[0].properties.pluginLocations.properties.config = { type: 'object' };
    var result = await h.build();
    assert(result.fields.some(function(field) { return field.value === 'Help popup'; }));
    h.records.config[0]._extensions = { _help: { label: 'Stored data' } };
    await assert.rejects(h.build(), /extension translation schema is missing/);
  });

  it('accepts an empty-string object default but rejects other invalid stored values', async function() {
    var h = fixture();
    h.schemas.course.properties._buttons = { type: 'object', default: '', properties: { label: text } };
    h.course._buttons = '';
    assert((await h.build()).fields.some(function(field) { return field.value === 'Course'; }));
    h.course._buttons = 'unexpected';
    await assert.rejects(h.build(), /Invalid translation data/);
  });

  it('omits nested groups disabled by saved values or schema defaults', async function() {
    var h = fixture();
    delete h.course._extensions._help._isEnabled;
    var result = await h.build();
    assert(!result.fields.some(function(field) { return field.value === 'Help popup'; }));
    h.course._extensions._help._isEnabled = true;
    h.course._extensions._help._popup._isEnabled = false;
    result = await h.build();
    assert(!result.fields.some(function(field) { return field.value === 'Help popup'; }));
    assert(result.fields.some(function(field) { return field.value === 'Help item'; }));
  });

  it('omits inactive extension globals from every export while accepting earlier exports', async function() {
    var h = fixture();
    h.course._extensions._help._isEnabled = false;
    h.records.component[0]._extensions._help._isEnabled = false;
    h.course._globals._extensions._help.unusedUnknown = 'Unused plugin metadata';
    var data = await h.build();
    assert.deepStrictEqual(data.warnings, []);
    var inactive = data.fields.find(function(field) { return field.value === 'Help label'; });
    assert(data.inactiveExtensionFields.includes(inactive.id));
    for (var format of ['json', 'csv', 'xliff']) {
      var file = importer.parse(format, exporter.generate(data, format));
      assert(!file.fields.some(function(field) { return field.id === inactive.id; }), format);
      file.fields.forEach(function(field) { field.target = field.source; });
      assert.doesNotThrow(function() { importer.validate(file, data); });
    }
    var wordFile = await word.parse(await word.generate(data));
    assert(!wordFile.fields.some(function(field) { return field.id === inactive.id; }));
    assert.doesNotThrow(function() { importer.validate(wordFile, data); });
    var oldFile = JSON.parse(exporter.generate(Object.assign({}, data, { inactiveExtensionFields: [] }), 'json'));
    oldFile.fields.forEach(function(field) { field.target = field.source; });
    assert(oldFile.fields.some(function(field) { return field.id === inactive.id; }));
    assert.doesNotThrow(function() { importer.validate(oldFile, data); });
  });

  it('retains extension globals when any instance is active, uncertain or referenced in content', async function() {
    var h = fixture();
    h.course._extensions._help._isEnabled = false;
    var getInactive = async function() {
      var result = await h.build();
      var field = result.fields.find(function(item) { return item.value === 'Help label'; });
      return result.inactiveExtensionFields.includes(field.id);
    };
    assert.strictEqual(await getInactive(), false);
    h.records.component[0]._extensions._help._isEnabled = true;
    assert.strictEqual(await getInactive(), false);
    h.records.component[0]._extensions._help._isEnabled = false;
    assert.strictEqual(await getInactive(), true);
    h.course.body = '{{_globals._extensions._help.navLabel}}';
    assert.strictEqual(await getInactive(), false);
    delete h.course._extensions._help;
    delete h.records.component[0]._extensions._help;
    h.course.body = rich;
    assert.strictEqual(await getInactive(), false);
  });

  it('reports stored plugin fields that their schemas do not describe', async function() {
    var h = fixture();
    h.records.component[0].properties._items[0].extraText = 'Unmapped';
    var result = await h.build();
    assert.deepStrictEqual(result.warnings, [{ code: 'unmapped-plugin-data', recordType: 'component',
      recordId: 'component', path: ['properties', '_items', 0, 'extraText'] }]);
    assert(!result.fields.some(function(field) { return field.value === 'Unmapped'; }));
  });

  it('rejects a missing or invalid saved source language', async function() {
    var h = fixture();
    delete h.records.config[0]._defaultLanguage;
    await assert.rejects(h.build(), /source language/);
    h.records.config[0]._defaultLanguage = 'not a language';
    await assert.rejects(h.build(), /source language/);
  });
});
