var assert = require('assert');
var fs = require('fs');
var os = require('os');
var path = require('path');
var storeModule = require('../lib/translationCredentialStore');

describe('encrypted translation credential store', function() {
  var temp, directory, store;
  var secret = 'synthetic-test-key';
  var credentials = { key: secret, endpoint: 'https://test.cognitiveservices.azure.com/', region: 'westus' };
  beforeEach(function() {
    temp = fs.mkdtempSync(path.join(os.tmpdir(), 'adapt-translation-test-'));
    directory = path.join(temp, 'credentials');
    store = storeModule.createStore({ directory: directory, key: 'a'.repeat(64) });
  });
  afterEach(function() { fs.rmSync(temp, { recursive: true, force: true }); });

  it('encrypts credentials in private files and lists only tenant client names', async function() {
    await store.save('tenant1', 'client1', credentials);
    await store.save('tenant2', 'client2', credentials);
    var file = path.join(directory, 'tenant1', 'client1.json');
    var disk = fs.readFileSync(file, 'utf8');
    assert(!disk.includes(secret));
    assert(!disk.includes(credentials.endpoint));
    assert.strictEqual(fs.statSync(directory).mode & 0o777, 0o700);
    assert.strictEqual(fs.statSync(file).mode & 0o777, 0o600);
    assert.deepStrictEqual(await store.list('tenant1'), ['client1']);
    assert.deepStrictEqual(await store.load('tenant1', 'client1'), {
      key: secret, endpoint: 'https://test.cognitiveservices.azure.com', region: 'westus'
    });
    await assert.rejects(store.load('tenant2', 'client1'), /ENOENT/);
    await store.save('tenant1', 'client1', Object.assign({}, credentials, { key: 'replacement-key' }));
    assert.strictEqual((await store.load('tenant1', 'client1')).key, 'replacement-key');
    await assert.rejects(store.save('tenant1', 'client1', credentials, { createOnly: true }), function(error) {
      return error.code === 'EEXIST';
    });
    assert.strictEqual((await store.load('tenant1', 'client1')).key, 'replacement-key');
  });

  it('imports only the requested client from the example environment format', function() {
    var parseClient = require('../scripts/import-translation-credentials').parseClient;
    var env = ['AZURE_CLIENT_KEY="synthetic-key"', 'AZURE_CLIENT_ENDPOINT=https://test.cognitiveservices.azure.com',
      'AZURE_CLIENT_LOCATION=westus # comment', 'AZURE_OTHER_KEY=ignored'].join('\n');
    assert.deepStrictEqual(parseClient(env, 'client'), {
      key: 'synthetic-key', endpoint: 'https://test.cognitiveservices.azure.com', region: 'westus'
    });
    assert.throws(function() { parseClient(env + '\nAZURE_CLIENT_KEY=another', 'client'); }, /duplicate/);
    assert.throws(function() { parseClient(env, 'other'); }, /missing/);
  });

  it('rejects tampering, swapping clients and incorrect encryption keys', async function() {
    await store.save('tenant', 'first', credentials);
    var first = path.join(directory, 'tenant', 'first.json');
    var second = path.join(directory, 'tenant', 'second.json');
    fs.copyFileSync(first, second);
    await assert.rejects(store.load('tenant', 'second'), /authenticated or decrypted/);
    await store.save('other-tenant', 'first', credentials);
    fs.copyFileSync(first, path.join(directory, 'other-tenant', 'first.json'));
    await assert.rejects(store.load('other-tenant', 'first'), /authenticated or decrypted/);
    var wrong = storeModule.createStore({ directory: directory, key: 'b'.repeat(64) });
    await assert.rejects(wrong.load('tenant', 'first'), /authenticated or decrypted/);
    var data = JSON.parse(fs.readFileSync(first, 'utf8'));
    data.ciphertext = Buffer.from('tampered').toString('base64');
    fs.writeFileSync(first, JSON.stringify(data));
    await assert.rejects(store.load('tenant', 'first'), /authenticated or decrypted/);
  });

  it('encrypts named client glossaries and authenticates their tenant, client and name', async function() {
    var config = { url: 'https://storage123.blob.core.windows.net/glossaries/fr.csv?sig=synthetic-secret',
      sourceLanguage: 'en', targetLanguage: 'fr' };
    await store.save('tenant', 'client', credentials);
    await store.save('tenant', 'other', credentials);
    await store.saveGlossary('tenant', 'client', 'french', config, { createOnly: true });
    var file = path.join(directory, 'tenant', 'glossaries', 'client', 'french.json');
    assert(!fs.readFileSync(file, 'utf8').includes('synthetic-secret'));
    assert.strictEqual(fs.statSync(file).mode & 0o777, 0o600);
    assert.deepStrictEqual(await store.listGlossaries('tenant', 'client'), [
      { name: 'french', sourceLanguage: 'en', targetLanguage: 'fr' }
    ]);
    assert.deepStrictEqual(await store.loadGlossary('tenant', 'client', 'french'), config);
    await assert.rejects(store.saveGlossary('tenant', 'client', 'french', config, { createOnly: true }),
      function(error) { return error.code === 'EEXIST'; });
    await store.listGlossaries('tenant', 'other');
    fs.copyFileSync(file, path.join(directory, 'tenant', 'glossaries', 'other', 'french.json'));
    await assert.rejects(store.loadGlossary('tenant', 'other', 'french'), /authenticated or decrypted/);
    fs.copyFileSync(file, path.join(directory, 'tenant', 'glossaries', 'client', 'another.json'));
    await assert.rejects(store.loadGlossary('tenant', 'client', 'another'), /authenticated or decrypted/);
  });

  it('rejects invalid keys, paths, credentials and non-Azure endpoints', async function() {
    assert.throws(function() { storeModule.createStore({ directory: directory, key: 'short' }); }, /32-byte/);
    await assert.rejects(store.save('../tenant', 'client', credentials), /identifier/);
    await assert.rejects(store.save('tenant', '../client', credentials), /identifier/);
    for (var endpoint of ['http://test.cognitiveservices.azure.com', 'https://evil.example',
      'https://test.cognitiveservices.azure.com.evil.example', 'https://user@test.cognitiveservices.azure.com',
      'https://test.cognitiveservices.azure.com/translate', 'https://test.cognitiveservices.azure.com/?token=x']) {
      await assert.rejects(store.save('tenant', 'client', Object.assign({}, credentials, { endpoint: endpoint })), /endpoint/);
    }
    await assert.rejects(store.save('tenant', 'client', Object.assign({}, credentials, { region: 'bad\nregion' })), /region/);
  });

  it('rejects insecure directories and symlinked credential files', async function() {
    await store.save('tenant', 'client', credentials);
    fs.chmodSync(path.join(directory, 'tenant'), 0o755);
    await assert.rejects(store.load('tenant', 'client'), /directory must be private/);
    fs.chmodSync(path.join(directory, 'tenant'), 0o700);
    fs.symlinkSync('client.json', path.join(directory, 'tenant', 'link.json'));
    await assert.rejects(store.load('tenant', 'link'));
    assert.deepStrictEqual(await store.list('tenant'), ['client']);
  });
});
