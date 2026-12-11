var assert = require('assert');
var fs = require('fs');
var path = require('path');
var vm = require('vm');
var createRequire = require('module').createRequire;
var request = require('supertest');

function harness() {
  var h = { user: { _id: 'user', tenant: { _id: 'tenant' } }, roleAllowed: true,
    courseAllowed: true, createAllowed: true, calls: 0 };
  function PermissionError() { this.message = 'Access denied'; }
  PermissionError.prototype = Object.create(Error.prototype);
  var plugin = {
    retrieve: function(query, options, callback) {
      callback(h.courseAllowed ? null : new PermissionError(), h.courseAllowed ? [{ _id: 'course' }] : null);
    },
    hasPermission: function(action, user, tenant, item, callback) { callback(null, h.createAllowed); },
    importTranslationCopy: function(options, callback) {
      h.calls++; h.options = options;
      callback(h.error, { course: { _id: 'new-course' } });
    }
  };
  var filename = path.join(__dirname, '../routes/document-import/index.js');
  var nativeRequire = createRequire(filename);
  var mocks = {
    '../../lib/database': {},
    '../../lib/permissions': {
      ignoreRoute: function() {}, buildResourceString: function(tenant, resource) { return tenant + resource; },
      hasPermission: function(user, action, resource, callback) { callback(null, h.roleAllowed); }
    },
    '../../lib/usermanager': { getCurrentUser: function() { return h.user; } },
    '../../lib/configuration': { getMaxFileUploadSize: function() { return 4096; } },
    '../../lib/logger': { log: function() {} },
    '../../lib/contentmanager': { errors: { ContentPermissionError: PermissionError } },
    '../../': function() { return { contentmanager: { getContentPlugin: function(type, callback) { callback(null, plugin); } } }; },
    '../../lib/lightcourse/documentGenerator': {}, '../../lib/lightcourse/documentImport': {},
    '../../lib/lightcourse/versionDiff': {}, '../../lib/lightcourse/comments': {}
  };
  var module = { exports: {} };
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
    module: module, exports: module.exports,
    require: function(name) { return Object.prototype.hasOwnProperty.call(mocks, name) ? mocks[name] : nativeRequire(name); }
  }, { filename: filename });
  h.send = function(buffer, filename) {
    return request(module.exports).post('/document-import/tenant/course/translation')
      .field('targetLanguage', 'fr').field('direction', 'ltr')
      .attach('file', buffer || Buffer.from('translated'), filename || 'course.json');
  };
  return h;
}

describe('full-course translation import route', function() {
  it('accepts a UTF-8 upload and returns the copied course ID', async function() {
    var h = harness(), response = await h.send();
    assert.strictEqual(response.status, 201);
    assert.strictEqual(response.body.newCourseId, 'new-course');
    assert.strictEqual(h.options.text, 'translated');
    assert.strictEqual(h.options.format, 'json');
    assert.strictEqual(h.options.sourceCourseId, 'course');
    assert.strictEqual(h.options.targetLanguage, 'fr');
  });

  it('rejects unauthorized users before receiving the file', async function() {
    var h = harness(); h.user = null;
    assert.strictEqual((await h.send()).status, 401);
    h = harness(); h.user.tenant._id = 'other';
    assert.strictEqual((await h.send()).status, 401);
    h = harness(); h.roleAllowed = false;
    assert.strictEqual((await h.send()).status, 403);
    h = harness(); h.courseAllowed = false;
    assert.strictEqual((await h.send()).status, 403);
    h = harness(); h.createAllowed = false;
    assert.strictEqual((await h.send()).status, 403);
    assert.strictEqual(h.calls, 0);
  });

  it('rejects unsupported, invalid UTF-8 and oversized uploads and reports failed copies', async function() {
    var h = harness();
    assert.strictEqual((await h.send(Buffer.from('x'), 'course.docx')).status, 400);
    assert.strictEqual((await h.send(Buffer.from([0xff]), 'course.csv')).status, 422);
    assert.strictEqual((await h.send(Buffer.alloc(5000, 'x'))).status, 400);
    assert.strictEqual(h.calls, 0);
    h.error = Object.assign(new Error('Incomplete translation copy: new-course.'), { courseId: 'new-course' });
    var response = await h.send();
    assert.strictEqual(response.status, 500);
    assert.strictEqual(response.body.incompleteCourseId, 'new-course');
  });
});
