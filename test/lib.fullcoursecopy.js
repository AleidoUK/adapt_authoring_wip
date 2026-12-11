var assert = require('assert');
var fs = require('fs');
var path = require('path');
var vm = require('vm');
var createRequire = require('module').createRequire;
var pageReferences = require('../plugins/content/course/pageReferences');

function copy(value) { return JSON.parse(JSON.stringify(value)); }
function model(data) {
  return Object.assign({}, data, {
    toObject: function() { return copy(data); },
    get: function(key) { return data[key]; }
  });
}

function harness() {
  var source = {
    course: [{ _id: 'course', _tenantId: 'tenant', title: 'Original', _start: { _startIds: [{ _id: 'page-a' }] },
      _extensions: { _help: { _navItem: { _customLink: 'page-b' } } } }],
    contentobject: [
      { _id: 'page-b', _parentId: 'menu', _type: 'page', _courseId: 'course' },
      { _id: 'page-a', _parentId: 'course', _type: 'page', _courseId: 'course',
        _extensions: { _footer: { _next: { _customLink: 'page-b' }, _parent: { _customLink: 'menu' } } },
        menuSettings: { other: { target: 'page-b' } } },
      { _id: 'menu', _parentId: 'course', _type: 'menu', _courseId: 'course' }
    ],
    article: [{ _id: 'article', _parentId: 'page-a', _courseId: 'course',
      _extensions: { _custom: { target: 'page-b' } } }],
    block: [{ _id: 'block', _parentId: 'article', _courseId: 'course' }],
    component: [{ _id: 'splash', _parentId: 'block', _courseId: 'course',
      properties: { _naviageTo: 'menu', _items: [{ _href: 'page-b', _unlockBy: 'page-a' }],
        title: 'page-a', _externalLink: 'not-a-course-page' },
      _extensions: { _custom: { refs: ['page-a', 'page-b'] } } }],
    config: [{ _id: 'config', _courseId: 'course', _extensions: { _custom: { page: 'page-a' } } }],
    courseasset: [{ _id: 'association', _courseId: 'course', _contentTypeId: 'splash', _contentTypeParentId: 'block' }]
  };
  var h = { source: source, created: {}, events: [], updates: [], hooks: [], inventoryCalls: 0, baselines: [] };
  var sequence = 0;
  var db = {
    conn: { db: { collection: function() { return {}; } } },
    retrieve: function(type, query, options, callback) {
      if (typeof options === 'function') callback = options;
      if (query._id && query._id !== 'course') {
        return callback(null, copy((h.created[type] || []).filter(function(item) { return item._id === query._id; })));
      }
      if (type === 'course') {
        assert.strictEqual(query._id, 'course');
        assert.strictEqual(query._tenantId, 'tenant');
        return callback(null, copy(source.course));
      }
      assert.strictEqual(query._courseId, 'course');
      callback(null, source[type].map(model));
    },
    create: function(type, data, callback) {
      if (h.failCreate === type) return callback(new Error('Create failed'));
      var record = Object.assign(copy(data), { _id: 'new-' + type + '-' + ++sequence });
      (h.created[type] || (h.created[type] = [])).push(record);
      callback(null, record);
    },
    update: function(type, query, data, callback) {
      h.updates.push({ type: type, id: query._id });
      if (h.failUpdate === type) return callback(new Error('Update failed'));
      if (h.missingUpdate === type) return callback(null, null);
      var record = h.created[type].find(function(item) { return item._id === query._id; });
      assert(record);
      Object.assign(record, copy(data));
      callback(null, record);
    }
  };
  function ContentPlugin() {}
  ContentPlugin.prototype.create = function(data, callback) {
    var course = Object.assign(copy(data), { _id: 'created-course' });
    h.created.course = [course];
    callback(null, course);
  };
  ContentPlugin.prototype.retrieve = function(query, options, callback) {
    assert.strictEqual(query._id, 'course');
    if (h.denyRead) return callback(new Error('Read denied'));
    callback(null, source.course.map(model));
  };
  ContentPlugin.prototype.destroy = function(search, force, callback) {
    h.deleted = true;
    callback(null, { deletedCount: 1 });
  };
  var routes = {};
  var app = {
    usermanager: { getCurrentUser: function() { return { _id: 'user', tenant: { _id: 'tenant' } }; } },
    contentmanager: { _contentSchemas: {}, addContentHook: function(action, type, options, callback) {
      h.hooks.push({ action: action, type: type, callback: callback });
    } },
    once: function(event, callback) { callback(); },
    emit: function(event) { h.events.push(event); }
  };
  var filename = path.join(__dirname, '../plugins/content/course/index.js');
  var nativeRequire = createRequire(filename);
  var mocks = {
    '../../../lib/contentmanager': { ContentPlugin: ContentPlugin, errors: { ContentPermissionError: Error } },
    '../../../lib/database': { getDatabase: function(callback) { callback(null, db); } },
    '../../../lib/usermanager': app.usermanager,
    '../../../lib/permissions': {
      createPolicy: function(id, callback) {
        callback(h.failPolicy ? new Error('Policy failed') : null, {});
      },
      addStatement: function(policy, actions, resource, effect, callback) {
        callback(h.failStatement ? new Error('Statement failed') : null);
      },
      buildResourceString: function() { return 'course-resource'; },
      hasPermission: function(user, action, resource, callback) { callback(null, h.canCreate !== false); }
    },
    '../../../lib/configuration': { getConfig: function() { return 'master'; } },
    '../../../lib/fullCourseTranslationInventory': { build: async function() {
      h.inventoryCalls++;
      return Object.assign({ snapshot: h.inventoryCalls > 1 && h.stale ? 'changed' : 'a'.repeat(64),
        warnings: h.warnings ? [{ code: 'unmapped' }] : [] }, h.inventory || {});
    } },
    '../../../lib/fullCourseTranslationBaseline': {
      prepare: function(inventory) { return inventory; },
      save: async function(collection, id, inventory) {
        h.baselines.push({ id: id, inventory: inventory });
        if (h.failBaseline) throw new Error('Baseline failed');
      },
      remove: async function(collection, id) {
        h.removedBaseline = id;
        if (h.failRemoveBaseline) throw new Error('Removal failed');
      }
    },
    '../../../lib/rest': { get: function(route, callback) { routes[route] = callback; } },
    '../../../lib/logger': { log: function() {} },
    '../../../': function() { return app; }
  };
  var module = { exports: {} };
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
    module: module, exports: module.exports, app: app,
    require: function(name) { return Object.prototype.hasOwnProperty.call(mocks, name) ? mocks[name] : nativeRequire(name); }
  }, { filename: filename });
  var realCreate = module.exports.prototype.create;
  module.exports.prototype.create = function(data, callback) {
    var course = Object.assign(copy(data), { _id: 'new-course' });
    h.created.course = [course];
    callback(null, course);
  };
  h.run = function() {
    return new Promise(function(resolve) {
      var res = { json: function(result) { resolve({ result: result, status: this.statusCode }); } };
      routes['/duplicatecourse/:id']({ params: { id: 'course' } }, res);
    });
  };
  h.translate = function() {
    return new Promise(function(resolve, reject) {
      new module.exports().createTranslationCopy({ sourceCourseId: 'course', sourceSnapshot: 'a'.repeat(64),
        targetLanguage: 'fr', direction: 'ltr' }, function(error, result) {
        if (error) reject(error); else resolve(result);
      });
    });
  };
  h.importTranslation = function(text) {
    return new Promise(function(resolve, reject) {
      new module.exports().importTranslationCopy({ sourceCourseId: 'course', format: 'json', text: text,
        targetLanguage: 'fr', direction: 'ltr' }, function(error, result) {
        if (error) reject(error); else resolve(result);
      });
    });
  };
  h.azureTranslation = function(direction) {
    return new Promise(function(resolve, reject) {
      new module.exports().translateWithAzure({ sourceCourseId: 'course', targetLanguage: 'fr',
        direction: direction || 'ltr', credentials: {} }, function(error, result) {
        if (error) reject(error); else resolve(result);
      });
    });
  };
  h.createWithPermissions = function() {
    return new Promise(function(resolve) {
      realCreate.call(new module.exports(), { title: 'Test' }, function(error, course) {
        resolve({ error: error, course: course });
      });
    });
  };
  h.deleteCourse = function() {
    return new Promise(function(resolve) {
      var course = new module.exports();
      course.hasPermission = function(action, user, tenant, search, callback) { callback(null, true); };
      course.destroyChildren = function(id, key, callback) { callback(null); };
      course.destroy({ _id: 'course' }, function(error, result) { resolve({ error: error, result: result }); });
    });
  };
  return h;
}

describe('full-course copy page references', function() {
  it('remaps forward, nested and menu references without changing the source or asset associations', async function() {
    var h = harness(), original = copy(h.source);
    var response = await h.run();
    assert.strictEqual(response.result.success, true);
    assert.deepStrictEqual(h.source, original);
    assert(h.events.includes('courseDuplicated'));
    var pages = h.created.contentobject;
    var pageA = pages.find(function(page) { return page._type === 'page' && page._extensions; });
    var menu = pages.find(function(page) { return page._type === 'menu'; });
    var pageB = pages.find(function(page) { return page._parentId === menu._id; });
    assert.strictEqual(h.created.course[0]._start._startIds[0]._id, pageA._id);
    assert.strictEqual(h.created.course[0]._extensions._help._navItem._customLink, pageB._id);
    assert.strictEqual(pageA._extensions._footer._next._customLink, pageB._id);
    assert.strictEqual(pageA._extensions._footer._parent._customLink, menu._id);
    assert.strictEqual(pageA.menuSettings.other.target, pageB._id);
    assert.strictEqual(h.created.article[0]._extensions._custom.target, pageB._id);
    assert.strictEqual(h.created.config[0]._extensions._custom.page, pageA._id);
    var component = h.created.component[0];
    assert.strictEqual(component.properties._naviageTo, menu._id);
    assert.strictEqual(component.properties._items[0]._href, pageB._id);
    assert.strictEqual(component.properties._items[0]._unlockBy, pageA._id);
    assert.strictEqual(component.properties.title, 'page-a');
    assert.strictEqual(component.properties._externalLink, 'not-a-course-page');
    assert.deepStrictEqual(component._extensions._custom.refs, [pageA._id, pageB._id]);
    assert.strictEqual(h.created.courseasset[0]._contentTypeId, component._id);
    assert.strictEqual(h.created.courseasset[0]._contentTypeParentId, h.created.block[0]._id);
  });

  describe('full-course translation copy integration', function() {
    it('validates, translates and checks the source again before copying', async function() {
      var azure = require('../lib/azureTranslator'), original = azure.translate;
      var h = harness(), calls = 0;
      h.inventory = { version: 1, courseId: 'course', sourceLanguage: 'en', fields: [
        { id: 'title', recordType: 'course', recordId: 'course', location: [], path: ['title'], value: 'Original' }
      ] };
      azure.translate = async function(options) {
        calls++;
        return options.texts.map(function(text) { return text.replace('Original', 'Traduit'); });
      };
      try {
        h.canCreate = false;
        await assert.rejects(h.azureTranslation());
        assert.strictEqual(calls, 0);
        h.canCreate = true;
        await assert.rejects(h.azureTranslation('invalid'), /direction/);
        assert.strictEqual(calls, 0);
        h.source.course[0]._translation = { status: 'awaiting_review' };
        await assert.rejects(h.azureTranslation(), /original course/);
        assert.strictEqual(calls, 0);
        delete h.source.course[0]._translation;
        azure.translate = async function() { calls++; throw new Error('Azure unavailable'); };
        h.inventoryCalls = 0;
        await assert.rejects(h.azureTranslation(), /Azure unavailable/);
        assert(!h.created.course);
        azure.translate = async function(options) {
          calls++;
          return options.texts.map(function(text) { return text.replace('Original', 'Traduit'); });
        };
        h.stale = true;
        h.inventoryCalls = 0;
        await assert.rejects(h.azureTranslation(), /changed/);
        assert.strictEqual(calls, 2);
        assert(!h.created.course);
        h.stale = false;
        h.inventoryCalls = 0;
        await h.azureTranslation();
        assert.strictEqual(h.inventoryCalls, 5);
        assert.strictEqual(h.baselines[0].id, 'new-course');
        assert.strictEqual(h.created.course[0].title, 'Traduit');
        assert.strictEqual(h.created.course[0]._translation.status, 'awaiting_review');
        assert.strictEqual(h.source.course[0].title, 'Original');
      } finally {
        azure.translate = original;
      }
    });

    it('validates an import before creating and applies it to the copied records', async function() {
      var h = harness();
      h.source.component[0].properties.body = '<a href="#/id/page-a">Read</a>';
      h.inventory = { version: 1, courseId: 'course', sourceLanguage: 'en', fields: [
        { id: 'title', recordType: 'course', recordId: 'course', location: [], path: ['title'], value: 'Original' },
        { id: 'body', recordType: 'component', recordId: 'splash', location: [], path: ['properties', 'body'],
          value: '<a href="#/id/page-a">Read</a>' }
      ] };
      var file = JSON.parse(require('../lib/fullCourseTranslationExport').generate(
        Object.assign({ warnings: [], snapshot: 'a'.repeat(64) }, h.inventory), 'json'));
      file.fields[0].target = 'Titre';
      file.fields[1].target = '<a href="#/id/page-a">Lire</a>';
      var invalid = copy(file); invalid.fields[0].target = '';
      await assert.rejects(h.importTranslation(JSON.stringify(invalid)), /blank/);
      assert(!h.created.course);
      h.inventoryCalls = 0;
      await h.importTranslation(JSON.stringify(file));
      assert.strictEqual(h.inventoryCalls, 4);
      assert.strictEqual(h.baselines[0].inventory.fields[0].value, 'Original');
      assert.strictEqual(h.created.course[0].title, 'Titre');
      assert.strictEqual(h.created.course[0]._translation.status, 'awaiting_review');
      var newPage = h.created.contentobject.find(function(page) { return page._extensions; });
      assert.strictEqual(h.created.component[0].properties.body, '<a href="#/id/' + newPage._id + '">Lire</a>');
      assert.strictEqual(h.source.course[0].title, 'Original');
    });

    it('authorizes and checks the source inventory before and after creating a linked copy', async function() {
      var h = harness();
      var result = await h.translate();
      assert.strictEqual(h.inventoryCalls, 3);
      assert.strictEqual(result.course._id, 'new-course');
      assert.strictEqual(h.created.course[0]._translation.status, 'awaiting_review');
      assert.strictEqual(h.created.config[0]._defaultLanguage, 'fr');
      assert.strictEqual(h.created.course[0]._isShared, false);
    });

    it('fails and cleans up an incomplete copy when its baseline cannot be saved', async function() {
      var h = harness();
      h.failBaseline = true;
      await assert.rejects(h.translate(), /Baseline failed/);
      assert.strictEqual(h.removedBaseline, 'new-course');
      assert.strictEqual(h.created.course[0]._translation.status, 'failed');
    });

    it('removes a translation baseline after course deletion and reports cleanup failures', async function() {
      var h = harness();
      h.source.course[0]._translation = { sourceCourseId: 'original' };
      var result = await h.deleteCourse();
      assert.ifError(result.error);
      assert.strictEqual(h.deleted, true);
      assert.strictEqual(h.removedBaseline, 'course');
      h = harness();
      h.source.course[0]._translation = { sourceCourseId: 'original' };
      h.failRemoveBaseline = true;
      result = await h.deleteCourse();
      assert.strictEqual(h.deleted, true);
      assert.match(result.error.message, /course was deleted.*baseline could not be removed/i);
      h = harness();
      await h.deleteCourse();
      assert.strictEqual(h.removedBaseline, undefined);
    });

    it('rejects unauthorized and incomplete inventories before writing, and marks stale copies failed', async function() {
      var h = harness();
      h.denyRead = true;
      await assert.rejects(h.translate(), /Read denied/);
      assert(!h.created.course);
      h = harness();
      h.warnings = true;
      await assert.rejects(h.translate(), /unmapped plugin data/);
      assert(!h.created.course);
      h = harness();
      h.stale = true;
      await assert.rejects(h.translate(), /changed/);
      assert.strictEqual(h.created.course[0]._translation.status, 'failed');
    });

    it('rejects public create and update attempts to set translation metadata', function() {
      var h = harness();
      ['create', 'update'].forEach(function(action) {
        var hook = h.hooks.find(function(item) { return item.action === action && item.type === 'course'; });
        var data = action === 'create' ? [{ _translation: {} }] : [{ _id: 'course' }, { _translation: {} }];
        hook.callback(data, function(error) { assert(error); });
      });
    });

    it('propagates errors when granting the new course creator access', async function() {
      for (var option of ['failPolicy', 'failStatement']) {
        var h = harness();
        h[option] = true;
        var result = await h.createWithPermissions();
        assert(result.error);
        assert.strictEqual(result.course._id, 'created-course');
      }
    });
  });

  it('reports remapping and copy failures without reporting success', async function() {
    for (var option of [{ failUpdate: 'course' }, { missingUpdate: 'course' },
      { failCreate: 'component' }, { detached: true }]) {
      var h = harness();
      Object.assign(h, option);
      if (h.detached) h.source.contentobject[0]._parentId = 'missing-parent';
      var response = await h.run();
      assert.strictEqual(response.status, 400);
      assert.strictEqual(response.result.success, false);
      assert(!h.events.includes('courseDuplicated'));
      assert(!h.created.courseasset);
    }
  });

  it('changes only standalone matching references, preserving ordinary text and non-plain values', function() {
    var date = new Date(), bson = { _bsontype: 'ObjectId', value: 'page-a' };
    var data = { properties: {
      title: 'page-a', body: 'page-a', _page: 'page-a', _route: '#/id/page-a',
      _external: 'https://example.test/page-a', _missing: 'other', date: date, bson: bson
    } };
    var result = pageReferences.changes(data, { 'page-a': 'new-page' });
    assert.strictEqual(result.properties._page, 'new-page');
    assert.strictEqual(result.properties._route, '#/id/new-page');
    assert.strictEqual(result.properties.title, 'page-a');
    assert.strictEqual(result.properties.body, 'page-a');
    assert.strictEqual(result.properties._external, 'https://example.test/page-a');
    assert.strictEqual(result.properties._missing, 'other');
    assert.strictEqual(result.properties.date, date);
    assert.strictEqual(result.properties.bson, bson);
    assert.strictEqual(data.properties._page, 'page-a');
  });
});
