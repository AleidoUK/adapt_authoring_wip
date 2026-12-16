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

  it('encrypts and validates optional Azure document translation storage credentials', async function() {
    var source = 'https://storage.blob.core.windows.net/translator-input?sv=2024-01-01&se=2035-01-01T00%3A00%3A00Z&sp=rcwdl&sig=source';
    var target = 'https://storage.blob.core.windows.net/translator-output?sv=2024-01-01&se=2035-01-01T00%3A00%3A00Z&sp=rcwdl&sig=target';
    var config = Object.assign({}, credentials, {
      documentStorage: { sourceContainerSas: source, targetContainerSas: target }
    });
    await store.save('tenant', 'client', config);
    var file = path.join(directory, 'tenant', 'client.json');
    var disk = fs.readFileSync(file, 'utf8');
    assert(!disk.includes(source));
    assert(!disk.includes(target));
    assert.deepStrictEqual((await store.load('tenant', 'client')).documentStorage, {
      sourceContainerSas: source,
      targetContainerSas: target
    });
    await assert.rejects(store.save('tenant', 'client', Object.assign({}, credentials, {
      documentStorage: { sourceContainerSas: source, targetContainerSas: 'https://evil.example/?sig=x' }
    })), /SAS URL/);
    await assert.rejects(store.save('tenant', 'client', Object.assign({}, credentials, {
      documentStorage: { sourceContainerSas: source.replace('sp=rcwdl', 'sp=rw'), targetContainerSas: target }
    })), /input Azure Storage SAS URL is missing required permissions/);
    await assert.rejects(store.save('tenant', 'client', Object.assign({}, credentials, {
      documentStorage: { sourceContainerSas: source, targetContainerSas: target.replace('sp=rcwdl', 'sp=rw') }
    })), /output Azure Storage SAS URL is missing required permissions/);
    await assert.rejects(store.save('tenant', 'client', Object.assign({}, credentials, {
      documentStorage: { sourceContainerSas: 'sv=2024-01-01&sig=test', targetContainerSas: target }
    })), /full container URL, not just the SAS token/);
    await assert.rejects(store.save('tenant', 'client', Object.assign({}, credentials, {
      documentStorage: { sourceContainerSas: source, targetContainerSas: source }
    })), /separate input and output/);
  });

  it('keeps text credentials loadable after document SAS expiry and disables document storage', async function() {
    var now = Date.now;
    var expiry = encodeURIComponent(new Date(now() + 60 * 60 * 1000).toISOString());
    var documentStorage = {
      sourceContainerSas: 'https://storage.blob.core.windows.net/input?sv=2024-01-01&se=' + expiry + '&sp=rcwdl&sig=source',
      targetContainerSas: 'https://storage.blob.core.windows.net/output?sv=2024-01-01&se=' + expiry + '&sp=rcwdl&sig=target'
    };
    await store.save('tenant', 'client', Object.assign({}, credentials, { documentStorage: documentStorage }));
    try {
      Date.now = function() { return now() + 2 * 60 * 60 * 1000; };
      var loaded = await store.load('tenant', 'client');
      assert.strictEqual(loaded.key, secret);
      assert.strictEqual(storeModule.hasUsableDocumentStorage(loaded.documentStorage), false);
      assert.throws(function() {
        storeModule.validate(Object.assign({}, credentials, { documentStorage: loaded.documentStorage }));
      }, /input Azure Storage SAS URL must have an expiry at least 10 minutes/);
    } finally {
      Date.now = now;
    }
  });

  it('updates only storage credentials for an existing client and keeps them encrypted', async function() {
    var storage = {
      sourceContainerSas: 'https://storage.blob.core.windows.net/input?sv=2024-01-01&se=2035-01-01T00%3A00%3A00Z&sp=rcwdl&sig=source',
      targetContainerSas: 'https://storage.blob.core.windows.net/output?sv=2024-01-01&se=2035-01-01T00%3A00%3A00Z&sp=rcwdl&sig=target'
    };
    await assert.rejects(store.updateDocumentStorage('tenant', 'missing', storage), /ENOENT/);
    await store.save('tenant', 'client', credentials);
    await store.updateDocumentStorage('tenant', 'client', storage);
    var loaded = await store.load('tenant', 'client');
    assert.strictEqual(loaded.key, credentials.key);
    assert.strictEqual(loaded.endpoint, 'https://test.cognitiveservices.azure.com');
    assert.strictEqual(loaded.region, credentials.region);
    assert.deepStrictEqual(loaded.documentStorage, storage);
    var disk = fs.readFileSync(path.join(directory, 'tenant', 'client.json'), 'utf8');
    assert(!disk.includes(storage.sourceContainerSas));
    assert(!disk.includes(storage.targetContainerSas));
    await assert.rejects(store.updateDocumentStorage('tenant', 'client', {
      sourceContainerSas: storage.sourceContainerSas, targetContainerSas: storage.sourceContainerSas
    }), /separate input and output/);
    assert.deepStrictEqual((await store.load('tenant', 'client')).documentStorage, storage);
  });

  it('rejects concurrent credential updates while a client write is locked', async function() {
    await store.save('tenant', 'client', credentials);
    var lock = path.join(directory, 'tenant', '.client.lock');
    fs.writeFileSync(lock, '', { mode: 0o600 });
    await assert.rejects(store.save('tenant', 'client', credentials), function(error) {
      return error.statusCode === 409;
    });
    await assert.rejects(store.updateDocumentStorage('tenant', 'client', {}), function(error) {
      return error.statusCode === 409;
    });
    assert.strictEqual((await store.load('tenant', 'client')).key, secret);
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
