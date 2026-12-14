var assert = require('assert');
var fs = require('fs');
var path = require('path');
var vm = require('vm');
var createRequire = require('module').createRequire;

function check(directories, languages) {
  return new Promise(function(resolve) {
    var cleaned = false, validationStarted = false;
    var filename = path.join(__dirname, '../plugins/output/adapt/importsourcecheck.js');
    var nativeRequire = createRequire(filename);
    var mocks = {
      '../../../lib/configuration': { tempDir: '/test', getConfig: function() { return 'master'; },
        getMaxFileUploadSize: function() { return 100000; } },
      '../../../lib/outputmanager': { Constants: { Folders: {
        Framework: 'framework', AllCourses: 'courses', Source: 'src', Course: 'course'
      } } },
      '../../../lib/database': { getDatabase: function(callback) { callback(null, {}); } },
      'fs-extra': {
        emptyDir: function(directory, callback) { callback(null); },
        readdir: function(directory, callback) { callback(null, directories); },
        statSync: function() { return { isDirectory: function() { return true; } }; },
        existsSync: function(filename) { return languages.includes(path.basename(path.dirname(filename))); },
        readJson: function(filename, callback) { validationStarted = true; callback(new Error('Validation started')); }
      },
      './outputHelpers': {
        unzip: function(filename, directory, callback) { callback(null); },
        cleanUpImport: function(paths, callback) { cleaned = true; callback(); }
      },
      formidable: { IncomingForm: function() {
        this.parse = function(request, callback) { callback(null, {}, { file: { path: '/test/upload.zip' } }); };
      } },
      '../../../lib/logger': { log: function() {} }
    };
    var app = {
      usermanager: { getCurrentUser: function() { return { _id: 'user', tenant: { _id: 'tenant' } }; } },
      polyglot: { t: function(key) { return key; } }
    };
    var module = { exports: {} };
    vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
      app: app, module: module, exports: module.exports,
      require: function(name) { return Object.prototype.hasOwnProperty.call(mocks, name) ? mocks[name] : nativeRequire(name); }
    }, { filename: filename });
    module.exports({}, function(error) {
      resolve({ error: error, cleaned: cleaned, validationStarted: validationStarted });
    });
  });
}

describe('source import language check', function() {
  it('rejects multilingual packages before validation or import and cleans up the upload', async function() {
    var result = await check(['en', 'fr'], ['en', 'fr']);
    assert.strictEqual(result.error.message, 'app.importmultilanguageunsupported');
    assert.strictEqual(result.validationStarted, false);
    assert.strictEqual(result.cleaned, true);
  });

  it('continues the existing validation for one language and unrelated directories', async function() {
    var result = await check(['en', 'assets'], ['en']);
    assert.strictEqual(result.error.message, 'Validation started');
    assert.strictEqual(result.validationStarted, true);
  });
});
