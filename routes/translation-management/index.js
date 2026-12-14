// LICENCE https://github.com/adaptlearning/adapt_authoring/blob/master/LICENSE
var server = module.exports = require('express')();
var async = require('async');
var archiver = require('archiver');
var crypto = require('crypto');
var fs = require('fs-extra');
var path = require('path');
var configuration = require('../../lib/configuration');
var database = require('../../lib/database');
var permissions = require('../../lib/permissions');
var usermanager = require('../../lib/usermanager');
var logger = require('../../lib/logger');
var helpers = require('../../lib/helpers');
var Constants = require('../../lib/outputmanager').Constants;
var origin = require('../../');
var inventory = require('../../lib/fullCourseTranslationInventory');
var baseline = require('../../lib/fullCourseTranslationBaseline');
var targets = require('../../lib/fullCourseTranslationTargets');
var translationImport = require('../../lib/fullCourseTranslationImport');
var translationUpdate = require('../../lib/fullCourseTranslationUpdate');
var resolutions = require('../../lib/fullCourseTranslationResolution');
var isReadyTranslation = require('../../lib/fullCourseCopy').isReadyTranslation;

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

async function describeTranslation(ctx, copy, current) {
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
    status: isReadyTranslation(metadata.status) ? 'ready' : metadata.status,
    baselineStatus: baselineStatus, sourceChanged: sourceChanged,
    importIssueCount: baselineStatus === 'available' && Number.isSafeInteger(manifest.importIssueCount) &&
      manifest.importIssueCount > 0 ? manifest.importIssueCount : 0 };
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
    var translations = await mapLimit(visible, function(copy) { return describeTranslation(ctx, copy, current); });
    translations.sort(function(a, b) {
      return (a.title || '').localeCompare(b.title || '') || a.id.localeCompare(b.id);
    });
    res.json({ success: true, isTranslation: false, sourceWarnings: current.warnings.length > 0, translations: translations });
  }).catch(function(error) { sendError(res, error); });
});

async function outputVersions(req) {
    var opened = await context(req);
    var sourceId = opened.source._translation && String(opened.source._translation.sourceCourseId);
    if (sourceId && /^[a-f0-9]{24}$/i.test(sourceId) &&
        !await canRead(opened.user, opened.tenant, sourceId)) return { ctx: opened, versions: [] };
    var ctx = sourceId ? await context({ params: { tenant: opened.tenant, sourceId: sourceId } }) : opened;
    if (ctx.source._translation) throw failure(409, 'The original course is not available.');
    var candidates = await call(ctx.db, 'retrieve', 'course',
      { _tenantId: ctx.tenant, '_translation.sourceCourseId': ctx.sourceId }, { jsonOnly: true });
    if (!Array.isArray(candidates)) throw new Error('Invalid translation records.');
    var copies = (await mapLimit(candidates, async function(copy) {
      if (!copy._translation || String(copy._translation.sourceCourseId) !== ctx.sourceId ||
          !isReadyTranslation(copy._translation.status)) return null;
      if (!await canRead(ctx.user, ctx.tenant, String(copy._id))) return null;
      return await targetLanguageMatches(ctx, copy) ? copy : null;
    })).filter(Boolean);
    if (!copies.length) return { ctx: ctx, versions: [] };
    var configs = await call(ctx.db, 'retrieve', 'config', { _courseId: ctx.source._id }, { jsonOnly: true });
    if (!Array.isArray(configs) || configs.length !== 1 ||
        typeof configs[0]._defaultLanguage !== 'string' ||
        !['ltr', 'rtl'].includes(configs[0]._defaultDirection)) {
      throw failure(422, 'The original course has an invalid language configuration.');
    }
    try {
      if (!Intl.getCanonicalLocales(configs[0]._defaultLanguage).length) throw new RangeError();
    } catch (error) {
      if (!(error instanceof RangeError)) throw error;
      throw failure(422, 'The original course has an invalid language configuration.');
    }
    var current = await sourceInventory(ctx);
    var translations = await mapLimit(copies, async function(copy) {
      var details = await describeTranslation(ctx, copy, current);
      return { id: details.id, title: details.title, language: details.language,
        direction: copy._translation.direction, original: false, sourceChanged: details.sourceChanged };
    });
    translations.sort(function(a, b) { return a.title.localeCompare(b.title) || a.id.localeCompare(b.id); });
    var versions = [{ id: ctx.sourceId, title: typeof ctx.source.title === 'string' ? ctx.source.title : '',
      language: configs[0]._defaultLanguage, direction: configs[0]._defaultDirection, original: true }]
      .concat(translations);
    return { ctx: ctx, versions: versions, openedTitle: opened.source.title };
}

server.get('/translation-management/:tenant/:sourceId/output-versions', function(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  outputVersions(req).then(function(result) {
    res.json({ success: true, versions: result.versions });
  }).catch(function(error) { sendError(res, error); });
});

function archivePackages(filename, packages) {
  return new Promise(function(resolve, reject) {
    var output = fs.createWriteStream(filename), archive = archiver('zip'), finished = false;
    function fail(error) {
      if (finished) return;
      finished = true;
      archive.abort();
      output.destroy();
      reject(error);
    }
    output.on('error', fail);
    archive.on('error', fail);
    archive.on('warning', fail);
    output.on('close', function() {
      if (finished) return;
      finished = true;
      resolve();
    });
    archive.pipe(output);
    packages.forEach(function(item) { archive.file(item.filename, { name: item.name }); });
    archive.finalize();
  });
}

server.post('/translation-management/:tenant/:sourceId/output', function(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  var jobs = [];
  var disconnected = false;
  res.on('close', function() { disconnected = true; });
  async function cleanup() {
    for (var job of jobs) {
      try { await fs.remove(job); }
      catch (error) { logger.log('error', 'Could not remove output job: ' + error.message); }
    }
  }
  async function allocate(tenant) {
    var workId = crypto.randomBytes(16).toString('hex');
    var parent = path.join(configuration.tempDir, configuration.getConfig('masterTenantID'),
      Constants.Folders.Framework, Constants.Folders.AllCourses, tenant);
    var outputParent = path.join(configuration.tempDir, configuration.getConfig('masterTenantID'), 'multilingual-output');
    await fs.ensureDir(parent);
    await fs.ensureDir(outputParent);
    var folder = path.join(outputParent, workId);
    await fs.mkdir(folder);
    jobs.push(folder);
    var buildFolder = path.join(parent, 'multilingual-' + workId);
    await fs.mkdir(buildFolder);
    jobs.push(buildFolder);
    return { id: workId, folder: folder, buildFolder: buildFolder };
  }
  async function authorize(ctx, selected, kind) {
    for (var version of selected) {
      if (!await canRead(ctx.user, ctx.tenant, version.id)) throw failure(403, 'You are not permitted to read a selected course.');
      if (kind === 'publish') {
        var resource = permissions.buildResourceString(ctx.tenant, '/api/output/adapt/publish/' + version.id);
        if (!await call(permissions, 'hasPermission', String(ctx.user._id), 'read', resource)) {
          throw failure(403, 'You are not permitted to publish a selected course.');
        }
      } else if (!await call(helpers, 'hasCoursePermission', '', String(ctx.user._id), ctx.tenant, { _id: version.id })) {
        throw failure(403, 'You are not permitted to export a selected course.');
      }
    }
  }
  (async function() {
    var body = req.body || {};
    if (!['publish', 'export'].includes(body.kind) || !['combined', 'separate'].includes(body.mode) ||
        !Array.isArray(body.ids) || !body.ids.length ||
        body.ids.some(function(id) { return typeof id !== 'string' || !/^[a-f0-9]{24}$/i.test(id); }) ||
        new Set(body.ids.map(function(id) { return id.toLowerCase(); })).size !== body.ids.length) {
      throw failure(400, 'Select one or more valid course languages.');
    }
    if (configuration.getConfig('outputPlugin') !== 'adapt') {
      throw failure(422, 'This output plugin does not support multilingual packages.');
    }
    var available = await outputVersions(req);
    var selected = body.ids.map(function(id) {
      return available.versions.find(function(version) { return version.id === id; });
    });
    if (selected.some(function(version) { return !version; })) {
      throw failure(409, 'A selected language is unavailable. Refresh the selection.');
    }
    await authorize(available.ctx, selected, body.kind);
    var plugin = await call(origin().outputmanager, 'getOutputPlugin', 'adapt');
    var groups = body.mode === 'combined' ? [selected] : selected.map(function(version) { return [version]; });
    var packages = [];
    for (var group of groups) {
      var job = await allocate(available.ctx.tenant);
      var options = { workId: job.id };
      if (group.length > 1) options.multilingual = group.map(function(version) {
        return { id: version.id, language: version.language, direction: version.direction };
      });
      var result = await new Promise(function(resolve, reject) {
        function done(error, data) { if (error) reject(error); else resolve(data); }
        if (body.kind === 'publish') plugin.publish(group[0].id, Constants.Modes.Publish, null, null, done, options);
        else plugin.export(group[0].id, null, null, done, options);
      });
      if (!result || typeof result.filename !== 'string' ||
          path.dirname(result.filename) !== (body.kind === 'publish' ? job.buildFolder : job.folder)) {
        throw new Error('Output package location is invalid.');
      }
      var packageName = helpers.slugify(group[0].title) || 'course';
      if (body.kind === 'export') packageName += '-export';
      packages.push({ filename: result.filename,
        name: packageName + '-' + group[0].language + '-' + group[0].id + '.zip' });
    }
    var latest = await outputVersions(req);
    if (selected.some(function(version) {
      return !latest.versions.some(function(item) {
        return item.id === version.id && item.language === version.language && item.direction === version.direction &&
          (version.original || version.sourceChanged !== false || item.sourceChanged === false);
      });
    })) throw failure(409, 'A selected language changed while the package was being generated.');
    await authorize(latest.ctx, selected, body.kind);
    var download = packages[0].filename;
    if (packages.length > 1) {
      var bundle = await allocate(available.ctx.tenant);
      download = path.join(bundle.folder, 'packages.zip');
      await archivePackages(download, packages);
    }
    if (disconnected || res.destroyed) throw new Error('The output download was cancelled.');
    var downloadName = helpers.slugify(available.openedTitle) || 'course';
    if (body.kind === 'export') downloadName += '-export';
    res.download(download, downloadName + '_langs.zip', function(error) {
      if (error) {
        logger.log('error', 'Output download failed: ' + error.message);
        if (!res.headersSent) res.status(500).json({ success: false, message: 'The output could not be downloaded.' });
        else res.destroy(error);
      }
      cleanup();
    });
  })().catch(async function(error) {
    await cleanup();
    if (disconnected || res.destroyed) {
      logger.log('error', 'Multilingual output ended after the client disconnected: ' + (error.message || error));
      return;
    }
    if (error.statusCode) return res.status(error.statusCode).json({ success: false, message: error.message });
    logger.log('error', 'Multilingual output failed: ' + (error.message || error));
    res.status(500).json({ success: false, message: 'The output could not be generated. Please try again or contact an administrator.' });
  });
});

function reportCell(value) {
  value = String(value == null ? '' : value);
  if (/^[\t\r\n]/.test(value) || /^\s*[=+\-@]/.test(value)) value = "'" + value;
  return '"' + value.replace(/"/g, '""') + '"';
}

server.get('/translation-management/:tenant/:sourceId/:copyId/import-issues', function(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  context(req).then(async function(ctx) {
    if (ctx.source._translation) throw failure(422, 'Open the original course to access the import report.');
    var copyId = req.params.copyId;
    if (!await canRead(ctx.user, ctx.tenant, copyId)) throw failure(403, 'You are not permitted to read this translation.');
    var copies = await call(ctx.db, 'retrieve', 'course', { _id: copyId, _tenantId: ctx.tenant }, { jsonOnly: true });
    if (!Array.isArray(copies) || copies.length !== 1 || !copies[0]._translation ||
        String(copies[0]._translation.sourceCourseId) !== ctx.sourceId) throw failure(404, 'Translation not found.');
    if (!isReadyTranslation(copies[0]._translation.status)) throw failure(409, 'This translation copy is incomplete.');
    var saved = await baseline.load(ctx.baselines, copyId);
    if (!saved || saved.courseId !== ctx.sourceId || saved.snapshot !== copies[0]._translation.sourceSnapshot) {
      throw failure(409, 'The saved import report is unavailable.');
    }
    var mappings = targets.mappingFor(copies[0]);
    var rows = [['reason', 'source_record_type', 'source_record_id', 'translated_record_id',
      'source_location', 'field_path', 'source_at_import', 'translation_at_import',
      'expected_markup', 'imported_markup', 'expected_text_tokens', 'imported_text_tokens',
      'expected_attribute_tokens', 'imported_attribute_tokens']];
    (saved.importIssues || []).forEach(function(issue) {
      var copiedId = mappings.get(issue.recordType + ':' + issue.recordId);
      if (!copiedId) throw failure(409, 'An import report field cannot be mapped to the translated course.');
      function attributeTokens(parts) {
        return parts.attributeTokens.reduce(function(all, tokens) { return all.concat(tokens); }, []).join('\n');
      }
      rows.push(['Missing formatting, links or placeholders', issue.recordType, issue.recordId, copiedId,
        JSON.stringify(issue.location), JSON.stringify(issue.path), issue.source, issue.target,
        issue.expected.tags.join('\n'), issue.actual.tags.join('\n'),
        issue.expected.tokens.join('\n'), issue.actual.tokens.join('\n'),
        attributeTokens(issue.expected), attributeTokens(issue.actual)]);
    });
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="translation-import-issues-' + copyId + '.csv"');
    res.send('\uFEFF' + rows.map(function(row) { return row.map(reportCell).join(','); }).join('\r\n') + '\r\n');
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
    if (!isReadyTranslation(metadata.status)) {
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
    var editable = isReadyTranslation(result.copy._translation.status) &&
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
    if (!isReadyTranslation(result.copy._translation.status) ||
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
