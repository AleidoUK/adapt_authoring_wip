// LICENCE https://github.com/adaptlearning/adapt_authoring/blob/master/LICENSE
var crypto = require('crypto');

function hash(value) {
  return crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function prefix(copyId) {
  copyId = String(copyId);
  if (!/^[a-f0-9]{24}$/i.test(copyId)) throw new Error('Invalid translation resolution course identifier.');
  return copyId + ':resolution:';
}

function attemptPrefix(copyId) {
  return prefix(copyId).replace(':resolution:', ':resolution-attempt:');
}

function writeCount(result) {
  return result && result.matchedCount !== undefined ?
    result.matchedCount + (result.upsertedCount || 0) : result && result.result && result.result.n;
}

async function begin(collection, copyId, fieldId) {
  if (!/^[a-f0-9]{64}$/.test(fieldId || '')) throw new Error('Invalid translation resolution field identifier.');
  var result = await collection.updateOne({ _id: attemptPrefix(copyId) + fieldId },
    { $setOnInsert: { version: 1 } }, { upsert: true });
  if (writeCount(result) !== 1) throw new Error('The translation update could not be recorded.');
}

async function attempts(collection, copyId, previous) {
  var start = attemptPrefix(copyId), original = new Set(previous.fields.map(function(field) { return field.id; }));
  var records = await collection.find({ _id: { $gte: start, $lt: start + 'g' } }).toArray();
  if (!Array.isArray(records)) throw new Error('Translation update records could not be read.');
  var result = new Set();
  records.forEach(function(record) {
    var fieldId = typeof record._id === 'string' && record._id.slice(start.length);
    if (!fieldId || record._id !== start + fieldId || !/^[a-f0-9]{64}$/.test(fieldId) ||
        record.version !== 1 || !original.has(fieldId) || result.has(fieldId)) {
      throw new Error('A translation update record is corrupt or does not match the baseline.');
    }
    result.add(fieldId);
  });
  return result;
}

function fieldData(field) {
  if (!field || !/^[a-f0-9]{64}$/.test(field.id || '') ||
      typeof field.recordType !== 'string' || typeof field.recordId !== 'string' ||
      !Array.isArray(field.location) || !Array.isArray(field.path) || typeof field.value !== 'string') {
    throw new Error('The saved translation resolution field is invalid.');
  }
  return { id: field.id, recordType: field.recordType, recordId: field.recordId,
    location: field.location, path: field.path, value: field.value };
}

function signature(record) {
  var field = fieldData(record.field);
  return hash([record.version, record.sourceCourseId, record.originalSnapshot, record.sourceLanguage,
    field.id, field.recordType, field.recordId, field.location, field.path, field.value,
    record.targetId, record.targetLanguage, record.targetDirection, record.targetDigest]);
}

function sameIdentity(a, b) {
  return a.id === b.id && a.recordType === b.recordType && a.recordId === b.recordId &&
    JSON.stringify(a.path) === JSON.stringify(b.path);
}

async function load(collection, copyId, previous) {
  var start = prefix(copyId), original = new Map(), resolutions = new Map();
  previous.fields.forEach(function(field) {
    if (original.has(field.id)) throw new Error('The original translation baseline contains duplicate fields.');
    original.set(field.id, field);
  });
  var records = await collection.find({ _id: { $gte: start, $lt: start + 'g' } }).toArray();
  if (!Array.isArray(records)) throw new Error('Translation resolutions could not be read.');
  records.forEach(function(record) {
    var field = fieldData(record.field), old = original.get(field.id);
    if (record._id !== start + field.id || record.version !== 1 || record.sourceCourseId !== previous.courseId ||
        record.originalSnapshot !== previous.snapshot || typeof record.sourceLanguage !== 'string' ||
        typeof record.targetLanguage !== 'string' || !['ltr', 'rtl'].includes(record.targetDirection) ||
        !/^[a-f0-9]{24}$/i.test(record.targetId || '') || !/^[a-f0-9]{64}$/.test(record.targetDigest || '') ||
        !/^[a-f0-9]{64}$/.test(record.digest || '') || record.digest !== signature(record) ||
        !old || !sameIdentity(field, old) || resolutions.has(field.id)) {
      throw new Error('The saved translation resolution is corrupt or does not match the baseline.');
    }
    resolutions.set(field.id, record);
  });
  return resolutions;
}

async function save(collection, copyId, previous, current, field, targetId, targetValue, metadata) {
  field = fieldData(field);
  if (!/^[a-f0-9]{24}$/i.test(targetId || '') || typeof targetValue !== 'string' ||
      !current || current.courseId !== previous.courseId || typeof current.sourceLanguage !== 'string' ||
      !metadata || typeof metadata.targetLanguage !== 'string' || !['ltr', 'rtl'].includes(metadata.direction)) {
    throw new Error('The translation resolution cannot be recorded.');
  }
  var record = { version: 1, sourceCourseId: previous.courseId, originalSnapshot: previous.snapshot,
    sourceLanguage: current.sourceLanguage, field: field, targetId: targetId,
    targetLanguage: metadata.targetLanguage, targetDirection: metadata.direction, targetDigest: hash(targetValue) };
  record.digest = signature(record);
  var result = await collection.updateOne({ _id: prefix(copyId) + field.id }, { $set: record }, { upsert: true });
  if (writeCount(result) !== 1) throw new Error('The translation resolution could not be recorded.');
}

function sourceMatches(record, field, language) {
  return !!field && language === record.sourceLanguage &&
    hash(fieldData(field)) === hash(fieldData(record.field));
}

function targetMatches(record, value, targetId) {
  return typeof value === 'string' && targetId === record.targetId && hash(value) === record.targetDigest;
}

module.exports = { begin: begin, attempts: attempts, load: load, save: save,
  sourceMatches: sourceMatches, targetMatches: targetMatches, prefix: prefix, attemptPrefix: attemptPrefix };
