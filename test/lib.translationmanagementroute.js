var assert = require('assert');
var fs = require('fs');
var path = require('path');
var vm = require('vm');
var createRequire = require('module').createRequire;
var express = require('express');
var request = require('supertest');
var baseline = require('../lib/fullCourseTranslationBaseline');

var SOURCE = 'a'.repeat(24), COPY = 'b'.repeat(24), PRIVATE = 'd'.repeat(24);
var SNAPSHOT = 'c'.repeat(64), CHANGED = 'e'.repeat(64);
var FIELD = 'f'.repeat(64);

function field(value) {
  return { id: FIELD, recordType: 'course', recordId: SOURCE, location: [], path: ['body'], value: value };
}

function harness() {
  var h = { user: { _id: 'user', tenant: { _id: 'tenant' } }, denied: [], readDenied: [],
    records: new Map(), reads: [], warnings: [], snapshot: SNAPSHOT, value: 'Original', updates: [] };
  h.original = { _id: SOURCE, _tenantId: 'tenant', title: 'Source' };
  h.copies = [COPY, PRIVATE].map(function(id) {
    return { _id: id, _tenantId: 'tenant', title: id === COPY ? 'French' : 'Private', body: 'Traduction actuelle',
      _translation: { sourceCourseId: SOURCE, sourceSnapshot: SNAPSHOT, status: 'awaiting_review',
        targetLanguage: 'fr', direction: 'ltr',
        idMap: [{ type: 'course', sourceId: SOURCE, copiedId: id }] } };
  });
  h.collection = {
    insertOne: async function(document) { h.records.set(document._id, document); },
    findOne: async function(query) {
      if (h.storageError) throw new Error('Storage failure');
      if (typeof query._id === 'object') return Array.from(h.records.values()).find(function(record) {
        return record._id >= query._id.$gte && record._id < query._id.$lt;
      }) || null;
      return h.records.get(query._id) || null;
    },
    find: function(query) { return { toArray: async function() {
      if (h.storageError) throw new Error('Storage failure');
      return Array.from(h.records.values()).filter(function(record) {
        return record._id >= query._id.$gte && record._id < query._id.$lt;
      });
    } }; },
    updateOne: async function(query, update) {
      var isAttempt = query._id.includes(':resolution-attempt:');
      if ((!isAttempt && h.receiptError) || (isAttempt && h.attemptError)) throw new Error('Storage failure');
      if (!isAttempt && h.unconfirmedReceipt) return { matchedCount: 0, upsertedCount: 0 };
      var exists = h.records.has(query._id);
      if (!exists || update.$set) h.records.set(query._id, Object.assign({ _id: query._id }, update.$set || update.$setOnInsert));
      return h.legacyReceiptResult ? { result: { n: 1 } } :
        { matchedCount: exists ? 1 : 0, upsertedCount: exists ? 0 : 1 };
    },
    deleteOne: async function() {},
    deleteMany: async function() {}
  };
  h.db = { conn: { db: { collection: function() { return h.collection; } } },
    retrieve: function(type, query, options, callback) {
      h.reads.push({ type: type, query: query });
      if (h.databaseError) return callback(new Error('Database failure'));
      if (type === 'config') return callback(null, [{ _defaultLanguage: h.language || 'fr', _defaultDirection: 'ltr' }]);
      if (query['_translation.sourceCourseId']) return callback(null, h.copies.filter(function(copy) {
        return copy._tenantId === query._tenantId && copy._translation.sourceCourseId === query['_translation.sourceCourseId'];
      }));
      return callback(null, [h.original].concat(h.copies).filter(function(course) {
        return course._id === String(query._id) && course._tenantId === query._tenantId;
      }));
    }
  };
  var filename = path.join(__dirname, '../routes/translation-management/index.js');
  var nativeRequire = createRequire(filename);
  var mocks = {
    '../../lib/configuration': { getConfig: function() { return 'schemas'; } },
    '../../lib/database': { getDatabase: function(callback) { callback(null, h.db); } },
    '../../lib/permissions': {
      ignoreRoute: function() {}, buildResourceString: function(tenant, resource) { return tenant + resource; },
      hasPermission: function(user, action, resource, callback) {
        callback(h.policyError ? new Error('Policy failure') : null,
          !(action === 'update' && h.writeDenied) && !h.readDenied.some(function(id) { return resource.endsWith(id); }));
      }
    },
    '../../lib/helpers': { hasCoursePermission: function(action, user, tenant, course, callback) {
      callback(h.accessError ? new Error('Access failure') : null, h.denied.indexOf(course._id) === -1);
    } },
    '../../lib/usermanager': { getCurrentUser: function() { return h.user; } },
    '../../lib/logger': { log: function() {} },
    '../../': function() { return { contentmanager: { _contentSchemas: {},
      getContentPlugin: function(type, callback) { callback(null, { hasPermission: function(action, user, tenant, record, done) {
        done(null, !h.pluginDenied);
      } }); } } }; },
    '../../lib/fullCourseTranslationInventory': { build: async function(course) {
      if (h.inventoryError) throw new Error('Schema failure');
      return { version: 1, courseId: String(course._id), sourceLanguage: 'en', snapshot: h.snapshot,
        fields: [field(h.value)], warnings: h.warnings };
    } },
    '../../lib/fullCourseTranslationUpdate': { apply: async function(options) {
      await options.verifySource();
      h.updates.push(options); h.copies[0].body = options.value;
      if (h.afterUpdate) h.afterUpdate();
    } }
  };
  var module = { exports: {} };
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
    module: module, exports: module.exports,
    require: function(name) { return Object.prototype.hasOwnProperty.call(mocks, name) ? mocks[name] : nativeRequire(name); }
  }, { filename: filename });
  var app = express(); app.use(express.json()); app.use(module.exports);
  h.list = function(tenant, id) { return request(app).get('/translation-management/' + (tenant || 'tenant') + '/' + (id || SOURCE)); };
  h.compare = function(id) { return request(app).get('/translation-management/tenant/' + SOURCE + '/' + (id || COPY) + '/changes'); };
  h.update = function(body) { return request(app).post('/translation-management/tenant/' + SOURCE + '/' + COPY + '/field').send(body); };
  h.save = function(id) {
    return baseline.save(h.collection, id || COPY, baseline.prepare({ version: 1, courseId: SOURCE, sourceLanguage: 'en',
      snapshot: SNAPSHOT, warnings: [], fields: [field('Original')] }));
  };
  return h;
}

describe('linked translation management routes', function() {
  it('requires access to the source and each copy without exposing private metadata', async function() {
    var h = harness(); await h.save(); h.denied = [PRIVATE];
    var result = await h.list();
    assert.strictEqual(result.status, 200);
    assert.strictEqual(result.headers['cache-control'], 'no-store');
    assert.deepStrictEqual(result.body.translations.map(function(copy) { return copy.id; }), [COPY]);
    assert(!JSON.stringify(result.body).includes(PRIVATE));
    assert(!JSON.stringify(result.body).includes('private-mapping'));
    assert.strictEqual(result.body.translations[0].language, 'fr');
    assert.strictEqual(result.body.translations[0].sourceChanged, false);
    result = await h.compare(PRIVATE);
    assert.strictEqual(result.status, 403);
    assert(!JSON.stringify(result.body).includes('Original'));
    h.denied = []; h.readDenied = [COPY];
    assert.strictEqual((await h.compare()).status, 403);
    h.readDenied = [SOURCE];
    assert.strictEqual((await h.list()).status, 403);
    assert.strictEqual((await h.compare()).status, 403);
    assert.strictEqual((await h.list('other')).status, 401);
    assert.strictEqual((await h.list('tenant', 'invalid')).status, 400);
  });

  it('compares saved source changes without writing to a translation', async function() {
    var h = harness(); await h.save(); h.denied = [PRIVATE];
    h.snapshot = CHANGED; h.value = '<script>current</script>';
    var list = await h.list();
    assert.strictEqual(list.body.translations[0].sourceChanged, true);
    assert.strictEqual(list.body.translations[0].baselineStatus, 'available');
    var result = await h.compare();
    assert.strictEqual(result.status, 200);
    assert.strictEqual(result.body.sourceChanged, true);
    assert.strictEqual(result.body.changes[0].previous.value, 'Original');
    assert.strictEqual(result.body.changes[0].current.value, '<script>current</script>');
    assert.deepStrictEqual(result.body.changes[0].translation,
      { status: 'available', value: 'Traduction actuelle', editorTarget: { type: 'settings' } });
    assert.strictEqual(h.copies[0]._translation.status, 'awaiting_review');
  });

  it('distinguishes missing, mismatched and corrupt baselines and refuses unreliable inventories', async function() {
    var h = harness(); h.denied = [PRIVATE];
    assert.strictEqual((await h.list()).body.translations[0].baselineStatus, 'missing');
    assert.strictEqual((await h.compare()).body.baselineAvailable, false);
    await h.save();
    h.records.get(COPY + ':manifest').sourceSnapshot = CHANGED;
    assert.strictEqual((await h.list()).body.translations[0].baselineStatus, 'invalid');
    assert.notStrictEqual((await h.compare()).status, 200);
    h.records.get(COPY + ':manifest').sourceSnapshot = SNAPSHOT;
    var manifest = h.records.get(COPY + ':manifest');
    h.records.get(COPY + ':' + manifest.attempt + ':0').data = Buffer.from('broken');
    assert.strictEqual((await h.compare()).status, 500);
    h = harness(); await h.save(); h.denied = [PRIVATE]; h.warnings = [{ code: 'unmapped' }];
    var result = await h.list();
    assert.strictEqual(result.body.sourceWarnings, true);
    assert.strictEqual(result.body.translations[0].sourceChanged, null);
    assert.strictEqual((await h.compare()).status, 422);
  });

  it('surfaces database, permission and schema errors instead of claiming no changes', async function() {
    var h = harness(); h.accessError = true;
    assert.strictEqual((await h.list()).status, 500);
    h.accessError = false; h.databaseError = true;
    assert.strictEqual((await h.list()).status, 500);
    h.databaseError = false; h.inventoryError = true;
    assert.strictEqual((await h.list()).status, 500);
    h.inventoryError = false; h.storageError = true;
    assert.strictEqual((await h.list()).status, 500);
  });

  it('refuses incomplete or unrelated copies and directs translated courses to their original', async function() {
    var h = harness(); await h.save();
    h.copies[0]._translation.status = 'creating';
    assert.strictEqual((await h.compare()).status, 409);
    h.copies[0]._translation.status = 'awaiting_review';
    h.copies[0]._translation.sourceCourseId = 'f'.repeat(24);
    assert.strictEqual((await h.compare()).status, 404);
    h.original._translation = { sourceCourseId: 'f'.repeat(24) };
    var result = await h.list();
    assert.strictEqual(result.body.isTranslation, true);
    assert.deepStrictEqual(result.body.translations, []);
    assert.strictEqual((await h.compare()).status, 422);
  });

  it('does not expose current translated text without copy access and reports mapping errors', async function() {
    var h = harness(); await h.save(); h.snapshot = CHANGED; h.value = 'Changed source';
    h.denied = [COPY];
    var result = await h.compare();
    assert.strictEqual(result.status, 403);
    assert(!JSON.stringify(result.body).includes('Traduction actuelle'));
    h.denied = [];
    h.copies[0]._translation.idMap[0].copiedId = PRIVATE;
    result = await h.compare();
    assert.strictEqual(result.status, 409);
    assert(!JSON.stringify(result.body).includes('Traduction actuelle'));
  });

  it('saves only authorized, current and valid translated fields', async function() {
    var h = harness(); await h.save(); h.snapshot = CHANGED; h.value = 'Changed source';
    var input = { fieldId: FIELD, sourceSnapshot: CHANGED, expected: 'Traduction actuelle', value: 'Nouveau' };
    h.writeDenied = true; assert.strictEqual((await h.update(input)).status, 403);
    h.writeDenied = false; h.pluginDenied = true; assert.strictEqual((await h.update(input)).status, 403);
    h.pluginDenied = false;
    h.language = 'de'; assert.strictEqual((await h.update(input)).status, 409);
    h.language = 'fr';
    assert.strictEqual((await h.update(Object.assign({}, input, { sourceSnapshot: SNAPSHOT }))).status, 409);
    assert.strictEqual((await h.update(Object.assign({}, input, { expected: 'outdated' }))).status, 409);
    assert.strictEqual((await h.update(Object.assign({}, input, { value: '' }))).status, 422);
    h.value = 'Changed #/id/page'; assert.strictEqual((await h.update(input)).status, 422);
    h.value = 'Changed source'; assert.strictEqual(h.updates.length, 0);
    var result = await h.update(input);
    assert.strictEqual(result.status, 200);
    assert.strictEqual(h.copies[0].body, 'Nouveau');
    assert.strictEqual(h.updates.length, 1);
    assert.strictEqual((await h.update(input)).status, 409);
  });

  it('reports when the source changes after a field has already been saved', async function() {
    var h = harness(); await h.save(); h.snapshot = CHANGED; h.value = 'Changed source';
    h.afterUpdate = function() { h.snapshot = '1'.repeat(64); };
    var result = await h.update({ fieldId: FIELD, sourceSnapshot: CHANGED, expected: 'Traduction actuelle', value: 'Nouveau' });
    assert.strictEqual(result.status, 409);
    assert(result.body.message.includes('field was saved'));
    assert.strictEqual(h.copies[0].body, 'Nouveau');
    assert(!h.records.has(COPY + ':resolution:' + FIELD));
  });

  it('tracks saved fields and detects later source and target changes, including source reversion', async function() {
    var h = harness(); await h.save(); h.denied = [PRIVATE]; h.snapshot = CHANGED; h.value = 'Changed source';
    var input = { fieldId: FIELD, sourceSnapshot: CHANGED, expected: 'Traduction actuelle', value: 'Nouveau' };
    assert.strictEqual((await h.compare()).body.changes[0].resolutionStatus, 'pending');
    assert.strictEqual((await h.update(input)).status, 200);
    var comparison = await h.compare();
    assert.strictEqual(comparison.body.changes[0].resolutionStatus, 'updated');
    assert.strictEqual(comparison.body.changes[0].type, 'updated');
    assert.strictEqual(h.copies[0]._translation.status, 'awaiting_review');
    h.copies[0].body = 'Edited elsewhere';
    assert.strictEqual((await h.compare()).body.changes[0].resolutionStatus, 'target_changed');
    h.copies[0].body = 'Nouveau'; h.value = 'Original'; h.snapshot = SNAPSHOT;
    comparison = await h.compare();
    assert.strictEqual(comparison.body.sourceChanged, null);
    assert.strictEqual(comparison.body.changes[0].resolutionStatus, 'source_changed');
    assert.strictEqual(comparison.body.changes[0].previous.value, 'Changed source');
    assert.strictEqual(comparison.body.changes[0].current.value, 'Original');
    assert.strictEqual((await h.list()).body.translations[0].sourceChanged, null);
    assert.strictEqual((await h.update({ fieldId: FIELD, sourceSnapshot: SNAPSHOT, expected: 'Nouveau', value: 'Original traduit' })).status, 200);
    assert.strictEqual((await h.compare()).body.changes[0].resolutionStatus, 'updated');
    h.language = 'de';
    assert.strictEqual((await h.compare()).body.changes[0].resolutionStatus, 'unverified');
    h.copies[0]._translation.targetLanguage = 'de';
    assert.strictEqual((await h.compare()).body.changes[0].resolutionStatus, 'unverified');
  });

  it('reports receipt write failures and refuses corrupt receipts without exposing them', async function() {
    var h = harness(); await h.save(); h.snapshot = CHANGED; h.value = 'Changed source';
    var input = { fieldId: FIELD, sourceSnapshot: CHANGED, expected: 'Traduction actuelle', value: 'Nouveau' };
    h.receiptError = true;
    var result = await h.update(input);
    assert.strictEqual(result.status, 500);
    assert(result.body.message.includes('field was saved'));
    assert.strictEqual((await h.compare()).body.changes[0].resolutionStatus, 'pending');
    h.snapshot = SNAPSHOT; h.value = 'Original';
    result = await h.compare();
    assert.strictEqual(result.body.sourceChanged, null);
    assert.strictEqual(result.body.changes[0].type, 'tracking');
    assert.strictEqual(result.body.changes[0].resolutionStatus, 'pending');
    h.snapshot = CHANGED; h.value = 'Changed source';
    h.receiptError = false; h.unconfirmedReceipt = true; input.expected = 'Nouveau'; input.value = 'Revised';
    result = await h.update(input);
    assert.strictEqual(result.status, 500);
    assert(result.body.message.includes('field was saved'));
    h.unconfirmedReceipt = false; h.legacyReceiptResult = true; input.expected = 'Revised'; input.value = 'Final';
    assert.strictEqual((await h.update(input)).status, 200);
    h.records.get(COPY + ':resolution:' + FIELD).field.value = 'corrupt';
    result = await h.compare();
    assert.strictEqual(result.status, 500);
    assert(!JSON.stringify(result.body).includes('corrupt'));
    h.denied = [COPY];
    assert.strictEqual((await h.compare()).status, 403);
  });

  it('does not save content if an update attempt cannot be recorded', async function() {
    var h = harness(); await h.save(); h.snapshot = CHANGED; h.value = 'Changed source'; h.attemptError = true;
    var result = await h.update({ fieldId: FIELD, sourceSnapshot: CHANGED, expected: 'Traduction actuelle', value: 'New' });
    assert.strictEqual(result.status, 500);
    assert.strictEqual(h.updates.length, 0);
    assert.strictEqual(h.copies[0].body, 'Traduction actuelle');
  });

  it('treats out-of-order receipts conservatively and permits another update to a resolved field', async function() {
    var h = harness(); await h.save(); h.snapshot = CHANGED; h.value = 'Changed source';
    var input = { fieldId: FIELD, sourceSnapshot: CHANGED, expected: 'Traduction actuelle', value: 'First' };
    assert.strictEqual((await h.update(input)).status, 200);
    var old = JSON.parse(JSON.stringify(h.records.get(COPY + ':resolution:' + FIELD)));
    h.snapshot = '1'.repeat(64); h.value = 'Later source';
    input = { fieldId: FIELD, sourceSnapshot: h.snapshot, expected: 'First', value: 'Second' };
    assert.strictEqual((await h.update(input)).status, 200);
    h.records.set(old._id, old);
    var change = (await h.compare()).body.changes[0];
    assert.strictEqual(change.resolutionStatus, 'source_changed');
    assert.strictEqual(change.targetChanged, true);
    assert.strictEqual(change.previous.value, 'Changed source');
    assert.strictEqual((await h.update(Object.assign({}, input, { expected: 'Second', value: 'Third' }))).status, 200);
    assert.strictEqual((await h.compare()).body.changes[0].resolutionStatus, 'updated');
    assert.strictEqual((await h.update(Object.assign({}, input, { expected: 'Third', value: 'Fourth' }))).status, 200);
    assert.strictEqual((await h.compare()).body.changes[0].resolutionStatus, 'updated');
    h.copies[0]._translation.idMap = [];
    assert.strictEqual((await h.compare()).body.changes[0].resolutionStatus, 'unverified');
  });
});
