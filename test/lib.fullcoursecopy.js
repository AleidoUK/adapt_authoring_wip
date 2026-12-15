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
      if (h.dashboardMode && type === 'config' && (query._defaultLanguage || query._courseId && query._courseId.$in)) {
        h.dashboardConfigQuery = query;
        if (h.dashboardConfigError) return callback(new Error('Config query failed'));
        return callback(null, h.dashboardConfigs || []);
      }
      if (query['_translation.sourceCourseId']) {
        h.dashboardQuery = query;
        if (h.dashboardError) return callback(new Error('Dashboard query failed'));
        return callback(null, h.dashboardCopies || []);
      }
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
    '../../../lib/helpers': Object.assign({}, nativeRequire('../../../lib/helpers'), {
      hasCoursePermission: function(action, user, tenant, course, callback) {
        if (h.dashboardMode) return callback(null, !(h.dashboardDenied || []).includes(String(course._id)));
        return nativeRequire('../../../lib/helpers').hasCoursePermission(action, user, tenant, course, callback);
      }
    }),
    '../../../lib/permissions': {
      createPolicy: function(id, callback) {
        callback(h.failPolicy ? new Error('Policy failed') : null, {});
      },
      addStatement: function(policy, actions, resource, effect, callback) {
        callback(h.failStatement ? new Error('Statement failed') : null);
      },
      buildResourceString: function(tenant, resource) { return tenant + resource; },
      hasPermission: function(user, action, resource, callback) {
        callback(null, h.canCreate !== false &&
          !(h.dashboardPolicyDenied || []).some(function(id) { return resource.endsWith(id); }));
      }
    },
    '../../../lib/configuration': { getConfig: function() { return 'master'; } },
    '../../../lib/fullCourseTranslationInventory': { build: async function() {
      h.inventoryCalls++;
      return Object.assign({ snapshot: h.inventoryCalls > 1 && h.stale ? 'changed' : 'a'.repeat(64),
        warnings: h.warnings ? [{ code: 'unmapped' }] : [] }, h.inventory || {});
    } },
    '../../../lib/fullCourseTranslationBaseline': {
      prepare: function(inventory, issues) {
        assert(issues === undefined || Array.isArray(issues));
        h.preparedIssues = issues;
        return inventory;
      },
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
  h.CourseContent = module.exports;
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
  h.importTranslation = function(text, override) {
    return new Promise(function(resolve, reject) {
      new module.exports().importTranslationCopy({ sourceCourseId: 'course', format: 'json', text: text,
        targetLanguage: 'fr', direction: 'ltr', allowMissingProtected: override }, function(error, result) {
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
  h.dashboard = function(route, query) {
    return new Promise(function(resolve) {
      h.dashboardMode = true;
      module.exports.prototype.retrieve = function(query, options, callback) {
        h.dashboardFields = options.fields;
        h.dashboardOptions = options;
        h.dashboardCourseQuery = query;
        callback(null, copy(h.dashboardCourses || []));
      };
      routes[route]({ body: {}, query: query || {}, user: { _id: 'user' } }, {
        status: function(status) { this.statusCode = status; return this; },
        json: function(result) { resolve({ status: this.statusCode, result: result }); }
      }, function() {});
    });
  };
  return h;
}

describe('full-course copy page references', function() {
  it('registers editor-only translation metadata on the generated course database schema', async function() {
    var mongoose = require('mongoose');
    var MongooseDB = require('../lib/dml/mongoose');
    var definition = JSON.parse(fs.readFileSync(path.join(__dirname, '../plugins/content/course/model.schema')));
    delete definition.properties._translation;
    var registered, schemaPath;
    var app = { contentmanager: { addContentSchema: function(name, schema) { registered = schema; } } };
    var filename = path.join(__dirname, '../lib/contentmanager.js');
    var nativeRequire = createRequire(filename);
    var managerModule = { exports: {} };
    var mocks = {
      fs: { readFile: function(file, callback) {
        schemaPath = file;
        callback(null, JSON.stringify(definition));
      } },
      './configuration': { tempDir: '/runtime', getConfig: function() { return 'master'; } }
    };
    vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
      module: managerModule, exports: managerModule.exports, app: app,
      require: function(name) { return Object.prototype.hasOwnProperty.call(mocks, name) ? mocks[name] : nativeRequire(name); }
    }, { filename: filename });
    var base = managerModule.exports.ContentPlugin.prototype;
    var plugin = new (harness().CourseContent)();
    plugin.getSchemaPath = base.getSchemaPath;
    assert.throws(function() {
      plugin.prepareDatabaseSchema({ properties: { _translation: { type: 'string' } } });
    }, /incompatible translation metadata/);
    var db = new MongooseDB();
    db.conn = mongoose.createConnection();
    db._models = {};
    db.addModel = function(name, schema, callback) {
      db.importSchema('http://localhost/system/' + name + '.schema', schema, function(error, imported) {
        if (error) return callback(error);
        db.addSchema(name, imported);
        callback(null, imported);
      });
    };
    try {
      await new Promise(function(resolve, reject) {
        base.onDatabaseCreated.call(plugin, db, function(error) { if (error) reject(error); else resolve(); });
      });
      assert.strictEqual(schemaPath, '/runtime/master/adapt_framework/src/core/schema/course.model.schema');
      assert.strictEqual(registered.properties._translation, undefined);
      var metadata = { sourceCourseId: 'original', status: 'ready',
        idMap: [{ type: 'course', sourceId: 'original', copiedId: 'copy' }] };
      var course = new (db.getModel('course'))({ _translation: metadata });
      assert.deepStrictEqual(course.toObject()._translation, metadata);
      assert.strictEqual(course.toJSON({ transform: true, forExport: true })._translation, undefined);
      var language = { variant: 'en-US', acronymFirstUseOnly: false, acronymExceptions: ['API'] };
      var checkedCourse = new (db.getModel('course'))({ _courseCheck: language });
      assert.deepStrictEqual(checkedCourse.toObject()._courseCheck, language);
      assert.strictEqual(checkedCourse.toJSON({ transform: true, forExport: true })._courseCheck, undefined);
    } finally {
      await db.conn.close();
    }
  });

  it('includes only the translation target language in both course-list projections', async function() {
    var h = harness();
    for (var route of ['/my/course', '/shared/course']) {
      assert.strictEqual((await h.dashboard(route)).status, 200);
      var fields = h.dashboardFields.split(' ');
      assert(fields.includes('_translation.targetLanguage'));
      assert(!fields.includes('_translation'));
      assert(!fields.includes('_translation.idMap'));
    }
  });

  it('shows an escaped translation language on course tiles without labelling original courses', function() {
    var handlebars = require('handlebars').create();
    var strings = require('../routes/lang/en.json');
    handlebars.registerHelper('t', function(key) { return strings[key]; });
    handlebars.registerHelper('momentFormat', function() { return ''; });
    var template = handlebars.compile(fs.readFileSync(
      path.join(__dirname, '../frontend/src/modules/projects/templates/project.hbs'), 'utf8'));
    var original = template({ title: 'Original' });
    var translated = template({ title: 'Copy', _translation: { targetLanguage: 'fr-FR' } });
    var unsafe = template({ title: 'Copy', _translation: { targetLanguage: '<script>' } });
    var versions = template({ title: 'Original', translationLanguages: ['es', 'fr-FR'] });
    assert(!original.includes('project-translation-label'));
    assert(translated.includes('Translation created for: fr-FR'));
    assert(/Language versions:\s+es, fr-FR/.test(versions));
    assert(unsafe.includes('&lt;script&gt;'));
    assert(!unsafe.includes('<script>'));
  });

  it('shows only accessible completed language versions on original course tiles', async function() {
    var h = harness();
    h.dashboardCourses = [{ _id: 'course', title: 'Source' }];
    h.dashboardCopies = [
      { _id: 'fr', _translation: { sourceCourseId: 'course', targetLanguage: 'fr', status: 'ready' } },
      { _id: 'fr2', _translation: { sourceCourseId: 'course', targetLanguage: 'fr', status: 'awaiting_review' } },
      { _id: 'es', _translation: { sourceCourseId: 'course', targetLanguage: 'es', status: 'reviewed' } },
      { _id: 'private', _translation: { sourceCourseId: 'course', targetLanguage: 'de', status: 'ready' } },
      { _id: 'denied', _translation: { sourceCourseId: 'course', targetLanguage: 'it', status: 'ready' } },
      { _id: 'failed', _translation: { sourceCourseId: 'course', targetLanguage: 'nl', status: 'failed' } }
    ];
    h.dashboardDenied = ['private'];
    h.dashboardPolicyDenied = ['denied'];
    for (var route of ['/my/course', '/shared/course']) {
      var result = await h.dashboard(route);
      assert.strictEqual(result.status, 200);
      assert.deepStrictEqual(Array.from(result.result[0].translationLanguages), ['es', 'fr']);
      assert.strictEqual(h.dashboardQuery._tenantId, 'tenant');
    }
    h.dashboardError = true;
    assert.strictEqual((await h.dashboard('/my/course')).status, 500);
  });

  it('lists only languages belonging to courses in the selected dashboard', async function() {
    var h = harness();
    h.dashboardCourses = [{ _id: 'course' }, { _id: 'copy' }];
    h.dashboardConfigs = [
      { _defaultLanguage: 'EN' }, { _defaultLanguage: 'fr-FR' },
      { _defaultLanguage: 'en' }, { _defaultLanguage: '' }
    ];
    var mine = await h.dashboard('/my/course/languages');
    assert.strictEqual(mine.status, 200);
    assert.deepStrictEqual(Array.from(mine.result.languages), ['en', 'fr-fr']);
    assert.strictEqual(h.dashboardCourseQuery._tenantId, 'tenant');
    assert.strictEqual(h.dashboardCourseQuery.createdBy, 'user');
    assert.deepStrictEqual(Array.from(h.dashboardConfigQuery._courseId.$in), ['course', 'copy']);
    var shared = await h.dashboard('/shared/course/languages');
    assert.strictEqual(shared.status, 200);
    assert.strictEqual(h.dashboardCourseQuery.$or[0]._shareWithUsers, 'user');
    assert.strictEqual(h.dashboardCourseQuery.$or[1]._isShared, true);
    h.dashboardConfigError = true;
    assert.strictEqual((await h.dashboard('/my/course/languages')).status, 500);
    h.dashboardCourses = [];
    assert.deepStrictEqual(Array.from((await h.dashboard('/my/course/languages')).result.languages), []);
  });

  it('filters course languages before pagination and keeps the existing dashboard scope', async function() {
    var h = harness();
    h.dashboardConfigs = [{ _courseId: 'copy' }];
    var result = await h.dashboard('/my/course', {
      language: 'FR-fr', search: { title: '.*course.*', tags: { $all: ['tag'] } },
      operators: { skip: 20, limit: 10 }
    });
    assert.strictEqual(result.status, 200);
    assert(h.dashboardConfigQuery._defaultLanguage.test(' fr-FR '));
    assert(!h.dashboardConfigQuery._defaultLanguage.test('fr'));
    assert.deepStrictEqual(Array.from(h.dashboardCourseQuery._id.$in), ['copy']);
    assert.strictEqual(h.dashboardCourseQuery.$and[1].createdBy, 'user');
    assert.strictEqual(h.dashboardOptions.operators.skip, 20);
    assert.strictEqual(h.dashboardOptions.operators.limit, 10);
    result = await h.dashboard('/shared/course', { language: 'fr' });
    assert.strictEqual(result.status, 200);
    assert.strictEqual(h.dashboardCourseQuery.$and[0].$or[0]._shareWithUsers, 'user');
    assert.deepStrictEqual(Array.from(h.dashboardCourseQuery._id.$in), ['copy']);
    assert.strictEqual((await h.dashboard('/my/course', { language: 'fr.*' })).status, 400);
    h.dashboardConfigError = true;
    assert.strictEqual((await h.dashboard('/my/course', { language: 'fr' })).status, 500);
  });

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
        assert.strictEqual(h.created.course[0]._translation.status, 'ready');
        assert.strictEqual(h.source.course[0].title, 'Original');
      } finally {
        azure.translate = original;
      }
    });

    it('validates an import before creating and applies it to the copied records', async function() {
      var h = harness();
      h.source.component[0].properties.body = '<a href="#/id/page-a">Read</a>';
      h.source.component[0].properties.feedback = '{{_globals._extensions._tutor.hideFeedback}}';
      h.inventory = { version: 1, courseId: 'course', sourceLanguage: 'en', fields: [
        { id: 'title', recordType: 'course', recordId: 'course', location: [], path: ['title'], value: 'Original' },
        { id: 'body', recordType: 'component', recordId: 'splash', location: [], path: ['properties', 'body'],
          value: '<a href="#/id/page-a">Read</a>' },
        { id: 'feedback', recordType: 'component', recordId: 'splash', location: [],
          path: ['properties', 'feedback'], value: '{{_globals._extensions._tutor.hideFeedback}}' }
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
      assert.strictEqual(h.created.course[0]._translation.status, 'ready');
      var newPage = h.created.contentobject.find(function(page) { return page._extensions; });
      assert.strictEqual(h.created.component[0].properties.body, '<a href="#/id/' + newPage._id + '">Lire</a>');
      assert.strictEqual(h.created.component[0].properties.feedback, '{{_globals._extensions._tutor.hideFeedback}}');
      assert.strictEqual(h.source.course[0].title, 'Original');
    });

    it('saves confirmed import issues and applies the supplied text to the linked copy', async function() {
      var h = harness();
      h.source.course[0].title = 'Hello {{name}}';
      h.inventory = { version: 1, courseId: 'course', sourceLanguage: 'en', fields: [
        { id: 'title', recordType: 'course', recordId: 'course', location: [], path: ['title'], value: 'Hello {{name}}' }
      ] };
      var file = JSON.parse(require('../lib/fullCourseTranslationExport').generate(
        Object.assign({ warnings: [], snapshot: 'a'.repeat(64) }, h.inventory), 'json'));
      file.fields[0].target = 'XXX';
      await assert.rejects(h.importTranslation(JSON.stringify(file)), /placeholders/);
      assert(!h.created.course);
      h.inventoryCalls = 0;
      await h.importTranslation(JSON.stringify(file), true);
      assert.strictEqual(h.created.course[0].title, 'XXX');
      assert.strictEqual(h.created.course[0]._translation.status, 'ready');
      assert.strictEqual(h.preparedIssues.length, 1);
      assert.strictEqual(h.preparedIssues[0].target, 'XXX');
      assert.strictEqual(h.source.course[0].title, 'Hello {{name}}');
    });

    it('records inactive globals in the baseline only when they were included in the import', async function() {
      for (var legacy of [false, true]) {
        var h = harness();
        h.source.course[0]._globals = { _extensions: { _help: { label: 'Help' } } };
        h.inventory = { version: 1, courseId: 'course', sourceLanguage: 'en', inactiveExtensionFields: ['help'], fields: [
          { id: 'title', recordType: 'course', recordId: 'course', location: [], path: ['title'], value: 'Original' },
          { id: 'help', recordType: 'course', recordId: 'course', location: [],
            path: ['_globals', '_extensions', '_help', 'label'], value: 'Help' }
        ] };
        var source = Object.assign({ warnings: [], snapshot: 'a'.repeat(64) }, h.inventory);
        if (legacy) source.inactiveExtensionFields = [];
        var file = JSON.parse(require('../lib/fullCourseTranslationExport').generate(source, 'json'));
        file.fields.forEach(function(field) { field.target = field.source; });
        await h.importTranslation(JSON.stringify(file));
        assert.strictEqual(h.baselines[0].inventory.fields.some(function(field) { return field.id === 'help'; }), legacy);
      }
    });

    it('authorizes and checks the source inventory before and after creating a linked copy', async function() {
      var h = harness();
      var result = await h.translate();
      assert.strictEqual(h.inventoryCalls, 3);
      assert.strictEqual(result.course._id, 'new-course');
      assert.strictEqual(h.created.course[0]._translation.status, 'ready');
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

    it('validates course check language settings on create and update', function() {
      var h = harness();
      ['create', 'update'].forEach(function(action) {
        var hook = h.hooks.find(function(item) { return item.action === action && item.type === 'course'; });
        function validate(settings, expectedError) {
          var value = { _courseCheck: settings };
          var data = action === 'create' ? [value] : [{ _id: 'course' }, value];
          hook.callback(data, function(error) { assert.strictEqual(Boolean(error), expectedError); });
        }
        validate({ variant: 'en-US', acronymExceptions: ['API'] }, false);
        validate({ variant: 'fr-FR' }, true);
        validate({ acronymExceptions: [123] }, true);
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
