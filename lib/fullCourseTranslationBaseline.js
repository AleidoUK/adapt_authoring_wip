// LICENCE https://github.com/adaptlearning/adapt_authoring/blob/master/LICENSE
var crypto = require('crypto');
var TextDecoder = require('util').TextDecoder;

var CHUNK_SIZE = 4 * 1024 * 1024;
var MAX_CHUNKS = 10000;

function identifier(value) {
  value = String(value);
  if (!/^[a-f0-9]{24}$/i.test(value)) throw new Error('Invalid translation baseline course identifier.');
  return value;
}

function prepare(inventory, importIssues) {
  if (!inventory || inventory.version !== 1 || !Array.isArray(inventory.fields) ||
      !Array.isArray(inventory.warnings) || inventory.warnings.length ||
      typeof inventory.sourceLanguage !== 'string' || !/^[a-f0-9]{64}$/.test(inventory.snapshot || '')) {
    throw new Error('A complete translation inventory is required for a source baseline.');
  }
  var sourceId = identifier(inventory.courseId);
  if (importIssues !== undefined && !Array.isArray(importIssues)) throw new Error('Invalid translation import issues.');
  importIssues = importIssues || [];
  var data = Buffer.from(JSON.stringify({ version: 1, courseId: sourceId, sourceLanguage: inventory.sourceLanguage,
    snapshot: inventory.snapshot, fields: inventory.fields, importIssues: importIssues }), 'utf8');
  var count = Math.ceil(data.length / CHUNK_SIZE);
  if (!count || count > MAX_CHUNKS) throw new Error('The translation source baseline exceeds the supported size.');
  return { data: data, sourceId: sourceId, snapshot: inventory.snapshot, chunks: count, issueCount: importIssues.length,
    digest: crypto.createHash('sha256').update(data).digest('hex') };
}

function prefix(copyId) { return identifier(copyId) + ':'; }

async function remove(collection, copyId) {
  var start = prefix(copyId);
  await collection.deleteMany({ _id: { $gte: start, $lt: identifier(copyId) + ';' } });
}

async function save(collection, copyId, baseline) {
  var start = prefix(copyId), attempt = crypto.randomBytes(16).toString('hex');
  var chunkPrefix = start + attempt + ':';
  try {
    for (var index = 0; index < baseline.chunks; index++) {
      await collection.insertOne({ _id: chunkPrefix + index,
        data: baseline.data.slice(index * CHUNK_SIZE, (index + 1) * CHUNK_SIZE) });
    }
    await collection.insertOne({ _id: start + 'manifest', sourceCourseId: baseline.sourceId,
      sourceSnapshot: baseline.snapshot, attempt: attempt, chunks: baseline.chunks,
      size: baseline.data.length, digest: baseline.digest, importIssueCount: baseline.issueCount });
  } catch (error) {
    try {
      await collection.deleteOne({ _id: start + 'manifest', attempt: attempt });
      await collection.deleteMany({ _id: { $gte: chunkPrefix, $lt: start + attempt + ';' } });
    }
    catch (cleanupError) {
      throw new Error('The source baseline could not be saved or its incomplete data removed.');
    }
    throw error;
  }
}

async function load(collection, copyId) {
  var start = prefix(copyId);
  var manifest = await collection.findOne({ _id: start + 'manifest' });
  if (!manifest) return null;
  if (!/^[a-f0-9]{32}$/.test(manifest.attempt || '') || !/^[a-f0-9]{64}$/.test(manifest.digest || '') ||
      !/^[a-f0-9]{64}$/.test(manifest.sourceSnapshot || '') || !Number.isInteger(manifest.chunks) ||
      manifest.chunks < 1 || manifest.chunks > MAX_CHUNKS || !Number.isSafeInteger(manifest.size) ||
      manifest.size < 1 || manifest.size > manifest.chunks * CHUNK_SIZE ||
      manifest.size <= (manifest.chunks - 1) * CHUNK_SIZE) {
    throw new Error('The translation source baseline manifest is invalid.');
  }
  identifier(manifest.sourceCourseId);
  var chunks = [];
  for (var index = 0; index < manifest.chunks; index++) {
    var chunk = await collection.findOne({ _id: start + manifest.attempt + ':' + index });
    var data = chunk && chunk.data;
    if (!Buffer.isBuffer(data) && data && typeof data.value === 'function') data = data.value(true);
    if (!Buffer.isBuffer(data) || data.length !== (index === manifest.chunks - 1 ?
      manifest.size - index * CHUNK_SIZE : CHUNK_SIZE)) {
      throw new Error('The translation source baseline is incomplete.');
    }
    chunks.push(data);
  }
  var bytes = Buffer.concat(chunks, manifest.size);
  if (crypto.createHash('sha256').update(bytes).digest('hex') !== manifest.digest) {
    throw new Error('The translation source baseline is corrupt.');
  }
  var baseline;
  try { baseline = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); }
  catch (error) { throw new Error('The translation source baseline is invalid.'); }
  if (!baseline || baseline.version !== 1 || baseline.courseId !== manifest.sourceCourseId ||
      baseline.snapshot !== manifest.sourceSnapshot || !Array.isArray(baseline.fields) ||
      baseline.importIssues !== undefined && !Array.isArray(baseline.importIssues) ||
      manifest.importIssueCount !== undefined && (!Number.isSafeInteger(manifest.importIssueCount) ||
        manifest.importIssueCount < 0 || !baseline.importIssues || manifest.importIssueCount !== baseline.importIssues.length)) {
    throw new Error('The translation source baseline metadata is inconsistent.');
  }
  return baseline;
}

function changes(baseline, inventory) {
  if (!baseline || !inventory || baseline.courseId !== inventory.courseId ||
      !Array.isArray(baseline.fields) || !Array.isArray(inventory.fields)) {
    throw new Error('The translation baseline does not belong to this source course.');
  }
  function byId(fields) {
    var result = new Map();
    fields.forEach(function(field) {
      if (!field || typeof field.id !== 'string' || typeof field.value !== 'string' ||
          !Array.isArray(field.location) || !Array.isArray(field.path) || result.has(field.id)) {
        throw new Error('The translation inventory contains invalid or duplicate fields.');
      }
      result.set(field.id, field);
    });
    return result;
  }
  var oldFields = byId(baseline.fields);
  byId(inventory.fields);
  var inactive = new Set(inventory.inactiveExtensionFields || []);
  var currentFields = inventory.fields.filter(function(field) {
    return !inactive.has(field.id) || oldFields.has(field.id);
  });
  var newFields = byId(currentFields), result = [];
  var oldPositions = new Map(), newPositions = new Map();
  baseline.fields.filter(function(field) { return newFields.has(field.id); }).forEach(function(field, index) {
    oldPositions.set(field.id, index);
  });
  currentFields.filter(function(field) { return oldFields.has(field.id); }).forEach(function(field, index) {
    newPositions.set(field.id, index);
  });
  currentFields.forEach(function(current) {
    var previous = oldFields.get(current.id);
    if (!previous) {
      result.push({ type: 'added', current: current });
      return;
    }
    if (previous.recordType !== current.recordType || previous.recordId !== current.recordId ||
        JSON.stringify(previous.path) !== JSON.stringify(current.path)) {
      throw new Error('The translation field mapping is inconsistent.');
    }
    var textChanged = previous.value !== current.value;
    var moved = JSON.stringify(previous.location) !== JSON.stringify(current.location) ||
      oldPositions.get(current.id) !== newPositions.get(current.id);
    if (textChanged || moved) {
      result.push({ type: textChanged ? 'changed' : 'moved', previous: previous, current: current, moved: moved });
    }
  });
  baseline.fields.forEach(function(previous) {
    if (!newFields.has(previous.id)) result.push({ type: 'removed', previous: previous });
  });
  return result;
}

module.exports = { prepare: prepare, save: save, load: load, remove: remove, changes: changes };
