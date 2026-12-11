// LICENCE https://github.com/adaptlearning/adapt_authoring/blob/master/LICENSE
var async = require('async');

var TYPES = ['course', 'config', 'contentobject', 'article', 'block', 'component'];

function invalidMapping() {
  var error = new Error('The translation content mapping is invalid. Open the translated course to review it manually.');
  error.statusCode = 409;
  return error;
}

function id(value) {
  return typeof value === 'string' && /^[a-f0-9]{24}$/i.test(value);
}

function mappingFor(copy) {
  var metadata = copy._translation || {};
  if (metadata.idMap === undefined) return new Map();
  if (!Array.isArray(metadata.idMap)) throw invalidMapping();
  var mappings = new Map(), sources = new Set(), copied = new Set();
  metadata.idMap.forEach(function(entry) {
    if (!entry || !TYPES.includes(entry.type) || !id(entry.sourceId) || !id(entry.copiedId)) {
      throw invalidMapping();
    }
    var key = entry.type + ':' + entry.sourceId;
    if (sources.has(entry.sourceId) || copied.has(entry.copiedId)) throw invalidMapping();
    if (entry.type === 'course' &&
        (entry.sourceId !== String(metadata.sourceCourseId) || entry.copiedId !== String(copy._id))) {
      throw invalidMapping();
    }
    mappings.set(key, entry.copiedId);
    sources.add(entry.sourceId);
    copied.add(entry.copiedId);
  });
  if (mappings.size && mappings.get('course:' + String(metadata.sourceCourseId)) !== String(copy._id)) {
    throw invalidMapping();
  }
  return mappings;
}

function safePath(path) {
  return Array.isArray(path) && path.length && path.every(function(key) {
    return typeof key === 'string' && key.length > 0 && !/^[0-9]+$/.test(key) &&
      !/[.$\0]/.test(key) && !['__proto__', 'prototype', 'constructor'].includes(key);
  });
}

function valueAt(record, path) {
  var value = record;
  for (var key of path) {
    if (Array.isArray(value)) return { status: 'manual' };
    if (!value || typeof value !== 'object' || !Object.prototype.hasOwnProperty.call(value, key)) {
      return { status: 'missing' };
    }
    value = value[key];
  }
  return typeof value === 'string' ? { status: 'available', value: value } : { status: 'missing' };
}

function editorTarget(type, id, record, path) {
  if (type === 'course') {
    return ['title', 'displayTitle', 'body', 'instruction'].includes(path[0]) ? { type: 'settings' } : null;
  }
  if (type === 'config') return { type: 'config' };
  if (type === 'contentobject') type = record._type;
  if (!['page', 'menu', 'article', 'block', 'component'].includes(type)) return null;
  return { type: type, id: id };
}

function retrieve(db, type, query) {
  return new Promise(function(resolve, reject) {
    db.retrieve(type, query, { jsonOnly: true }, function(error, records) {
      if (error) return reject(error);
      if (!Array.isArray(records) || records.length > 1) return reject(new Error('Invalid translated course records.'));
      resolve(records[0] || null);
    });
  });
}

async function locate(db, copy, change) {
  var field = change && change.current;
  if (!field || !['changed', 'updated', 'tracking'].includes(change.type) || change.moved || !safePath(field.path)) return null;
  var copiedId = mappingFor(copy).get(field.recordType + ':' + field.recordId);
  if (!copiedId) return null;
  var query = field.recordType === 'course' ?
    { _id: copiedId, _tenantId: copy._tenantId } : { _id: copiedId, _courseId: copy._id };
  var record = await retrieve(db, field.recordType, query);
  if (!record || valueAt(record, field.path).status !== 'available') return null;
  return { type: field.recordType, id: copiedId, record: record, path: field.path, query: query };
}

async function attach(db, copy, changes) {
  var mappings = mappingFor(copy), cache = new Map();
  return new Promise(function(resolve, reject) {
    async.mapLimit(changes, 8, function(change, done) {
      (async function() {
        var field = change.current;
        if (!['changed', 'updated', 'tracking'].includes(change.type) || change.moved || !field || !safePath(field.path)) {
          return Object.assign({}, change, { translation: { status: 'manual' } });
        }
        var copiedId = mappings.get(field.recordType + ':' + field.recordId);
        if (!copiedId) return Object.assign({}, change, { translation: { status: 'unmapped' } });
        var cacheKey = field.recordType + ':' + copiedId;
        if (!cache.has(cacheKey)) {
          var query = field.recordType === 'course' ?
            { _id: copiedId, _tenantId: copy._tenantId } : { _id: copiedId, _courseId: copy._id };
          cache.set(cacheKey, retrieve(db, field.recordType, query));
        }
        var record = await cache.get(cacheKey);
        var translation = record ? valueAt(record, field.path) : { status: 'missing' };
        if (record && translation.status === 'available') {
          translation.editorTarget = editorTarget(field.recordType, copiedId, record, field.path);
        }
        return Object.assign({}, change, { translation: translation });
      })().then(function(result) { done(null, result); }, done);
    }, function(error, results) { if (error) reject(error); else resolve(results); });
  });
}

module.exports = { attach: attach, locate: locate, mappingFor: mappingFor };
