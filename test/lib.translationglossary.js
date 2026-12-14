var assert = require('assert');
var fs = require('fs');
var path = require('path');
var glossary = require('../lib/translationGlossary');

function collection() {
  var records = new Map();
  function matches(record, query) {
    return record && Object.keys(query).every(function(key) { return record[key] === query[key]; });
  }
  function copy(value) { return JSON.parse(JSON.stringify(value)); }
  return {
    find: function(query) {
      return { toArray: async function() {
        return Array.from(records.values()).filter(function(doc) { return matches(doc, query); }).map(copy);
      } };
    },
    findOne: async function(query) {
      var doc = records.get(query._id);
      return matches(doc, query) ? copy(doc) : null;
    },
    insertOne: async function(doc) {
      if (records.has(doc._id)) throw Object.assign(new Error('duplicate'), { code: 11000 });
      records.set(doc._id, copy(doc));
    },
    replaceOne: async function(query, doc) {
      if (!matches(records.get(query._id), query)) return { matchedCount: 0 };
      records.set(doc._id, copy(doc));
      return { matchedCount: 1 };
    },
    deleteOne: async function(query) {
      if (!matches(records.get(query._id), query)) return { deletedCount: 0 };
      records.delete(query._id);
      return { deletedCount: 1 };
    }
  };
}

describe('database translation glossaries', function() {
  it('provides an importable template demonstrating both capitalization settings', function() {
    var file = path.join(__dirname, '../frontend/src/modules/editor/global/assets/translation-glossary-template.csv');
    var bytes = fs.readFileSync(file);
    assert(bytes.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf])));
    var terms = glossary.parseUpload(bytes.toString('base64'));
    assert.strictEqual(terms.length, 2);
    assert.strictEqual(terms[0].keepCapitalization, false);
    assert.strictEqual(terms[1].keepCapitalization, true);
  });

  it('displays the UTF-8 saving instructions beside the template link', function() {
    var template = fs.readFileSync(path.join(__dirname,
      '../frontend/src/modules/editor/global/templates/editorAITranslation.hbs'), 'utf8');
    ['en', 'es'].forEach(function(language) {
      var handlebars = require('handlebars').create();
      var translations = JSON.parse(fs.readFileSync(path.join(__dirname, '../routes/lang', language + '.json'), 'utf8'));
      handlebars.registerHelper('t', function(key) { return translations[key] || key; });
      var html = handlebars.compile(template)({});
      assert(html.includes('translation-glossary-template.csv'));
      assert(html.includes(translations['app.aiglossarytemplatehint']));
      assert(translations['app.aiglossarytemplatehint'].includes('UTF-8'));
    });
  });

  it('displays glossary save feedback beside the save controls', function() {
    var template = fs.readFileSync(path.join(__dirname,
      '../frontend/src/modules/editor/global/templates/editorAITranslation.hbs'), 'utf8');
    assert(/ai-glossary-save[\s\S]*?ai-glossary-status/.test(template));
  });

  it('parses CSV with optional capitalization settings and rejects malformed terms', function() {
    assert.deepStrictEqual(glossary.parse('\ufeffsource,target\r\n"hello, friend","bonjour, ami"\r\n'), [
      { source: 'hello, friend', target: 'bonjour, ami', keepCapitalization: true }
    ]);
    assert.deepStrictEqual(glossary.parse('source,target,keep_capitalization\ncat,Chat,false\ndog,Chien,TRUE'), [
      { source: 'cat', target: 'Chat', keepCapitalization: false },
      { source: 'dog', target: 'Chien', keepCapitalization: true }
    ]);
    ['source,target\nfoo,', 'source,target\nfoo,"broken', 'source,target\nfoo,bar,extra',
      'source,target\ncat,chat\nCAT,autre', 'source,target\nfoo,{{name}}',
      'source,target\nfoo,<script>', 'source,target\nfoo,&amp;', 'wrong,target\nfoo,bar',
      'source,target,keep_capitalization\nfoo,bar,maybe'].forEach(function(text) {
      assert.throws(function() { glossary.parse(text); });
    });
    assert.throws(function() { glossary.parse('x'.repeat(2 * 1024 * 1024 + 1)); }, /2 MB/);
    assert.throws(function() { glossary.parseUpload(Buffer.from([0xff]).toString('base64')); }, /UTF-8/);
    assert.throws(function() { glossary.parseUpload('!invalid'); }, /valid UTF-8/);
    assert.deepStrictEqual(glossary.parseUpload(Buffer.from('source,target\ncat,chat').toString('base64')),
      [{ source: 'cat', target: 'chat', keepCapitalization: true }]);
  });

  it('isolates tenants and clients and prevents concurrent edits or deletion of a replacement', async function() {
    var db = collection(), store = glossary.createStore(db, 'tenant'), other = glossary.createStore(db, 'other');
    var config = { sourceLanguage: 'en', targetLanguage: 'fr', terms: glossary.parse('source,target\ncat,Chat') };
    var saved = await store.save('client', 'french', config, null);
    assert.deepStrictEqual(await store.list('client'), [{ name: 'french', sourceLanguage: 'en', targetLanguage: 'fr' }]);
    assert.deepStrictEqual(await store.list('other'), []);
    assert.deepStrictEqual(await other.list('client'), []);
    await assert.rejects(other.load('client', 'french'), function(error) { return error.statusCode === 404; });
    await assert.rejects(store.save('client', 'french', config, null), function(error) { return error.statusCode === 409; });
    var updated = await store.save('client', 'french', Object.assign({}, config, { terms: [] }), saved.revision);
    await assert.rejects(store.save('client', 'french', config, saved.revision), function(error) { return error.statusCode === 409; });
    await assert.rejects(store.remove('client', 'french', saved.revision), function(error) { return error.statusCode === 409; });
    await store.remove('client', 'french', updated.revision);
    var recreated = await store.save('client', 'french', config, null);
    await assert.rejects(store.remove('client', 'french', updated.revision), function(error) { return error.statusCode === 409; });
    assert.notStrictEqual(recreated.revision, saved.revision);
    assert.deepStrictEqual((await store.load('client', 'french')).terms, config.terms);
  });

  it('accepts a 2 MB CSV upload and rejects a larger one', function() {
    var prefix = 'source,target\ncat,chat';
    var csv = prefix + ' '.repeat(2 * 1024 * 1024 - Buffer.byteLength(prefix));
    assert.strictEqual(glossary.parseUpload(Buffer.from(csv).toString('base64'))[0].target, 'chat');
    assert.throws(function() { glossary.parseUpload(Buffer.from(csv + ' ').toString('base64')); }, /2 MB/);
  });

  it('keeps the loaded glossary snapshot usable after terms are changed or deleted', async function() {
    var store = glossary.createStore(collection(), 'tenant');
    var config = { sourceLanguage: 'en', targetLanguage: 'fr', terms: glossary.parse('source,target\ncat,chat') };
    var saved = await store.save('client', 'french', config, null);
    var snapshot = await store.load('client', 'french');
    var changed = await store.save('client', 'french', Object.assign({}, config, {
      terms: glossary.parse('source,target\ncat,minou')
    }), saved.revision);
    await store.remove('client', 'french', changed.revision);
    assert.strictEqual(glossary.target(snapshot.terms[0], 'cat', 'en', 'fr'), 'chat');
  });

  it('validates database terms and matches initial case using source and target locales', function() {
    var config = { sourceLanguage: 'en', targetLanguage: 'fr', terms: [
      { source: 'apple', target: 'Pomme', keepCapitalization: false },
      { source: 'brand', target: 'MyBrand', keepCapitalization: true }
    ] };
    var result = glossary.validateConfig(config);
    assert.strictEqual(glossary.target(result.terms[0], 'apple', 'en', 'fr'), 'pomme');
    assert.strictEqual(glossary.target(result.terms[0], 'Apple', 'en', 'fr'), 'Pomme');
    assert.strictEqual(glossary.target(result.terms[1], 'brand', 'en', 'fr'), 'MyBrand');
    assert.strictEqual(glossary.target({ target: 'İstanbul', keepCapitalization: false }, 'city', 'en', 'tr'), 'istanbul');
    assert.throws(function() {
      glossary.validateConfig(Object.assign({}, config, { terms: [{ source: 'x', target: 'y' }] }));
    }, /capitalization/);
  });
});
