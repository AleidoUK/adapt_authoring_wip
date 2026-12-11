// LICENCE https://github.com/adaptlearning/adapt_authoring/blob/master/LICENSE
var server = module.exports = require('express')();
var async = require('async');
var configuration = require('../../lib/configuration');
var database = require('../../lib/database');
var permissions = require('../../lib/permissions');
var usermanager = require('../../lib/usermanager');
var logger = require('../../lib/logger');
var helpers = require('../../lib/helpers');
var origin = require('../../');
var inventory = require('../../lib/fullCourseTranslationInventory');
var baseline = require('../../lib/fullCourseTranslationBaseline');
var targets = require('../../lib/fullCourseTranslationTargets');
var translationImport = require('../../lib/fullCourseTranslationImport');
var translationUpdate = require('../../lib/fullCourseTranslationUpdate');
var resolutions = require('../../lib/fullCourseTranslationResolution');

permissions.ignoreRoute(/^\/translation-management\/?.*$/);

function failure(status, message) {
  var error = new Error(message);
  error.statusCode = status;
  return error;
}

function call(target, method) {
  var args = Array.prototype.slice.call(arguments, 2);
  return new Promise(function(resolve, reject) {
    args.push(function(error, result) { if (error) reject(error); else resolve(result); });
    target[method].apply(target, args);
  });
}

function getDatabase(tenant) {
  return new Promise(function(resolve, reject) {
    database.getDatabase(function(error, db) { if (error) reject(error); else resolve(db); }, tenant);
  });
}

async function canRead(user, tenant, id) {
  var resource = permissions.buildResourceString(tenant, '/api/content/course/' + id);
  if (!await call(permissions, 'hasPermission', String(user._id), 'read', resource)) return false;
  return !!await call(helpers, 'hasCoursePermission', 'retrieve', String(user._id), tenant, { _id: id });
}

async function canUpdate(user, tenant, id) {
  var resource = permissions.buildResourceString(tenant, '/api/content/course/' + id);
  if (!await call(permissions, 'hasPermission', String(user._id), 'update', resource)) return false;
  return !!await call(helpers, 'hasCoursePermission', 'update', String(user._id), tenant, { _id: id });
}

async function context(req) {
  var user = usermanager.getCurrentUser(), tenant = req.params.tenant, sourceId = req.params.sourceId;
  if (!user || !user._id || !user.tenant || String(user.tenant._id) !== tenant) {
    throw failure(401, 'You are not permitted to do that.');
  }
  if (!/^[a-f0-9]{24}$/i.test(sourceId) ||
      req.params.copyId && !/^[a-f0-9]{24}$/i.test(req.params.copyId)) {
    throw failure(400, 'A valid course identifier is required.');
  }
  if (!await canRead(user, tenant, sourceId)) throw failure(403, 'You are not permitted to read this course.');
  var db = await getDatabase(tenant);
  var records = await call(db, 'retrieve', 'course', { _id: sourceId, _tenantId: tenant }, { jsonOnly: true });
  if (!Array.isArray(records) || records.length !== 1) throw failure(404, 'Course not found.');
  if (!db.conn || !db.conn.db) throw new Error('Translation baseline database unavailable.');
  return { user: user, tenant: tenant, source: records[0], sourceId: String(records[0]._id),
    db: db, baselines: db.conn.db.collection('course_translation_baselines') };
}

async function sourceInventory(ctx) {
  var schemaDb = await getDatabase(configuration.getConfig('dbName'));
  var data = await inventory.build(ctx.source, ctx.db, schemaDb, origin().contentmanager._contentSchemas);
  if (!data || !Array.isArray(data.fields) || !Array.isArray(data.warnings)) {
    throw new Error('The translation inventory is incomplete.');
  }
  return data;
}

async function targetLanguageMatches(ctx, copy) {
  var configs = await call(ctx.db, 'retrieve', 'config', { _courseId: copy._id }, { jsonOnly: true });
  if (!Array.isArray(configs)) throw new Error('Invalid translation configuration.');
  if (configs.length !== 1 || typeof configs[0]._defaultLanguage !== 'string' ||
      typeof copy._translation.targetLanguage !== 'string') return false;
  try {
    var actual = Intl.getCanonicalLocales(configs[0]._defaultLanguage)[0];
    var expected = Intl.getCanonicalLocales(copy._translation.targetLanguage)[0];
    return !!actual && actual === expected &&
      configs[0]._defaultDirection === copy._translation.direction &&
      ['ltr', 'rtl'].includes(copy._translation.direction);
  } catch (error) {
    if (error instanceof RangeError) return false;
    throw error;
  }
}

function sendError(res, error, writing) {
  if (error.statusCode) return res.status(error.statusCode).json({ success: false, message: error.message });
  logger.log('error', 'Translation management failed' + (error.code ? ': ' + error.code : ''));
  return res.status(500).json({ success: false, message: writing ?
    'The update could not be confirmed. Refresh the translation before retrying or contact an administrator.' :
    'Translation information could not be loaded. Please try again or contact an administrator.' });
}

function mapLimit(items, mapper) {
  return new Promise(function(resolve, reject) {
    async.mapLimit(items, 8, function(item, done) {
      mapper(item).then(function(value) { done(null, value); }, done);
    }, function(error, result) { if (error) reject(error); else resolve(result); });
  });
}

server.get('/translation-management/:tenant/:sourceId', function(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  context(req).then(async function(ctx) {
    if (ctx.source._translation) return res.json({ success: true, isTranslation: true, translations: [] });
    var candidates = await call(ctx.db, 'retrieve', 'course',
      { _tenantId: ctx.tenant, '_translation.sourceCourseId': ctx.sourceId },
      { jsonOnly: true, fields: '_id title _translation.sourceCourseId _translation.sourceSnapshot _translation.status' });
    if (!Array.isArray(candidates)) throw new Error('Invalid translation records.');
    var visible = (await mapLimit(candidates, async function(copy) {
      return await canRead(ctx.user, ctx.tenant, String(copy._id)) ? copy : null;
    })).filter(Boolean);
    if (!visible.length) return res.json({ success: true, isTranslation: false, translations: [] });
    var current = await sourceInventory(ctx);
    var translations = await mapLimit(visible, async function(copy) {
      var metadata = copy._translation || {};
      if (String(metadata.sourceCourseId) !== ctx.sourceId) throw new Error('Translation relationship changed.');
      var copyId = String(copy._id);
      var configs = await call(ctx.db, 'retrieve', 'config', { _courseId: copy._id }, { jsonOnly: true, fields: '_defaultLanguage' });
      if (!Array.isArray(configs)) throw new Error('Invalid translation configuration.');
      var manifest = await ctx.baselines.findOne({ _id: copyId + ':manifest' });
      var baselineStatus = !manifest ? 'missing' :
        String(manifest.sourceCourseId) === ctx.sourceId && manifest.sourceSnapshot === metadata.sourceSnapshot ?
          'available' : 'invalid';
      var sourceChanged = current.warnings.length || !/^[a-f0-9]{64}$/.test(metadata.sourceSnapshot || '') ?
        null : metadata.sourceSnapshot !== current.snapshot;
      if (sourceChanged === false) {
        var start = resolutions.prefix(copyId);
        var attempted = resolutions.attemptPrefix(copyId);
        if (await ctx.baselines.findOne({ _id: { $gte: start, $lt: start + 'g' } }) ||
            await ctx.baselines.findOne({ _id: { $gte: attempted, $lt: attempted + 'g' } })) sourceChanged = null;
      }
      return { id: copyId, title: typeof copy.title === 'string' ? copy.title : '',
        language: configs.length === 1 && typeof configs[0]._defaultLanguage === 'string' ? configs[0]._defaultLanguage : null,
        status: metadata.status, baselineStatus: baselineStatus, sourceChanged: sourceChanged };
    });
    translations.sort(function(a, b) {
      return (a.title || '').localeCompare(b.title || '') || a.id.localeCompare(b.id);
    });
    res.json({ success: true, isTranslation: false, sourceWarnings: current.warnings.length > 0, translations: translations });
  }).catch(function(error) { sendError(res, error); });
});

async function comparison(ctx, copyId) {
    if (ctx.source._translation) throw failure(422, 'Open the original course to review translation changes.');
    if (!await canRead(ctx.user, ctx.tenant, copyId)) {
      throw failure(403, 'You are not permitted to read this translation.');
    }
    var copies = await call(ctx.db, 'retrieve', 'course', { _id: copyId, _tenantId: ctx.tenant }, { jsonOnly: true });
    if (!Array.isArray(copies) || copies.length !== 1) throw failure(404, 'Translation not found.');
    var metadata = copies[0]._translation;
    if (!metadata || String(metadata.sourceCourseId) !== ctx.sourceId) throw failure(404, 'Translation not found.');
    if (metadata.status !== 'awaiting_review' && metadata.status !== 'reviewed') {
      throw failure(409, 'This translation copy is incomplete and cannot be compared.');
    }
    var previous = await baseline.load(ctx.baselines, copyId);
    if (!previous) return { baselineAvailable: false };
    if (previous.courseId !== ctx.sourceId || previous.snapshot !== metadata.sourceSnapshot) {
      throw failure(409, 'The saved source baseline does not match this translation.');
    }
    var current = await sourceInventory(ctx);
    if (current.warnings.length) throw failure(422, 'The source has unmapped plugin data. Review its schemas before comparing translations.');
    baseline.changes(previous, current);
    var receipts = await resolutions.load(ctx.baselines, copyId, previous);
    var attempted = await resolutions.attempts(ctx.baselines, copyId, previous);
    var original = new Map(previous.fields.map(function(field) { return [field.id, field]; }));
    var effective = Object.assign({}, previous, { fields: previous.fields.map(function(field) {
      return receipts.has(field.id) ? receipts.get(field.id).field : field;
    }) });
    var differences = baseline.changes(effective, current), byId = new Map(), removed = [];
    differences.forEach(function(change) {
      if (change.current) byId.set(change.current.id, change);
      else removed.push(change);
    });
    var changes = [];
    current.fields.forEach(function(field) {
      var change = byId.get(field.id);
      if (!change && receipts.has(field.id)) change = { type: 'updated', previous: original.get(field.id), current: field };
      if (!change && attempted.has(field.id)) change = { type: 'tracking', previous: original.get(field.id), current: field };
      if (change) changes.push(change);
    });
    changes = changes.concat(removed);
    changes = await targets.attach(ctx.db, copies[0], changes);
    var mappings = targets.mappingFor(copies[0]);
    var matchingLanguage = await targetLanguageMatches(ctx, copies[0]);
    changes.forEach(function(change) {
      var field = change.current || change.previous, receipt = field && receipts.get(field.id);
      if (!receipt) { change.resolutionStatus = 'pending'; return; }
      var translation = change.translation || {};
      var targetId = mappings.get(field.recordType + ':' + field.recordId);
      var targetMatches = translation.status === 'available' &&
        resolutions.targetMatches(receipt, translation.value, targetId);
      change.targetChanged = translation.status === 'available' && !targetMatches;
      if (!resolutions.sourceMatches(receipt, change.current, current.sourceLanguage) || change.moved) {
        change.resolutionStatus = 'source_changed';
      } else if (!matchingLanguage || receipt.targetLanguage !== metadata.targetLanguage ||
          receipt.targetDirection !== metadata.direction || translation.status !== 'available' || !targetId) {
        change.resolutionStatus = 'unverified';
      } else {
        change.resolutionStatus = targetMatches ? 'updated' : 'target_changed';
      }
    });
    return { baselineAvailable: true, copy: copies[0], previous: previous, current: current,
      changes: changes, hasResolutions: receipts.size > 0 || attempted.size > 0 };
}

server.get('/translation-management/:tenant/:sourceId/:copyId/changes', function(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  context(req).then(async function(ctx) {
    var result = await comparison(ctx, req.params.copyId);
    if (!result.baselineAvailable) return res.json({ success: true, baselineAvailable: false });
    var editable = result.copy._translation.status === 'awaiting_review' &&
      result.previous.sourceLanguage === result.current.sourceLanguage &&
      await targetLanguageMatches(ctx, result.copy) &&
      await canUpdate(ctx.user, ctx.tenant, req.params.copyId);
    res.json({ success: true, baselineAvailable: true,
      sourceChanged: result.previous.snapshot !== result.current.snapshot ? true : result.hasResolutions ? null : false,
      sourceLanguageChanged: result.previous.sourceLanguage !== result.current.sourceLanguage,
      sourceSnapshot: result.current.snapshot, canUpdate: editable, changes: result.changes });
  }).catch(function(error) { sendError(res, error); });
});

server.post('/translation-management/:tenant/:sourceId/:copyId/field', function(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  context(req).then(async function(ctx) {
    var body = req.body || {}, copyId = req.params.copyId;
    if (!/^[a-f0-9]{64}$/.test(body.fieldId || '') || !/^[a-f0-9]{64}$/.test(body.sourceSnapshot || '') ||
        typeof body.expected !== 'string' || typeof body.value !== 'string') {
      throw failure(400, 'Refresh the comparison and provide a valid translated field.');
    }
    if (!await canRead(ctx.user, ctx.tenant, copyId) || !await canUpdate(ctx.user, ctx.tenant, copyId)) {
      throw failure(403, 'You are not permitted to update this translation.');
    }
    var result = await comparison(ctx, copyId);
    if (!result.baselineAvailable) throw failure(409, 'The original source baseline is unavailable.');
    if (result.copy._translation.status !== 'awaiting_review' ||
        result.previous.sourceLanguage !== result.current.sourceLanguage ||
        !await targetLanguageMatches(ctx, result.copy)) {
      throw failure(409, 'This translation cannot be updated from the comparison.');
    }
    if (body.sourceSnapshot !== result.current.snapshot) throw failure(409, 'The source changed. Refresh the comparison.');
    var change = result.changes.find(function(item) { return item.current && item.current.id === body.fieldId; });
    if (!change || !['changed', 'updated', 'tracking'].includes(change.type) || change.moved || !change.translation ||
        change.translation.status !== 'available' || change.translation.value !== body.expected) {
      throw failure(409, 'This field changed or cannot be safely mapped. Refresh the comparison.');
    }
    var field = change.current;
    if (/#\/id\//i.test(field.value) || /#\/id\//i.test(body.expected)) {
      throw failure(422, 'Fields containing page links must be edited in the translated course.');
    }
    var importedField = { id: field.id, recordType: field.recordType, recordId: field.recordId,
      location: field.location, path: field.path, source: field.value, target: body.value };
    translationImport.validate({ version: result.current.version, courseId: result.current.courseId,
      snapshot: result.current.snapshot, sourceLanguage: result.current.sourceLanguage, fields: [importedField] },
      Object.assign({}, result.current, { fields: [field] }));
    var location = await targets.locate(ctx.db, result.copy, change);
    if (!location) throw failure(409, 'This field can no longer be safely mapped.');
    var plugin = await new Promise(function(resolve, reject) {
      origin().contentmanager.getContentPlugin(location.type, function(error, value) {
        if (error) reject(error); else resolve(value);
      });
    });
    if (!await call(plugin, 'hasPermission', 'update', String(ctx.user._id), ctx.tenant,
      location.type === 'course' ? { _id: copyId } : { _id: location.id, _courseId: copyId })) {
      throw failure(403, 'You are not permitted to update this translated content.');
    }
    async function verifySource() {
      var source = await call(ctx.db, 'retrieve', 'course', { _id: ctx.sourceId, _tenantId: ctx.tenant }, { jsonOnly: true });
      if (!Array.isArray(source) || source.length !== 1) throw failure(409, 'The source course is no longer available.');
      ctx.source = source[0];
      var fresh = await sourceInventory(ctx);
      if (fresh.warnings.length || fresh.snapshot !== body.sourceSnapshot) {
        throw failure(409, 'The source changed. Refresh the comparison.');
      }
      var copies = await call(ctx.db, 'retrieve', 'course', { _id: copyId, _tenantId: ctx.tenant }, { jsonOnly: true });
      if (!Array.isArray(copies) || copies.length !== 1 ||
          JSON.stringify(copies[0]._translation) !== JSON.stringify(result.copy._translation) ||
          !await targetLanguageMatches(ctx, copies[0])) {
        throw failure(409, 'The translation relationship changed. Refresh the comparison.');
      }
    }
    await resolutions.begin(ctx.baselines, copyId, field.id);
    await translationUpdate.apply({ db: ctx.db, manager: origin().contentmanager, copy: result.copy,
      change: change, expected: body.expected, value: body.value, verifySource: verifySource });
    try { await verifySource(); }
    catch (error) {
      logger.log('error', 'Translation post-save verification failed' + (error.code ? ': ' + error.code : ''));
      throw failure(409, 'The field was saved, but the source or translation relationship may have changed. Refresh and review it.');
    }
    try { await resolutions.save(ctx.baselines, copyId, result.previous, result.current, field, location.id,
      body.value, result.copy._translation); }
    catch (error) {
      logger.log('error', 'Translation resolution could not be recorded' + (error.code ? ': ' + error.code : ''));
      throw failure(500, 'The field was saved, but its update status could not be recorded. Refresh and review it.');
    }
    res.json({ success: true });
  }).catch(function(error) { sendError(res, error, true); });
});
