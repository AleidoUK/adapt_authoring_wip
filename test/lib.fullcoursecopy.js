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
    course: [{ _id: 'course', title: 'Original', _start: { _startIds: [{ _id: 'page-a' }] },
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
  var h = { source: source, created: {}, events: [], updates: [] };
  var sequence = 0;
  var db = {
    retrieve: function(type, query, callback) {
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
  ContentPlugin.prototype.retrieve = function(query, callback) {
    assert.strictEqual(query._id, 'course');
    callback(null, source.course.map(model));
  };
  var routes = {};
  var app = {
    usermanager: { getCurrentUser: function() { return { _id: 'user' }; } },
    contentmanager: { addContentHook: function() {} },
    once: function(event, callback) { callback(); },
    emit: function(event) { h.events.push(event); }
  };
  var filename = path.join(__dirname, '../plugins/content/course/index.js');
  var nativeRequire = createRequire(filename);
  var mocks = {
    '../../../lib/contentmanager': { ContentPlugin: ContentPlugin, errors: { ContentPermissionError: Error } },
    '../../../lib/database': { getDatabase: function(callback) { callback(null, db); } },
    '../../../lib/rest': { get: function(route, callback) { routes[route] = callback; } },
    '../../../lib/logger': { log: function() {} },
    '../../../': function() { return app; }
  };
  var module = { exports: {} };
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
    module: module, exports: module.exports, app: app,
    require: function(name) { return Object.prototype.hasOwnProperty.call(mocks, name) ? mocks[name] : nativeRequire(name); }
  }, { filename: filename });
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
