// LICENCE https://github.com/adaptlearning/adapt_authoring/blob/master/LICENSE
var targets = require('./fullCourseTranslationTargets');
var util = require('util');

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

function valueAt(record, path) {
  return path.reduce(function(value, key) {
    return value && Object.prototype.hasOwnProperty.call(value, key) ? value[key] : undefined;
  }, record);
}

async function apply(options) {
  var location = await targets.locate(options.db, options.copy, options.change);
  if (!location) throw failure(409, 'This field can no longer be safely mapped. Refresh the comparison.');
  var model = options.db.getModel(location.type);
  if (!model) throw new Error('The translation content model is unavailable.');
  var doc = await call(model, 'findOne', location.query);
  if (!doc) throw failure(409, 'The translated record no longer exists. Refresh the comparison.');
  var original = doc.toObject(), path = location.path, root = path[0];
  if (['_id', '_tenantId', '_courseId', '_parentId', '_type', '_translation', '_isShared',
    '_shareWithUsers', '_defaultLanguage', '_defaultDirection', 'createdAt', 'createdBy',
    'updatedAt', 'updatedBy', '__v'].includes(root)) {
    throw failure(422, 'This field must be edited in the translated course.');
  }
  if (valueAt(original, path) !== options.expected) {
    throw failure(409, 'The translated field has changed. Refresh the comparison before editing.');
  }
  var guard = {};
  guard[root] = original[root];
  if (location.type === 'course') guard._tenantId = original._tenantId;
  else guard._courseId = original._courseId;
  doc.set(path.join('.'), options.value);
  doc.markModified(path.join('.'));
  doc.set('updatedAt', new Date());
  var delta = { _id: doc._id };
  if (location.type !== 'course') delta._courseId = original._courseId;
  delta[root] = doc.toObject()[root];
  var search = { _id: doc._id }, args = [search, delta];
  var manager = options.manager, preStarted = false, saved = false;
  try {
    preStarted = true;
    var transformed = await call(manager, 'processContentHooks', 'update', location.type, args, { when: 'pre' });
    if (!transformed || !transformed[0] || String(transformed[0]._id) !== String(search._id) ||
        !transformed[1] || !util.isDeepStrictEqual(transformed[1][root], doc.toObject()[root]) ||
        String(transformed[1]._id) !== String(doc._id) ||
        location.type !== 'course' && String(transformed[1]._courseId) !== String(original._courseId) ||
        Object.keys(transformed[1]).some(function(key) { return ![root, '_id', '_courseId'].includes(key); })) {
      throw new Error('A content hook changed the requested translation update.');
    }
    await options.verifySource();
    doc.$where = guard;
    var result;
    try { result = await call(doc, 'save'); }
    catch (error) {
      if (error.name === 'DocumentNotFoundError' || error.name === 'VersionError') {
        throw failure(409, 'The translated record changed while saving. Refresh the comparison.');
      }
      throw error;
    }
    saved = true;
    if (!result) throw new Error('The translated field could not be verified.');
    await call(manager, 'processContentHooks', 'update', location.type, result, { when: 'post' });
    if (valueAt(result.toObject(), path) !== options.value) throw new Error('The translated field could not be verified.');
    return result;
  } catch (error) {
    if (preStarted && !saved) {
      try { await call(manager, 'processContentHooks', 'update', location.type, args, { when: 'abort' }); }
      catch (cleanupError) {
        throw new Error('The field was not saved and the audit preparation could not be cleared.');
      }
    }
    if (saved) {
      throw new Error('The field may have been saved, but final processing failed. Refresh before retrying.');
    }
    throw error;
  }
}

module.exports = { apply: apply };
