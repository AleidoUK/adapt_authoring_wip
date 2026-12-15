var assert = require('assert');
var fs = require('fs-extra');
var os = require('os');
var path = require('path');
var vm = require('vm');
var createRequire = require('module').createRequire;
var EventEmitter = require('events');
var multilingual = require('../plugins/output/adapt/multilingual');
var OutputPlugin = require('../lib/outputmanager').OutputPlugin;
var database = require('../lib/database');
var assetmanager = require('../lib/assetmanager');
var filestorage = require('../lib/filestorage');

var FIRST = 'a'.repeat(24), SECOND = 'b'.repeat(24), THIRD = 'c'.repeat(24);

function version(id, code, direction) {
  direction = direction || 'ltr';
  return { id: id, language: code, direction: direction, json: {
    course: [{ _id: id, themeVariables: { color: 'blue' }, customStyle: '.x {}' }],
    config: [{ _id: id, _courseId: id, _defaultLanguage: code, _defaultDirection: direction,
      _theme: 'theme', _menu: 'menu', _spoor: { _reporting: { _resetStatusOnLanguageChange: false } },
      _enabledComponents: [{ name: 'component-' + code }], _enabledExtensions: { example: { name: 'extension' } } }]
  } };
}

describe('multilingual output preparation', function() {
  it('combines selected languages and plugin includes without modifying the source data', function() {
    var versions = [version(SECOND, 'fr'), version(THIRD, 'ar', 'rtl')];
    var original = JSON.stringify(versions);
    var result = multilingual.prepare(versions);
    var config = result[0].json.config[0], picker = config._languagePicker;
    assert.strictEqual(JSON.stringify(versions), original);
    assert.deepStrictEqual(result.map(function(item) { return item.id; }), [SECOND, THIRD]);
    assert.deepStrictEqual(config._enabledComponents.map(function(item) { return item.name; }), ['component-fr', 'component-ar']);
    assert.deepStrictEqual(config._enabledExtensions.map(function(item) { return item.name; }),
      ['extension', 'adapt-contrib-languagePicker']);
    assert.deepStrictEqual(picker._languages.map(function(item) { return [item._language, item._direction]; }),
      [['fr', 'ltr'], ['ar', 'rtl']]);
    assert.strictEqual(picker._showOnCourseLoad, true);
    assert.strictEqual(picker._restoreStateOnLanguageChange, false);
    assert(picker._languages.every(function(item) { return /reset.*progress/i.test(item.warningMessage); }));
    assert.strictEqual(config._spoor._reporting._resetStatusOnLanguageChange, true);
    assert.strictEqual(result[1].json.config[0]._defaultLanguage, 'ar');
  });

  describe('isolated multilingual publishing', function() {
    it('prepares and writes all selected languages before building the framework', async function() {
      var file = path.join(__dirname, '../plugins/output/adapt/publish.js');
      var nativeRequire = createRequire(file), module = { exports: {} };
      var versions = [version(FIRST, 'en'), version(SECOND, 'fr')], calls = [], output;
      var fakeFs = {
        existsSync: function() { return false; },
        emptyDirSync: function(dir) { calls.push(['empty', dir]); },
        remove: function(dir, callback) { calls.push(['remove', dir]); callback(); },
        createWriteStream: function() {
          output = { on: function(event, callback) { if (event === 'close') this.close = callback; } };
          return output;
        }
      };
      var dependencies = {
        'fs-extra': fakeFs,
        'archiver': function() { return {
          on: function() {}, pipe: function() {}, glob: function() {}, finalize: function() { output.close(); }
        }; },
        'child_process': { exec: function(command, settings, callback) {
          calls.push(['exec', command]); callback(null, 'done', '');
        }, execFile: function(command, args, settings, callback) {
          calls.push(['exec', args.join(' ')]); callback(null, 'done', '');
        } },
        '../../../lib/configuration': { tempDir: '/temp', getConfig: function() { return 'master'; } },
        '../../../lib/installHelpers': { getInstalledFrameworkVersion: function(callback) { callback(null, '5.0.0'); } },
        '../../../lib/logger': { log: function() {} },
        './multilingual': Object.assign({}, multilingual, { shareEnglishAssets: async function() { calls.push(['share']); } }),
        '../../../': function() { return { emit: function() {} }; },
        './outputHelpers': { validateCourse: function(data, callback) { calls.push(['validate', data.course[0]._id]); callback(null, true); } },
        '../../../lib/usermanager': { getCurrentUser: function() { return { _id: 'user', tenant: { _id: 'tenant' } }; } }
      };
      vm.runInNewContext(fs.readFileSync(file, 'utf8'), {
        module: module, process: process, require: function(name) { return dependencies[name] || nativeRequire(name); }
      }, { filename: file });
      var plugin = {
        getCourseJSON: function(tenant, id, callback) { callback(null, versions.find(function(item) { return item.id === id; }).json); },
        applyTheme: function(tenant, id, json, folder, callback) { calls.push(['theme', folder]); callback(null, 'theme'); },
        writeCustomStyle: function(tenant, id, folder, callback) { callback(); },
        sanitizeCourseJSON: function(mode, json, callback) {
          json.course = json.course[0]; json.config = json.config[0];
          json.config.build = { includes: Object.values(json.config._enabledExtensions).map(function(item) { return item.name; }) };
          callback(null, json);
        },
        buildFlagExists: function(file, callback) { callback(null, false); },
        applyMenu: function(tenant, id, json, folder, callback) { callback(null, 'menu'); },
        writeCourseAssets: function(tenant, id, folder, assets, json, callback) {
          calls.push(['assets', id, folder]); callback(null, json);
        },
        writeCourseJSON: function(json, folder, callback, options) {
          calls.push(['write', json.config._defaultLanguage, options.skipConfig]); callback();
        },
        clearBuildFlag: function(file, callback) { callback(); },
        removeBuildIncludes: function(file, callback) { callback(); }
      };
      var selection = versions.map(function(item) { return { id: item.id, language: item.language, direction: item.direction }; });
      var result = await new Promise(function(resolve, reject) {
        module.exports.call(plugin, FIRST, 'PUBLISH', null, null, function(error, data) {
          if (error) reject(error); else resolve(data);
        }, { multilingual: selection, workId: 'd'.repeat(32) });
      });

      assert.deepStrictEqual(calls.filter(function(call) { return call[0] === 'validate'; }).map(function(call) { return call[1]; }), [FIRST, SECOND]);
      assert.deepStrictEqual(calls.filter(function(call) { return call[0] === 'write'; }).map(function(call) { return call.slice(1); }),
        [['en', false], ['fr', true]]);
      var buildIndex = calls.findIndex(function(call) { return call[0] === 'exec' && call[1].includes('server-build:'); });
      assert(buildIndex > calls.findIndex(function(call) { return call[0] === 'write' && call[1] === 'fr'; }));
      assert(calls.findIndex(function(call) { return call[0] === 'share'; }) <
        calls.findIndex(function(call) { return call[0] === 'write'; }));
      assert(calls.find(function(call) { return call[0] === 'assets' && call[1] === SECOND; })[2].endsWith('/course/fr'));
      assert(result.filename.includes('/multilingual-' + 'd'.repeat(32) + '/'));
      assert(result.includes.includes('adapt-contrib-languagePicker'));
      assert.strictEqual(calls.filter(function(call) { return call[0] === 'remove'; }).length, 2);
    });

    it('shares byte-identical assets with English regardless of selection order without breaking other references', async function() {
      var directory = await fs.mkdtemp(path.join(os.tmpdir(), 'adapt-shared-assets-test-'));
      var fr = { json: { config: { _defaultLanguage: 'fr' }, course: { body:
        '<img src="course/fr/assets/image%20%5B1%5D.png">' +
        ' course/fr/assets/different.png course/fr/assets/protected.png' +
        ' course/fr/assets/other-type.jpg' +
        ' ./relative.png' +
        ' https://example.test/course/fr/assets/logo.png' +
        ' course/fr/assets/pic course/fr/assets/pic\'other' } } };
      var en = { json: { config: { _defaultLanguage: 'en' }, course: {} } };
      var assets = {
        en: { 'shared photo.png': 'same image', 'different.png': 'english', 'protected.png': 'protected',
          'logo.png': 'logo bytes', 'other-type.txt': 'same content', 'relative.png': 'relative bytes',
          pic: 'short-file bytes' },
        fr: { 'image [1].png': 'same image', 'different.png': 'french', 'protected.png': 'protected',
          'logo.png': 'logo bytes', 'other-type.jpg': 'same content', 'relative.png': 'relative bytes',
          pic: 'short-file bytes', "pic'other": 'another file',
          'document.html': '<img src="protected.png">' }
      };
      try {
        for (var code of Object.keys(assets)) {
          var folder = path.join(directory, code, 'assets');
          await fs.ensureDir(folder);
          for (var name of Object.keys(assets[code])) await fs.writeFile(path.join(folder, name), assets[code][name]);
          await fs.writeJson(path.join(directory, code, 'assets.json'), Object.fromEntries(
            Object.keys(assets[code]).map(function(name) { return [name, { title: name }]; })));
        }
        await multilingual.shareEnglishAssets([fr, en], directory);
        assert(fr.json.course.body.includes('course/en/assets/shared%20photo.png'));
        assert(fr.json.course.body.includes('course/fr/assets/different.png'));
        assert(fr.json.course.body.includes('course/fr/assets/protected.png'));
        assert(fr.json.course.body.includes('course/fr/assets/other-type.jpg'));
        assert(fr.json.course.body.includes('./relative.png'));
        assert(fr.json.course.body.includes('https://example.test/course/fr/assets/logo.png'));
        assert(fr.json.course.body.includes('course/en/assets/pic '));
        assert(fr.json.course.body.includes("course/fr/assets/pic'other"));
        assert.strictEqual(await fs.pathExists(path.join(directory, 'fr/assets/image [1].png')), false);
        assert.strictEqual(await fs.pathExists(path.join(directory, 'fr/assets/pic')), false);
        for (var kept of ['different.png', 'protected.png', 'logo.png', 'other-type.jpg', 'relative.png', "pic'other"]) {
          assert.strictEqual(await fs.pathExists(path.join(directory, 'fr/assets', kept)), true);
        }
        var metadata = await fs.readJson(path.join(directory, 'fr/assets.json'));
        assert(!metadata['image [1].png']);
        assert(metadata['protected.png']);
        [fr, en].forEach(function(item) {
          item.json.contentobject = []; item.json.article = []; item.json.block = []; item.json.component = [];
        });
        await new Promise(function(resolve, reject) {
          multilingual.writeCourseJSON(new OutputPlugin(), [fr, en], directory, function(error) {
            if (error) reject(error); else resolve();
          });
        });
        var written = await fs.readJson(path.join(directory, 'fr/course.json'));
        assert(written.body.includes('course/en/assets/shared%20photo.png'));
        assert.strictEqual(await fs.readFile(path.join(directory, 'en/assets/shared photo.png'), 'utf8'), 'same image');
      } finally {
        await fs.remove(directory);
      }
    });

    it('cleans up shared assets in every language after rewriting all language URLs', async function() {
      for (var order of [['en', 'es', 'fr'], ['fr', 'es', 'en']]) {
        var directory = await fs.mkdtemp(path.join(os.tmpdir(), 'adapt-shared-languages-test-'));
        var versions = order.map(function(code) {
          return { json: { config: { _defaultLanguage: code }, course: {
            image: 'course/' + code + '/assets/shared.png'
          } } };
        });
        try {
          for (var code of order) {
            await fs.outputFile(path.join(directory, code, 'assets/shared.png'), 'identical image');
            await fs.outputJson(path.join(directory, code, 'assets.json'), { 'shared.png': { title: 'Image' } });
          }
          await multilingual.shareEnglishAssets(versions, directory);
          for (var item of versions) {
            var language = item.json.config._defaultLanguage;
            assert.strictEqual(item.json.course.image, 'course/en/assets/shared.png');
            assert.strictEqual(await fs.pathExists(path.join(directory, language, 'assets/shared.png')), language === 'en');
            var metadata = await fs.readJson(path.join(directory, language, 'assets.json'));
            assert.strictEqual(Boolean(metadata['shared.png']), language === 'en');
          }
        } finally {
          await fs.remove(directory);
        }
      }
    });

    it('does not share assets when English is not selected', async function() {
      var versions = [{ json: { config: { _defaultLanguage: 'fr' } } },
        { json: { config: { _defaultLanguage: 'de' } } }];
      await multilingual.shareEnglishAssets(versions, '/nonexistent');
    });

    it('surfaces errors reading the English assets instead of producing an incomplete package', async function() {
      var versions = [{ json: { config: { _defaultLanguage: 'en' } } },
        { json: { config: { _defaultLanguage: 'fr' } } }];
      await assert.rejects(multilingual.shareEnglishAssets(versions, '/nonexistent'), /ENOENT/);
    });

    it('writes shared English asset URLs and bytes into the published ZIP', async function() {
      var temp = await fs.mkdtemp(path.join(os.tmpdir(), 'adapt-shared-zip-test-'));
      var file = path.join(__dirname, '../plugins/output/adapt/publish.js');
      var nativeRequire = createRequire(file), module = { exports: {} };
      var versions = [version(FIRST, 'fr'), version(SECOND, 'en'), version(THIRD, 'es')];
      var dependencies = {
        '../../../lib/configuration': { tempDir: temp, getConfig: function() { return 'master'; } },
        '../../../lib/installHelpers': { getInstalledFrameworkVersion: function(callback) { callback(null, '5.0.0'); } },
        '../../../lib/logger': { log: function() {} },
        '../../../': function() { return { emit: function() {} }; },
        './outputHelpers': { validateCourse: function(data, callback) { callback(null, true); } },
        '../../../lib/usermanager': { getCurrentUser: function() { return { _id: 'user', tenant: { _id: 'tenant' } }; } },
        'child_process': { execFile: function(command, args, options, callback) { callback(null, 'built', ''); } }
      };
      vm.runInNewContext(fs.readFileSync(file, 'utf8'), {
        module: module, process: process, require: function(name) { return dependencies[name] || nativeRequire(name); }
      }, { filename: file });
      var plugin = {
        getCourseJSON: function(tenant, id, callback) { callback(null, versions.find(function(item) { return item.id === id; }).json); },
        applyTheme: function(tenant, id, json, folder, callback) { callback(null, 'theme'); },
        writeCustomStyle: function(tenant, id, folder, callback) { callback(); },
        sanitizeCourseJSON: function(mode, json, callback) {
          json.course = json.course[0]; json.config = json.config[0];
          json.config.build = { includes: [] };
          json.contentobject = []; json.article = []; json.block = []; json.component = [];
          callback(null, json);
        },
        buildFlagExists: function(file, callback) { callback(null, false); },
        applyMenu: function(tenant, id, json, folder, callback) { callback(null, 'menu'); },
        writeCourseAssets: function(tenant, id, folder, assets, json, callback) {
          var name = id === SECOND ? 'original.png' : 'translated.png';
          json.course.body = 'course/' + json.config._defaultLanguage + '/assets/' + name;
          fs.outputFile(path.join(assets, name), 'identical bytes')
            .then(function() { return fs.outputJson(path.join(folder, 'assets.json'), { [name]: { title: name } }); })
            .then(function() { callback(null, json); }, callback);
        },
        writeCourseJSON: OutputPlugin.prototype.writeCourseJSON,
        clearBuildFlag: function(file, callback) { callback(); },
        removeBuildIncludes: function(file, callback) { callback(); }
      };
      try {
        var result = await new Promise(function(resolve, reject) {
          module.exports.call(plugin, FIRST, 'PUBLISH', null, null, function(error, data) {
            if (error) reject(error); else resolve(data);
          }, { multilingual: versions.map(function(item) {
            return { id: item.id, language: item.language, direction: item.direction };
          }), workId: 'd'.repeat(32) });
        });
        var entries = await new Promise(function(resolve, reject) {
          require('yauzl').open(result.filename, { lazyEntries: true }, function(error, zip) {
            if (error) return reject(error);
            var files = {};
            zip.on('error', reject);
            zip.on('end', function() { resolve(files); });
            zip.on('entry', function(entry) {
              if (/\/$/.test(entry.fileName)) return zip.readEntry();
              zip.openReadStream(entry, function(err, stream) {
                if (err) return reject(err);
                var chunks = [];
                stream.on('error', reject);
                stream.on('data', function(chunk) { chunks.push(chunk); });
                stream.on('end', function() { files[entry.fileName] = Buffer.concat(chunks).toString(); zip.readEntry(); });
              });
            });
            zip.readEntry();
          });
        });
        assert.strictEqual(JSON.parse(entries['course/fr/course.json']).body, 'course/en/assets/original.png');
        assert.strictEqual(JSON.parse(entries['course/es/course.json']).body, 'course/en/assets/original.png');
        assert.strictEqual(entries['course/en/assets/original.png'], 'identical bytes');
        assert.strictEqual(entries['course/fr/assets/translated.png'], undefined);
        assert.strictEqual(entries['course/es/assets/translated.png'], undefined);
      } finally {
        await fs.remove(temp);
      }
    });
  });

  it('rejects duplicate or invalid language codes and changed selection details', function() {
    assert.throws(function() { multilingual.prepare([version(FIRST, 'en'), version(SECOND, 'EN')]); }, /same language/);
    assert.throws(function() { multilingual.prepare([version(FIRST, 'en'), version(SECOND, '../fr')]); }, /invalid language/);
    var changed = version(SECOND, 'fr'); changed.language = 'de';
    assert.throws(function() { multilingual.prepare([version(FIRST, 'en'), changed]); }, /has changed/);
    changed = version(SECOND, 'fr'); changed.direction = 'rtl';
    assert.throws(function() { multilingual.prepare([version(FIRST, 'en'), changed]); }, /has changed/);
  });

  it('rejects duplicate or unverifiable courses', function() {
    assert.throws(function() { multilingual.prepare([version(FIRST, 'en')]); }, /at least two/);
    assert.throws(function() { multilingual.prepare([version(FIRST, 'en'), version(FIRST, 'fr')]); }, /more than once/);
    var wrong = version(SECOND, 'fr'); wrong.json.course[0]._id = FIRST;
    assert.throws(function() { multilingual.prepare([version(FIRST, 'en'), wrong]); }, /could not be verified/);
  });

  it('rejects conflicting shared settings instead of dropping a version’s settings', function() {
    var a = version(FIRST, 'en'), b = version(SECOND, 'fr');
    b.json.config[0]._spoor._reporting._scormVersion = '2004';
    assert.throws(function() { multilingual.prepare([a, b]); }, /incompatible configuration/);
    b = version(SECOND, 'fr'); b.json.course[0].themeVariables.color = 'red';
    assert.throws(function() { multilingual.prepare([a, b]); }, /incompatible configuration/);
    b = version(SECOND, 'fr'); b.json.course[0].customStyle = '.y {}';
    assert.throws(function() { multilingual.prepare([a, b]); }, /incompatible configuration/);
    b = version(SECOND, 'fr'); b.json.config[0]._enabledExtensions.example.setting = true;
    assert.throws(function() { multilingual.prepare([a, b]); }, /incompatible plugin/);
    a.json.config[0].image = 'course/assets/logo.png';
    b = version(SECOND, 'fr'); b.json.config[0].image = a.json.config[0].image;
    assert.throws(function() { multilingual.prepare([a, b]); }, /cannot be localised safely/);
  });

  it('writes all language folders while retaining the combined shared configuration', async function() {
    var directory = await fs.mkdtemp(path.join(os.tmpdir(), 'adapt-multilingual-test-'));
    var configs = multilingual.prepare([version(FIRST, 'en'), version(SECOND, 'fr')]);
    configs.forEach(function(item) {
      item.json.course = item.json.course[0];
      item.json.config = item.json.config[0];
      item.json.contentobject = [];
      item.json.article = [];
      item.json.block = [];
      item.json.component = [];
    });
    try {
      await new Promise(function(resolve, reject) {
        multilingual.writeCourseJSON(new OutputPlugin(), configs, directory, function(error) {
          if (error) reject(error); else resolve();
        });
      });
      var config = await fs.readJson(path.join(directory, 'config.json'));
      assert.strictEqual(config._defaultLanguage, 'en');
      assert.deepStrictEqual(config._languagePicker._languages.map(function(item) { return item._language; }), ['en', 'fr']);
      assert.strictEqual((await fs.readJson(path.join(directory, 'en', 'course.json')))._id, FIRST);
      assert.strictEqual((await fs.readJson(path.join(directory, 'fr', 'course.json')))._id, SECOND);
      assert.strictEqual(await fs.pathExists(path.join(directory, 'fr', 'config.json')), false);
    } finally {
      await fs.remove(directory);
    }
  });

  it('rejects duplicate output folders before writing anything', async function() {
    var writes = 0;
    await new Promise(function(resolve) {
      multilingual.writeCourseJSON({ writeCourseJSON: function() { writes++; } },
        [{ json: { config: { _defaultLanguage: 'en' } } }, { json: { config: { _defaultLanguage: 'EN' } } }],
        'unused', function(error) {
          assert(error);
          assert.strictEqual(writes, 0);
          resolve();
        });
    });
  });
});

describe('course asset output', function() {
  it('waits for the destination stream to finish and surfaces destination errors', async function() {
    var directory = await fs.mkdtemp(path.join(os.tmpdir(), 'adapt-assets-test-'));
    var original = { getDatabase: database.getDatabase, retrieveAsset: assetmanager.retrieveAsset,
      getStorage: filestorage.getStorage, createWriteStream: fs.createWriteStream };
    var read, write, started;
    database.getDatabase = function(callback) {
      callback(null, { retrieve: function(type, query, options, done) { done(null, ['asset']); } });
    };
    assetmanager.retrieveAsset = function(query, callback) {
      callback(null, [{ filename: 'asset[1].png', path: 'asset.png', repository: 'repo' }]);
    };
    filestorage.getStorage = function(repository, callback) {
      callback(null, { createReadStream: function(file, done) {
        read = new EventEmitter(); read.destroy = function() {};
        read.pipe = function() { started(); };
        done(read);
      } });
    };
    fs.createWriteStream = function() {
      write = new EventEmitter(); write.destroy = function() {};
      return write;
    };
    function run() {
      var ready = new Promise(function(resolve) { started = resolve; });
      var json = { config: { _defaultLanguage: 'en' }, course: { body: 'course/assets/asset[1].png course/assets/asset1.png' },
        contentobject: [], article: [], block: [], component: [] };
      var result = new Promise(function(resolve, reject) {
        new OutputPlugin().writeCourseAssets('tenant', FIRST, directory, path.join(directory, 'assets'), json,
          function(error, modified) { if (error) reject(error); else resolve(modified); });
      });

      return { ready: ready, result: result };
    }
    try {
      var pending = run(), settled = false;
      pending.result.then(function() { settled = true; });
      await pending.ready;
      read.emit('end');
      await new Promise(function(resolve) { setImmediate(resolve); });
      assert.strictEqual(settled, false);
      write.emit('finish');
      var modified = await pending.result;
      assert.strictEqual(modified.course.body, 'course/en/assets/asset%5B1%5D.png course/assets/asset1.png');

      pending = run();
      await pending.ready;
      var failure = new Error('disk full');
      write.emit('error', failure);
      await assert.rejects(pending.result, /disk full/);
    } finally {
      database.getDatabase = original.getDatabase;
      assetmanager.retrieveAsset = original.retrieveAsset;
      filestorage.getStorage = original.getStorage;
      fs.createWriteStream = original.createWriteStream;
      await fs.remove(directory);
    }
  });
});

describe('isolated source export', function() {
  it('keeps concurrent jobs separate and includes plugins required by every language', async function() {
    var temp = await fs.mkdtemp(path.join(os.tmpdir(), 'adapt-export-test-'));
    var root = path.join(temp, 'master', 'adapt_framework');
    var filename = path.join(__dirname, '../plugins/output/adapt/export.js');
    var nativeRequire = createRequire(filename), module = { exports: {} };
    var calls = [];
    var dependencies = {
      '../../../lib/configuration': { tempDir: temp, getConfig: function() { return 'master'; } },
      '../../../lib/usermanager': { getCurrentUser: function() { return { _id: 'user', tenant: { _id: 'tenant' } }; } },
      '../../../lib/logger': { log: function() {} },
      '../../../lib/contentmanager': { ContentManager: function() {
        this.getContentPlugin = function(type, callback) {
          callback(null, { retrieve: function(query, options, done) { done(null, [{ _theme: 'theme' }]); } });
        };
      } }
    };
    vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
      module: module, require: function(name) { return dependencies[name] || nativeRequire(name); }
    }, { filename: filename });
    var plugin = {
      publish: function(id, mode, req, res, callback, options) {
        calls.push(options);
        var folder = path.join(root, 'courses', 'tenant', 'multilingual-' + options.workId, 'build', 'course');
        fs.outputJson(path.join(folder, 'config.json'), { _defaultLanguage: 'en' })
          .then(function() { return fs.outputJson(path.join(folder, 'en', 'course.json'), { id: id }); })
          .then(function() { return fs.outputJson(path.join(folder, 'fr', 'course.json'),
            { id: id + '-fr', image: 'course/en/assets/shared.png' }); })
          .then(function() { return fs.outputFile(path.join(folder, 'en', 'assets', 'shared.png'), 'shared'); })
          .then(function() { callback(null, { includes: ['adapt-contrib-languagePicker', 'multilingual-' + options.workId] }); }, callback);
      },
      generateIncludesForCourse: function(id, callback) { callback(null, ['theme', 'menu']); },
      getCourseJSON: function(tenant, id, callback) { callback(null, { course: [{}], config: [{ _theme: 'theme' }] }); },
      writeCustomStyle: function(tenant, id, folder, callback) { callback(); }
    };
    async function entries(file) {
      return new Promise(function(resolve, reject) {
        require('yauzl').open(file, { lazyEntries: true }, function(error, zip) {
          if (error) return reject(error);
          var result = [];
          zip.on('entry', function(entry) { result.push(entry.fileName); zip.readEntry(); });
          zip.on('error', reject);
          zip.on('end', function() { resolve(result); });
          zip.readEntry();
        });
      });
    }
    try {
      await fs.outputFile(path.join(root, 'src', 'theme', 'theme', 'bower.json'), '{}');
      await fs.outputFile(path.join(root, 'src', 'menu', 'menu', 'bower.json'), '{}');
      await fs.outputFile(path.join(root, 'src', 'extensions', 'adapt-contrib-languagePicker', 'bower.json'), '{}');
      await fs.outputFile(path.join(root, 'src', 'extensions', 'unrelated', 'bower.json'), '{}');
      await fs.outputFile(path.join(root, 'package.json'), '{}');
      function run(id, workId) {
        return new Promise(function(resolve, reject) {
          module.exports.call(plugin, id, null, null, function(error, result) {
            if (error) reject(error); else resolve(result);
          }, { workId: workId, multilingual: [{ id: id }] });
        });
      }
      var outputs = await Promise.all([run(FIRST, 'a'.repeat(32)), run(SECOND, 'b'.repeat(32))]);
      assert.notStrictEqual(outputs[0].filename, outputs[1].filename);
      assert.notStrictEqual(calls[0].workId, calls[1].workId);
      for (var output of outputs) {
        var names = await entries(output.filename);
        assert(names.includes('src/course/en/course.json'));
        assert(names.includes('src/course/fr/course.json'));
        assert(names.includes('src/course/en/assets/shared.png'));
        assert(!names.includes('src/course/fr/assets/shared.png'));
        assert(names.includes('src/extensions/adapt-contrib-languagePicker/bower.json'));
        assert(!names.includes('src/extensions/unrelated/bower.json'));
        assert.strictEqual(await fs.pathExists(path.join(path.dirname(output.filename), 'export')), false);
      }
    } finally {
      await fs.remove(temp);
    }
  });
});
