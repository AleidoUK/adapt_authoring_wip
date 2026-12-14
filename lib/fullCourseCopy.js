var pageReferences = require('../plugins/content/course/pageReferences');

var CONTENT_TYPES = ['contentobject', 'article', 'block', 'component', 'config'];

function isReadyTranslation(status) {
  return ['ready', 'awaiting_review', 'reviewed'].includes(status);
}

function call(target, method) {
  var args = Array.prototype.slice.call(arguments, 2);
  return new Promise(function(resolve, reject) {
    args.push(function(error, result) {
      if (error) reject(error); else resolve(result);
    });
    target[method].apply(target, args);
  });
}

function object(record) {
  return record && typeof record.toObject === 'function' ? record.toObject() : record;
}

function orderedContentObjects(records, courseId) {
  var pending = records.slice(), ordered = [], parents = new Set([String(courseId)]);
  while (pending.length) {
    var before = pending.length;
    pending = pending.filter(function(record) {
      var item = object(record);
      if (!parents.has(String(item._parentId))) return true;
      ordered.push(record);
      parents.add(String(item._id));
      return false;
    });
    if (pending.length === before) throw new Error('Cannot copy detached or cyclic course pages and menus.');
  }
  return ordered;
}

function translationDetails(source, translation) {
  function invalid(message) {
    var error = new Error(message);
    error.statusCode = 422;
    return error;
  }
  if (!translation || !/^[a-f0-9]{64}$/.test(translation.sourceSnapshot || '') ||
      typeof translation.targetLanguage !== 'string' || !['ltr', 'rtl'].includes(translation.direction) ||
      typeof translation.verifySource !== 'function') {
    throw invalid('A source snapshot, target language and text direction are required for a translation copy.');
  }
  var language;
  try {
    language = Intl.getCanonicalLocales(translation.targetLanguage)[0];
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    throw invalid('The translation target language is invalid.');
  }
  if (!language) throw invalid('The translation target language is invalid.');
  return { sourceCourseId: String(source._id), sourceSnapshot: translation.sourceSnapshot,
    targetLanguage: language, direction: translation.direction, status: 'creating', idMap: [] };
}

function validateTranslation(source, translation) {
  var details = translationDetails(source, translation);
  if (source._translation) {
    var error = new Error('Translations must be linked to an original course.');
    error.statusCode = 422;
    throw error;
  }
  return details;
}

async function copy(options) {
  var source = object(options.source), db = options.db, user = options.user;
  if (!source || !source._id || !user || !user._id || typeof options.createCourse !== 'function') {
    throw new Error('A saved source course and authenticated creator are required.');
  }
  var translation = options.translation && validateTranslation(source, options.translation);
  var courseData = Object.assign({}, source);
  delete courseData._id;
  delete courseData._translation;
  courseData._hasPreview = false;
  courseData.title = 'Copy of ' + courseData.title;
  courseData.createdBy = user._id;
  if (translation) {
    courseData._isShared = false;
    courseData._shareWithUsers = [];
    courseData._translation = translation;
  }
  var created, mapping = [], ids = Object.create(null), pageIds = Object.create(null), copied = [], baselineTouched = false;
  function remember(type, oldId, newId) {
    var key = String(oldId);
    if (!oldId || !newId || Object.prototype.hasOwnProperty.call(ids, key)) {
      throw new Error('The course contains missing or duplicate content IDs.');
    }
    ids[key] = newId;
    mapping.push({ type: type, sourceId: key, copiedId: String(newId) });
  }
  try {
    created = await new Promise(function(resolve, reject) {
      options.createCourse(courseData, function(error, result) {
        if (error) {
          created = result;
          reject(error);
        } else resolve(result);
      });
    });
    if (!created || !created._id) throw new Error('The copied course could not be created.');
    if (translation && options.translation.onCreated) await options.translation.onCreated(created._id);
    remember('course', source._id, created._id);
    copied.push({ type: 'course', id: created._id, data: courseData });
    for (var type of CONTENT_TYPES) {
      var records = await call(db, 'retrieve', type, { _courseId: source._id });
      if (!Array.isArray(records)) throw new Error('Could not read course ' + type + ' records.');
      if (translation && type === 'config' && records.length !== 1) {
        throw new Error('The course must have exactly one configuration.');
      }
      if (type === 'contentobject') records = orderedContentObjects(records, source._id);
      for (var record of records) {
        var data = Object.assign({}, object(record));
        var oldId = data._id, oldParent = data._parentId;
        delete data._id;
        data._courseId = created._id;
        if (oldParent) {
          if (!Object.prototype.hasOwnProperty.call(ids, String(oldParent))) {
            throw new Error('Cannot copy ' + type + ' because its parent could not be mapped.');
          }
          data._parentId = ids[String(oldParent)];
        } else {
          delete data._parentId;
        }
        var newRecord = await call(db, 'create', type, data);
        remember(type, oldId, newRecord && newRecord._id);
        if (type === 'contentobject') pageIds[String(oldId)] = newRecord._id;
        copied.push({ type: type, id: newRecord._id, data: data });
      }
    }
    for (var entry of copied) {
      var updates = pageReferences.changes(entry.data, pageIds);
      if (!Object.keys(updates).length) continue;
      var updated = await call(db, 'update', entry.type, { _id: entry.id }, updates);
      if (!updated) throw new Error('Could not update copied ' + entry.type + ' page references.');
    }
    var assets = await call(db, 'retrieve', 'courseasset', { _courseId: source._id });
    if (!Array.isArray(assets)) throw new Error('Could not read course asset associations.');
    for (var assetRecord of assets) {
      var asset = Object.assign({}, object(assetRecord));
      var parent = ids[String(asset._contentTypeParentId)];
      var owner = ids[String(asset._contentTypeId)];
      if (!parent || !owner) {
        if (translation) throw new Error('A course asset association could not be mapped.');
        if (!parent) continue;
      }
      delete asset._id;
      asset._courseId = created._id;
      asset._contentTypeId = owner;
      asset._contentTypeParentId = parent;
      await call(db, 'create', 'courseasset', asset);
    }
    if (translation) {
      var config = mapping.find(function(item) { return item.type === 'config'; });
      var savedConfig = await call(db, 'update', 'config', { _id: config.copiedId, _courseId: created._id },
        { _defaultLanguage: translation.targetLanguage, _defaultDirection: translation.direction });
      if (!savedConfig || savedConfig._defaultLanguage !== translation.targetLanguage ||
          savedConfig._defaultDirection !== translation.direction) {
        throw new Error('The copied course language could not be updated.');
      }
      await options.translation.verifySource();
      if (options.translation.apply) {
        await options.translation.apply(mapping, pageIds);
        await options.translation.verifySource();
      }
      if (options.translation.saveBaseline) {
        baselineTouched = true;
        await options.translation.saveBaseline(created._id);
        await options.translation.verifySource();
      }
      translation = Object.assign({}, translation, { status: 'ready', idMap: mapping });
      var saved = await call(db, 'update', 'course', { _id: created._id }, { _translation: translation });
      var persisted = await call(db, 'retrieve', 'course', { _id: created._id }, { jsonOnly: true });
      var savedTranslation = Array.isArray(persisted) && persisted.length === 1 && persisted[0]._translation;
      if (!saved || !savedTranslation || savedTranslation.status !== 'ready' ||
          savedTranslation.sourceCourseId !== translation.sourceCourseId ||
          savedTranslation.targetLanguage !== translation.targetLanguage ||
          savedTranslation.direction !== translation.direction ||
          savedTranslation.sourceSnapshot !== translation.sourceSnapshot ||
          !Array.isArray(savedTranslation.idMap) || savedTranslation.idMap.length !== mapping.length ||
          mapping.some(function(item, index) {
            var actual = savedTranslation.idMap[index];
            return !actual || actual.type !== item.type || actual.sourceId !== item.sourceId ||
              actual.copiedId !== item.copiedId;
          })) {
        throw new Error('The copied course translation relationship could not be saved.');
      }
      created = saved;
    }
    return { course: created, idMap: mapping };
  } catch (error) {
    if (translation && created && created._id) {
      error.courseId = String(created._id);
      error.message += ' Incomplete translation copy: ' + error.courseId + '.';
      if (baselineTouched && options.translation.removeBaseline) {
        try { await options.translation.removeBaseline(created._id); }
        catch (cleanupError) {
          error.message += ' Its source baseline could not be removed; contact an administrator.';
        }
      }
      try {
        var failed = Object.assign({}, translation, { status: 'failed', idMap: mapping });
        var marked = await call(db, 'update', 'course', { _id: created._id }, { _translation: failed });
        var persistedFailure = await call(db, 'retrieve', 'course', { _id: created._id }, { jsonOnly: true });
        if (!marked || !Array.isArray(persistedFailure) || persistedFailure.length !== 1 ||
            !persistedFailure[0]._translation || persistedFailure[0]._translation.status !== 'failed') {
          throw new Error('The incomplete copy could not be marked as failed.');
        }
      } catch (markError) {
        error.message += ' The incomplete copy ' + String(created._id) +
          ' could not be marked as failed: ' + markError.message;
      }
    }
    throw error;
  }
}

module.exports = { copy: copy, validateTranslation: validateTranslation, isReadyTranslation: isReadyTranslation };
