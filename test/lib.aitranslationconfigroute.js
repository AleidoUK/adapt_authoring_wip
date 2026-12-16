var assert = require('assert');
var fs = require('fs');
var path = require('path');
var vm = require('vm');
var express = require('express');
var request = require('supertest');
var createRequire = require('module').createRequire;
var realStore = require('../lib/translationCredentialStore');
var glossary = require('../lib/translationGlossary');

function harness() {
  var h = { user: { _id: 'user', tenant: { _id: 'tenant' } }, enabled: true, allowed: true,
    readAllowed: true, courseAllowed: true, admin: true, clients: [], saves: [], translations: [],
    glossaries: [], glossarySaves: [], utilityTranslations: [], documentTranslations: [], documentConfigured: false };
  h.jobs = {
    start: async function(course, owner, language) {
      if (h.job && h.job.status === 'running') throw Object.assign(new Error('Already running'), { statusCode: 409 });
      h.job = { jobId: 'a'.repeat(32), ownerId: owner, status: 'running', phase: 'preparing',
        targetLanguage: language, stale: false };
      return h.job;
    },
    get: async function() { return h.job || null; },
    heartbeat: async function() {},
    progress: async function(course, id, phase, completed, total) {
      h.job.phase = phase; h.job.completedBatches = completed; h.job.totalBatches = total;
    },
    created: async function(course, id, copyId) { h.job.copyId = copyId; },
    complete: async function(course, id, copyId) { h.job.status = 'completed'; h.job.copyId = copyId; },
    fail: async function(course, id, message, copyId) {
      h.job.status = 'failed'; h.job.message = message; h.job.copyId = copyId;
    },
    recover: async function(course, id) {
      if (!h.job || h.job.jobId !== id || !h.job.stale) throw Object.assign(new Error('Not stale'), { statusCode: 409 });
      h.job.status = 'interrupted'; h.job.stale = false;
    }
  };
  function PermissionError() { this.message = 'Access denied'; }
  PermissionError.prototype = Object.create(Error.prototype);
  var plugin = {
    retrieve: function(query, options, callback) {
      callback(h.courseAllowed ? null : new PermissionError(), h.courseAllowed ? [{ _id: 'course' }] : null);
    },
    translateWithAzure: function(options, callback) {
      h.translations.push(options);
      if (h.checkDomain) {
        setTimeout(function() {
          h.domainUser = process.domain && process.domain.session.passport.user;
          callback(null, { course: { _id: 'copy' } });
          h.onDomain();
        }, 20);
        return;
      }
      if (h.defer) { h.complete = callback; return h.onStart(); }
      callback(h.translationError, { course: { _id: 'copy' } });
    }
  };
  var filename = path.join(__dirname, '../routes/ai-translation/index.js');
  var nativeRequire = createRequire(filename);
  var mocks = {
    '../../lib/configuration': { serverRoot: '/test', getConfig: function() { return h.enabled; } },
    '../../lib/permissions': {
      ignoreRoute: function() {}, buildResourceString: function(tenant, resource) { return tenant + resource; },
      hasPermission: function(user, action, resource, callback) { callback(null, action === 'read' ? h.readAllowed : h.allowed); }
    },
    '../../lib/usermanager': {
      getCurrentUser: function() { return h.user; },
      retrieveUser: function(query, callback) { callback(null, { _id: 'user' }); },
      getUserRoles: function(user, callback) { callback(null, h.admin ? [{ name: 'Super Admin' }] : [{ name: 'Course Creator' }]); }
    },
    '../../lib/logger': { log: function() {} },
    '../../lib/database': { getDatabase: function(callback) {
      callback(null, { conn: { db: { collection: function() { return {}; } } } });
    } },
    '../../lib/translationJobs': { createStore: function() { return h.jobs; } },
    '../../lib/translationGlossary': {
      parseUpload: glossary.parseUpload,
      validateConfig: glossary.validateConfig,
      createStore: function() { return {
        list: async function() { return h.glossaries; },
        load: async function(client, name) {
          if (h.missingGlossary) throw Object.assign(new Error('missing'), { statusCode: 404 });
          return { name: name, sourceLanguage: 'en', targetLanguage: 'fr', terms: [],
            revision: 'a'.repeat(32) };
        },
        save: async function(client, name, config, revision) {
          config = glossary.validateConfig(config);
          h.glossarySaves.push({ client: client, name: name, config: config, revision: revision });
          if (h.exists && revision === null) throw Object.assign(new Error('exists'), { statusCode: 409 });
          return Object.assign({ name: name, revision: 'a'.repeat(32) }, config);
        },
        remove: async function(client, name, revision) {
          h.glossaryRemoved = { client: client, name: name, revision: revision };
        }
      }; }
    },
    '../../lib/contentmanager': { errors: { ContentPermissionError: PermissionError } },
    '../../': function() { return { contentmanager: { getContentPlugin: function(type, callback) { callback(null, plugin); } } }; },
    '../../lib/translationCredentialStore': {
      validate: realStore.validate,
      hasUsableDocumentStorage: realStore.hasUsableDocumentStorage,
      createStore: function() {
        if (h.storeUnavailable) throw new Error('Encryption key unavailable');
        return {
        list: async function(tenant) { assert.strictEqual(tenant, 'tenant'); return h.clients; },
        load: async function(tenant, client) {
          if (h.missing) throw Object.assign(new Error('missing'), { code: 'ENOENT' });
          var config = { key: 'synthetic-key', endpoint: 'https://test.cognitiveservices.azure.com', region: 'westus' };
          if (h.documentConfigured) {
            var expiry = encodeURIComponent(new Date(Date.now() + 60 * 60 * 1000).toISOString());
            config.documentStorage = {
              sourceContainerSas: 'https://storage.blob.core.windows.net/input?sv=2024-01-01&se=' + expiry + '&sp=rcwdl&sig=source',
              targetContainerSas: 'https://storage.blob.core.windows.net/output?sv=2024-01-01&se=' + expiry + '&sp=rcwdl&sig=target'
            };
          }
          return config;
        },
        save: async function(tenant, client, config, options) {
          h.saves.push({ tenant: tenant, client: client, config: config, options: options });
          if (h.exists && options.createOnly) throw Object.assign(new Error('exists'), { code: 'EEXIST' });
        },
        updateDocumentStorage: async function(tenant, client, storage) {
          if (h.missing) throw Object.assign(new Error('missing'), { code: 'ENOENT' });
          try {
            realStore.validate({
              key: 'synthetic-key', endpoint: 'https://test.cognitiveservices.azure.com', region: 'westus',
              documentStorage: storage
            });
          } catch (error) {
            error.statusCode = 422;
            throw error;
          }
          h.storageUpdate = { tenant: tenant, client: client, storage: storage };
        }
      }; }
    },
    '../../lib/azureCourseTranslation': {
      translateText: async function(text, options) {
        h.utilityTranslations.push({ text: text, options: options });
        return 'translated: ' + text;
      }
    },
    '../../lib/azureDocumentTranslation': {
      translate: async function(options) {
        h.documentTranslations.push(options);
        return { file: Buffer.from('translated document'), contentType: 'text/plain' };
      }
    }
  };
  var module = { exports: {} };
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
    module: module, exports: module.exports, process: process,
    require: function(name) { return Object.prototype.hasOwnProperty.call(mocks, name) ? mocks[name] : nativeRequire(name); }
  }, { filename: filename });
  var app = express();
  app.use(express.json({ limit: '5mb' }));
  app.use(function(req, res, next) {
    if (!h.checkDomain) return next();
    var context = require('domain').create();
    context.session = { passport: { user: h.user } };
    context.run(next);
  });
  app.use(module.exports);
  h.availability = function() { return request(app).get('/ai-translation/tenant/availability'); };
  h.get = function() { return request(app).get('/ai-translation/tenant/clients'); };
  h.save = function(body) { return request(app).post('/ai-translation/tenant/clients/client').send(body); };
  h.saveStorage = function(body) { return request(app).post('/ai-translation/tenant/clients/client/document-storage').send(body); };
  h.run = function(body) { return request(app).post('/ai-translation/tenant/course/course').send(body); };
  h.jobStatus = function() { return request(app).get('/ai-translation/tenant/course/course/job'); };
  h.recover = function(body) { return request(app).post('/ai-translation/tenant/course/course/job/recover').send(body); };
  h.getGlossaries = function() { return request(app).get('/ai-translation/tenant/clients/client/glossaries'); };
  h.saveGlossary = function(body) {
    return request(app).post('/ai-translation/tenant/clients/client/glossaries/french').send(body);
  };
  h.parseGlossary = function(body) { return request(app).post('/ai-translation/tenant/clients/client/glossary-import').send(body); };
  h.deleteGlossary = function(body) { return request(app).delete('/ai-translation/tenant/clients/client/glossaries/french').send(body); };
  h.getGlossary = function() { return request(app).get('/ai-translation/tenant/clients/client/glossaries/french'); };
  h.utilityClients = function() { return request(app).get('/ai-translation/tenant/utility/course/clients'); };
  h.utilityGlossaries = function(source, target) {
    return request(app).get('/ai-translation/tenant/utility/course/clients/client/glossaries')
      .query({ sourceLanguage: source, targetLanguage: target });
  };
  h.utilityText = function(body) { return request(app).post('/ai-translation/tenant/utility/course/text').send(body); };
  h.utilityDocument = function(fields, fileName) {
    var upload = request(app).post('/ai-translation/tenant/utility/course/document');
    Object.keys(fields).forEach(function(key) { upload.field(key, fields[key]); });
    return upload.attach('file', Buffer.from('source document'), fileName || 'source.txt');
  };
  return h;
}

describe('AI translation client configuration route', function() {
  var credentials = { key: 'synthetic-key', endpoint: 'https://test.cognitiveservices.azure.com', region: 'westus' };

  it('restricts availability and all translation operations to Super Admins', async function() {
    var h = harness(); h.admin = false;
    var body = { client: 'client', targetLanguage: 'fr', direction: 'ltr', consent: true };
    var results = await Promise.all([
      h.availability(), h.get(), h.save({ replace: false, credentials: credentials }),
      h.getGlossaries(), h.getGlossary(), h.saveGlossary({ revision: null, glossary: {} }),
      h.parseGlossary({ csvBase64: Buffer.from('source,target\ncat,chat').toString('base64') }),
      h.deleteGlossary({ confirmed: true, revision: 'a'.repeat(32) }),
      h.run(body), h.jobStatus(), h.recover({ jobId: 'a'.repeat(32), confirmed: true })
    ]);
    results.forEach(function(response) { assert.strictEqual(response.status, 403); });
    assert.strictEqual(h.translations.length, 0);
    assert.strictEqual(h.saves.length, 0);
    assert.strictEqual(h.glossarySaves.length, 0);
    h.admin = true;
    h.storeUnavailable = true;
    assert.strictEqual((await h.availability()).status, 200);
    assert.strictEqual((await h.get()).status, 500);
    h.enabled = false;
    assert.strictEqual((await h.availability()).status, 404);
  });

  it('restricts listing to authorized users and reports only client names', async function() {
    var h = harness(); h.clients = ['client'];
    var response = await h.get();
    assert.strictEqual(response.status, 200);
    assert.deepStrictEqual(response.body.clients, ['client']);
    assert.strictEqual(response.body.canManage, true);
    assert(!JSON.stringify(response.body).includes('synthetic-key'));
    assert.strictEqual(response.headers['cache-control'], 'no-store');
    h.user = null; assert.strictEqual((await h.get()).status, 401);
    h = harness(); h.user.tenant._id = 'other'; assert.strictEqual((await h.get()).status, 401);
    h = harness(); h.enabled = false; assert.strictEqual((await h.get()).status, 404);
    h = harness(); h.allowed = false; assert.strictEqual((await h.get()).status, 403);
  });

  it('only lets administrators add or explicitly replace valid client credentials', async function() {
    var h = harness(), input = { replace: false, credentials: credentials };
    h.admin = false;
    assert.strictEqual((await h.save(input)).status, 403);
    assert.strictEqual(h.saves.length, 0);
    h.admin = true;
    var result = await h.save(input);
    assert.strictEqual(result.status, 201);
    assert(!JSON.stringify(result.body).includes(credentials.key));
    assert.strictEqual(h.saves[0].options.createOnly, true);
    h.exists = true;
    assert.strictEqual((await h.save(input)).status, 409);
    input.replace = true;
    assert.strictEqual((await h.save(input)).status, 201);
    assert.strictEqual(h.saves[2].options.createOnly, false);
    input = { replace: false, credentials: Object.assign({}, credentials, { endpoint: 'https://evil.example' }) };
    result = await h.save(input);
    assert.strictEqual(result.status, 422);
    assert(!JSON.stringify(result.body).includes(credentials.key));
  });

  it('only allows Super Admins to replace storage for an existing client without returning secrets', async function() {
    var h = harness();
    var body = {
      sourceContainerSas: 'https://storage.blob.core.windows.net/input?sv=2024-01-01&se=2035-01-01T00%3A00%3A00Z&sp=rcwdl&sig=source',
      targetContainerSas: 'https://storage.blob.core.windows.net/output?sv=2024-01-01&se=2035-01-01T00%3A00%3A00Z&sp=rcwdl&sig=target'
    };
    h.admin = false;
    assert.strictEqual((await h.saveStorage(body)).status, 403);
    assert.strictEqual(h.storageUpdate, undefined);
    h.admin = true;
    h.user.tenant._id = 'other';
    assert.strictEqual((await h.saveStorage(body)).status, 401);
    h.user.tenant._id = 'tenant';
    h.missing = true;
    assert.strictEqual((await h.saveStorage(body)).status, 404);
    h.missing = false;
    assert.strictEqual((await h.saveStorage({ sourceContainerSas: body.sourceContainerSas })).status, 400);
    assert.strictEqual((await h.saveStorage(Object.assign({}, body, { key: 'extra' }))).status, 400);
    assert.strictEqual((await h.saveStorage(Object.assign({}, body, { targetContainerSas: 'https://evil.example' }))).status, 422);
    var response = await h.saveStorage(body);
    assert.strictEqual(response.status, 200);
    assert.strictEqual(response.headers['cache-control'], 'no-store');
    assert.deepStrictEqual(h.storageUpdate, { tenant: 'tenant', client: 'client', storage: body });
    assert(!JSON.stringify(response.body).includes('sig='));
  });

  it('requires course access and consent before using stored credentials to translate', async function() {
    var h = harness(), body = { client: 'client', targetLanguage: 'fr', direction: 'ltr', consent: true };
    var response = await h.run(Object.assign({}, body, { consent: false }));
    assert.strictEqual(response.status, 400);
    h.readAllowed = false; assert.strictEqual((await h.run(body)).status, 403);
    h.readAllowed = true; h.courseAllowed = false; assert.strictEqual((await h.run(body)).status, 403);
    h.courseAllowed = true; h.missing = true; assert.strictEqual((await h.run(body)).status, 404);
    assert.strictEqual(h.translations.length, 0);
    h.missing = false;
    response = await h.run(body);
    assert.strictEqual(response.status, 202);
    assert.strictEqual((await h.jobStatus()).body.job.copyId, 'copy');
    assert(!JSON.stringify(response.body).includes('synthetic-key'));
    assert.strictEqual(h.translations[0].credentials.key, 'synthetic-key');
    h.translationError = Object.assign(new Error('Incomplete copy: copy.'), { courseId: 'copy' });
    response = await h.run(body);
    assert.strictEqual(response.status, 202);
    assert.strictEqual((await h.jobStatus()).body.job.copyId, 'copy');
    assert.strictEqual((await h.jobStatus()).body.job.status, 'failed');
  });

  it('offers the standalone client and matching glossary selectors to course readers', async function() {
    var h = harness();
    h.admin = false;
    h.clients = ['client'];
    h.glossaries = [
      { name: 'french', sourceLanguage: 'en', targetLanguage: 'fr' },
      { name: 'spanish', sourceLanguage: 'en', targetLanguage: 'es' }
    ];
    var clients = await h.utilityClients();
    assert.strictEqual(clients.status, 200);
    assert.deepStrictEqual(clients.body.clients, [{ name: 'client', documentsEnabled: false }]);
    var glossaries = await h.utilityGlossaries('en', 'fr');
    assert.strictEqual(glossaries.status, 200);
    assert.deepStrictEqual(glossaries.body.glossaries, [h.glossaries[0]]);
    h.documentConfigured = true;
    clients = await h.utilityClients();
    assert.deepStrictEqual(clients.body.clients, [{ name: 'client', documentsEnabled: true }]);
    h.readAllowed = false;
    assert.strictEqual((await h.utilityClients()).status, 403);
  });

  it('translates standalone text only after course access and consent checks', async function() {
    var h = harness();
    h.admin = false;
    var body = { client: 'client', sourceLanguage: 'en', targetLanguage: 'fr',
      text: '<p>Hello</p>', format: 'html', consent: true, glossary: 'french' };
    h.glossaries = [{ name: 'french', sourceLanguage: 'en', targetLanguage: 'fr' }];
    assert.strictEqual((await h.utilityText(Object.assign({}, body, { consent: false }))).status, 400);
    h.readAllowed = false;
    assert.strictEqual((await h.utilityText(body)).status, 403);
    h.readAllowed = true;
    var response = await h.utilityText(body);
    assert.strictEqual(response.status, 200);
    assert.strictEqual(response.body.text, 'translated: <p>Hello</p>');
    assert.strictEqual(h.utilityTranslations.length, 1);
    assert.strictEqual(h.utilityTranslations[0].options.glossary.name, 'french');
    assert.strictEqual(response.headers['cache-control'], 'no-store');
    assert(!JSON.stringify(response.body).includes('synthetic-key'));
  });

  it('requires optional Azure document storage before accepting a document upload', async function() {
    var h = harness();
    var fields = { client: 'client', sourceLanguage: 'en', targetLanguage: 'fr', consent: 'true' };
    var response = await h.utilityDocument(fields);
    assert.strictEqual(response.status, 422);
    h.documentConfigured = true;
    response = await h.utilityDocument(fields);
    assert.strictEqual(response.status, 200);
    assert.strictEqual(response.text, 'translated document');
    assert.strictEqual(h.documentTranslations.length, 1);
    assert.strictEqual(h.documentTranslations[0].file.toString('utf8'), 'source document');
    assert(!response.headers['content-disposition'].includes('sourceContainerSas'));
  });

  it('prevents concurrent translations of the same course within the server process', async function() {
    var h = harness(), body = { client: 'client', targetLanguage: 'fr', direction: 'ltr', consent: true };
    h.defer = true;
    var started = new Promise(function(resolve) { h.onStart = resolve; });
    var first = h.run(body).then(function(response) { return response; });
    await started;
    assert.strictEqual((await h.run(body)).status, 409);
    h.complete(null, { course: { _id: 'copy' } });
    assert.strictEqual((await first).status, 202);
  });

  it('only lets administrators import, edit and delete glossary terms', async function() {
    var h = harness(), input = { revision: null, glossary: {
      sourceLanguage: 'en', targetLanguage: 'fr',
      terms: [{ source: 'cat', target: 'chat', keepCapitalization: false }]
    } };
    h.admin = false;
    assert.strictEqual((await h.saveGlossary(input)).status, 403);
    h.admin = true;
    var response = await h.saveGlossary(input);
    assert.strictEqual(response.status, 200);
    assert.strictEqual(h.glossarySaves[0].revision, null);
    h.exists = true;
    assert.strictEqual((await h.saveGlossary(input)).status, 409);
    input.glossary.terms[0].keepCapitalization = 'bad';
    assert.strictEqual((await h.saveGlossary(input)).status, 422);
    response = await h.parseGlossary({ csvBase64: Buffer.from('source,target,keep_capitalization\ncat,Chat,false').toString('base64') });
    assert.strictEqual(response.status, 200);
    assert.strictEqual(response.body.terms[0].keepCapitalization, false);
    assert.strictEqual((await h.parseGlossary({ csvBase64: Buffer.from('source,target\ncat,').toString('base64') })).status, 422);
    assert.strictEqual((await h.getGlossary()).status, 200);
    assert.strictEqual((await h.deleteGlossary({ confirmed: false, revision: 'a'.repeat(32) })).status, 400);
    assert.strictEqual((await h.deleteGlossary({ confirmed: true, revision: 'a'.repeat(32) })).status, 200);
    assert.strictEqual(h.glossaryRemoved.name, 'french');
    h.glossaries = [{ name: 'french', sourceLanguage: 'en', targetLanguage: 'fr' }];
    response = await h.getGlossaries();
    assert.deepStrictEqual(response.body.glossaries, h.glossaries);
    assert(!JSON.stringify(response.body).includes('synthetic-secret'));
    h.user.tenant._id = 'other';
    assert.strictEqual((await h.getGlossaries()).status, 401);
  });

  it('uses the selected named glossary and rejects missing selections before translating', async function() {
    var h = harness(), body = { client: 'client', targetLanguage: 'fr', direction: 'ltr',
      consent: true, glossary: 'french' };
    h.missingGlossary = true;
    assert.strictEqual((await h.run(body)).status, 404);
    assert.strictEqual(h.translations.length, 0);
    h.missingGlossary = false;
    var result = await h.run(body);
    assert.strictEqual(result.status, 202);
    assert.strictEqual(h.translations[0].glossary.targetLanguage, 'fr');
    assert(!JSON.stringify(result.body).includes('synthetic-secret'));
    body.glossary = '../other';
    assert.strictEqual((await h.run(body)).status, 400);
  });

  it('accepts a 2 MB CSV through the upload endpoint and rejects a larger one', async function() {
    var h = harness(), prefix = 'source,target\ncat,chat';
    var csv = prefix + ' '.repeat(2 * 1024 * 1024 - Buffer.byteLength(prefix));
    var response = await h.parseGlossary({ csvBase64: Buffer.from(csv).toString('base64') });
    assert.strictEqual(response.status, 200);
    assert.strictEqual(response.body.terms[0].target, 'chat');
    response = await h.parseGlossary({ csvBase64: Buffer.from(csv + ' ').toString('base64') });
    assert.strictEqual(response.status, 422);
  });

  it('limits job details to the owner and recovery to administrators with an explicit confirmation', async function() {
    var h = harness();
    h.job = { jobId: 'a'.repeat(32), ownerId: 'user', status: 'running', phase: 'copying',
      copyId: 'private-copy', stale: false, targetLanguage: 'fr' };
    var response = await h.jobStatus();
    assert.strictEqual(response.body.job.copyId, 'private-copy');
    assert.strictEqual(response.body.job.canRecover, false);
    h.user._id = 'other';
    response = await h.jobStatus();
    assert.strictEqual(response.body.job.copyId, undefined);
    assert.strictEqual(response.body.job.targetLanguage, undefined);
    h.admin = false;
    assert.strictEqual((await h.recover({ jobId: h.job.jobId, confirmed: true })).status, 403);
    h.admin = true;
    h.job.stale = true;
    assert.strictEqual((await h.jobStatus()).body.job.canRecover, true);
    assert.strictEqual((await h.recover({ jobId: h.job.jobId, confirmed: false })).status, 400);
    assert.strictEqual((await h.recover({ jobId: h.job.jobId, confirmed: true })).status, 200);
    assert.strictEqual((await h.jobStatus()).body.job.status, 'interrupted');
    assert.strictEqual((await h.recover({ jobId: h.job.jobId, confirmed: true })).status, 409);
    h.readAllowed = false;
    assert.strictEqual((await h.jobStatus()).status, 403);
  });

  it('retains the initiating user context after the response while work continues', async function() {
    var h = harness(); h.checkDomain = true;
    var completed = new Promise(function(resolve) { h.onDomain = resolve; });
    var response = await h.run({ client: 'client', targetLanguage: 'fr', direction: 'ltr', consent: true });
    assert.strictEqual(response.status, 202);
    await completed;
    assert.strictEqual(h.domainUser._id, 'user');
    assert.strictEqual((await h.jobStatus()).body.job.status, 'completed');
  });
});
