// LICENCE https://github.com/adaptlearning/adapt_authoring/blob/master/LICENSE
/**
 * Course Content plugin type
 */

var contentmanager = require('../../../lib/contentmanager'),
    tenantmanager = require('../../../lib/tenantmanager'),
    ContentPlugin = contentmanager.ContentPlugin,
    ContentPermissionError = contentmanager.errors.ContentPermissionError,
    configuration = require('../../../lib/configuration'),
    permissions = require('../../../lib/permissions'),
    usermanager = require('../../../lib/usermanager'),
    util = require('util'),
    path = require('path'),
    async = require('async'),
    origin = require('../../../'),
    rest = require('../../../lib/rest'),
    _ = require('underscore'),
    logger = require('../../../lib/logger'),
    database = require('../../../lib/database'),
    helpers = require('../../../lib/helpers'),
    wordcount = require('../../../lib/lightcoursewordcount'),
    fullCourseCopy = require('../../../lib/fullCourseCopy'),
    translationInventory = require('../../../lib/fullCourseTranslationInventory'),
    translationImport = require('../../../lib/fullCourseTranslationImport'),
    translationBaseline = require('../../../lib/fullCourseTranslationBaseline'),
    azureCourseTranslation = require('../../../lib/azureCourseTranslation'),
    lightcourseValidation = require('../../../lib/lightcourse/validation');


function CourseContent () {
}

util.inherits(CourseContent, ContentPlugin);

CourseContent.prototype.prepareDatabaseSchema = function(schema) {
  if (!schema.properties || typeof schema.properties !== 'object') {
    throw new Error('The course database schema has no properties.');
  }
  var existing = schema.properties._translation;
  if (existing && (existing.type !== 'object' || existing.editorOnly !== true)) {
    throw new Error('The course database schema has incompatible translation metadata.');
  }
  schema.properties._translation = existing || { type: 'object', editorOnly: true };
  var courseCheck = schema.properties._courseCheck;
  if (courseCheck && (courseCheck.type !== 'object' || courseCheck.editorOnly !== true)) {
    throw new Error('The course database schema has incompatible course check metadata.');
  }
  schema.properties._courseCheck = courseCheck || { type: 'object', editorOnly: true };
};

var DASHBOARD_COURSE_FIELDS = [
    '_id', '_tenantId', '_type', '_isShared', 'title', 'heroImage',
    'updatedAt', 'updatedBy', 'createdAt', 'createdBy', 'tags', '_shareWithUsers',
    '_translation.targetLanguage'
];

function addTranslationLanguages(courses, callback) {
  var sourceIds = courses.filter(function(course) { return !course._translation; })
    .map(function(course) { return String(course._id); });
  if (!sourceIds.length) return callback(null, courses);
  var user = usermanager.getCurrentUser();
  var tenant = String(user.tenant._id);
  database.getDatabase(function(error, db) {
    if (error) return callback(error);
    db.retrieve('course', { _tenantId: tenant, '_translation.sourceCourseId': { $in: sourceIds } },
      { jsonOnly: true, fields: '_id _translation.sourceCourseId _translation.targetLanguage _translation.status' },
      function(error, candidates) {
        if (error) return callback(error);
        if (!Array.isArray(candidates)) return callback(new Error('Invalid linked translation records.'));
        async.mapLimit(candidates, 8, function(copy, next) {
          var metadata = copy._translation;
          if (!metadata || !sourceIds.includes(String(metadata.sourceCourseId)) ||
              !fullCourseCopy.isReadyTranslation(metadata.status) ||
              typeof metadata.targetLanguage !== 'string' || !metadata.targetLanguage) return next(null, null);
          var resource = permissions.buildResourceString(tenant, '/api/content/course/' + copy._id);
          permissions.hasPermission(String(user._id), 'read', resource, function(error, allowed) {
            if (error) return next(error);
            if (!allowed) return next(null, null);
            helpers.hasCoursePermission('retrieve', String(user._id), tenant, { _id: copy._id }, function(error, allowed) {
              if (error) return next(error);
              next(null, allowed ? metadata : null);
            });
          });
        }, function(error, visible) {
          if (error) return callback(error);
          courses.forEach(function(course) {
            var languages = visible.filter(function(metadata) {
              return metadata && String(metadata.sourceCourseId) === String(course._id);
            }).map(function(metadata) { return metadata.targetLanguage; });
            if (languages.length) course.translationLanguages = Array.from(new Set(languages)).sort();
          });
          callback(null, courses);
        });
      });
  }, tenant);
}

function dashboardLanguages(req, res, shared) {
  var user = usermanager.getCurrentUser();
  var tenant = String(user.tenant._id);
  var query = shared ? { _tenantId: tenant, $or: [{ _shareWithUsers: req.user._id }, { _isShared: true }] } :
    { _tenantId: tenant, createdBy: req.user._id };
  new CourseContent().retrieve(query, { fields: '_id _tenantId createdBy _isShared _shareWithUsers', jsonOnly: true },
    function(error, courses) {
      if (error) return res.status(500).json({ success: false, message: 'Could not load course languages.' });
      var ids = courses.map(function(course) { return course._id; });
      if (!ids.length) return res.status(200).json({ languages: [] });
      database.getDatabase(function(error, db) {
        if (error) return res.status(500).json({ success: false, message: 'Could not load course languages.' });
        db.retrieve('config', { _courseId: { $in: ids } }, { jsonOnly: true, fields: '_defaultLanguage' },
          function(error, configs) {
            if (error) return res.status(500).json({ success: false, message: 'Could not load course languages.' });
            var languages = configs.map(function(config) {
              return typeof config._defaultLanguage === 'string' ? config._defaultLanguage.trim().toLowerCase() : '';
            }).filter(function(language) {
              return language.length <= 64 && /^[a-z0-9]{1,8}(?:-[a-z0-9]{1,8})*$/.test(language);
            });
            res.status(200).json({ languages: Array.from(new Set(languages)).sort() });
          });
      }, tenant);
    });
}

function doQuery(req, res, andOptions, next) {
  if(!next) {
    next = andOptions;
    andOptions = [];
  }
  const options = Object.assign({}, req.body, req.query);
  options.search = Object.assign({}, req.body.search, req.query.search);
  const search = options.search || {};
  const orList = [];
  const andList = [];
  var language = options.language;
  if (language !== undefined && language !== '' &&
      (typeof language !== 'string' || !/^[a-z0-9]{1,8}(?:-[a-z0-9]{1,8})*$/i.test(language) || language.length > 64)) {
    return res.status(400).json({ success: false, message: 'Invalid course language.' });
  }
  async.each(Object.keys(search), function (key, nextKey) {
    // Convert string -> regex, special case $or should be within $and
    if ('string' === typeof search[key] && key !== "$or") {
      orList.push({ [key]: new RegExp(search[key], 'i') });
    } else {
      andList.push({ [key]: search[key] });
    }
    nextKey();
  }, function () {
    const query = {};

    if (orList.length) query.$or = orList;
    if(andList.length || andOptions.length) query.$and = andList.concat(andOptions);

    options.fields = DASHBOARD_COURSE_FIELDS.join(' ');
    options.populate = Object.assign({ 'createdBy': 'email firstName lastName' }, options.populate);
    options.jsonOnly = true;

    function retrieveCourses() {
      new CourseContent().retrieve(query, options, function (err, results) {
        if (err) return res.status(500).json(err);
        addTranslationLanguages(results, function(error, courses) {
          if (error) return res.status(500).json(error);
          return res.status(200).json(courses);
        });
      });
    }
    if (!language) return retrieveCourses();
    var tenant = String(usermanager.getCurrentUser().tenant._id);
    database.getDatabase(function(error, db) {
      if (error) return res.status(500).json({ success: false, message: 'Could not filter courses by language.' });
      db.retrieve('config', { _defaultLanguage: new RegExp('^\\s*' + language + '\\s*$', 'i') },
        { jsonOnly: true, fields: '_courseId' }, function(error, configs) {
          if (error) return res.status(500).json({ success: false, message: 'Could not filter courses by language.' });
          query._id = { $in: configs.map(function(config) { return config._courseId; }) };
          retrieveCourses();
        });
    }, tenant);
  });
}
/**
 * essential setup
 *
 * @api private
 */
function initialize () {
  var self = this;
  var app = origin();
  app.once('serverStarted', function(server) {
    ['create', 'update'].forEach(function(action) {
      app.contentmanager.addContentHook(action, 'course', { when: 'pre' }, function(data, next) {
        var value = action === 'create' ? data[0] : data[1];
        if (value && Object.prototype.hasOwnProperty.call(value, '_courseCheck')) {
          var validationError = lightcourseValidation.validateLanguage(value._courseCheck);
          if (validationError) return next(new Error(validationError));
        }
        if (value && Object.prototype.hasOwnProperty.call(value, '_translation')) {
          return next(new Error('Translation metadata can only be changed by the translation service.'));
        }
        next(null, data);
      });
    });
    // force search to use only courses created by current user
    rest.get('/my/course', (req, res, next) => doQuery(req, res, [{ createdBy: req.user._id }], next));
    rest.get('/my/course/languages', (req, res) => dashboardLanguages(req, res, false));
    rest.get('/shared/course/languages', (req, res) => dashboardLanguages(req, res, true));
    // Only return courses which have been shared
    rest.get('/shared/course', (req, res, next) => {
      req.body.search = Object.assign({}, req.body.search, { $or: [{ _shareWithUsers: req.user._id }, { _isShared: true }] });
      doQuery(req, res, next);
    });
    /**
     * API Endpoint to duplicate a course
     *
     * @fires ~courseDuplicated
     */
    // add course duplicate route - @TODO - Restrict access to this!
    rest.get('/duplicatecourse/:id', function (req, res, next) {
      duplicate({_id: req.params.id}, function (error, newCourse) {
        if (error) {
          res.statusCode = 400;
          return res.json({success: false, message: error.message});
        }
        /**
         * @event courseDuplicated
         * @type object
         */
        app.emit('courseDuplicated', newCourse);
        res.statusCode = 200;
        return res.json({success: true, newCourseId: newCourse._id});
      });
    });

    /**
     * GET /api/content/course/:id/wordcount - full-course equivalent of the light course
     * word-count endpoints, per docs/LIGHT_COURSE_PHASE5_WORDCOUNTS_EXPORTS.md: reuses
     * lib/lightcoursewordcount.js's shared service and this plugin's own hasPermission, so full
     * course editors get this without any light-role grant and without widening light-role
     * access (the Light Editor role has no permission on `/api/content/component/*` or
     * `/api/content/course/*`, so this endpoint simply isn't reachable for that role at all).
     *
     * Scoped to per-component/"screen" counts only for this pass - course-level translatable
     * content from extensions patching the real course schema (glossary/resources etc.) would
     * need the same enabled-extension-aware schema resolution the frontend's Schemas()/
     * Scaffold.buildForm() wrapper does (confirmed in Phase 3/4 as a non-trivial,
     * Origin.editor.data-dependent piece of logic) - left for a future pass if real usage shows
     * full-course editors need that level of detail too.
     */
    rest.get('/content/course/:id/wordcount', function (req, res, next) {
      var user = usermanager.getCurrentUser();
      database.getDatabase(function (error, db) {
        if (error) {
          res.statusCode = 500;
          return res.json({ success: false, message: error.message });
        }
        db.retrieve('course', { _id: req.params.id }, { jsonOnly: true }, function (err, courseResults) {
          if (err) {
            res.statusCode = 500;
            return res.json({ success: false, message: err.message });
          }
          if (!courseResults || !courseResults.length) {
            res.statusCode = 404;
            return res.json({ success: false, message: 'Course not found' });
          }
          var course = courseResults[0];

          new CourseContent().hasPermission('retrieve', user._id, user.tenant._id, course, function (permError, isAllowed) {
            if (permError) {
              res.statusCode = 500;
              return res.json({ success: false, message: permError.message });
            }
            if (!isAllowed) {
              res.statusCode = 403;
              return res.json({ success: false, message: 'You are not permitted to do that' });
            }

            db.retrieve('component', { _courseId: req.params.id }, { jsonOnly: true }, function (err, components) {
              if (err) {
                res.statusCode = 500;
                return res.json({ success: false, message: err.message });
              }
              var syntheticContentTree = {
                children: (components || []).map(function (component) {
                  return Object.assign({ type: 'component' }, component);
                })
              };
              wordcount.computeWordCount({ contentTree: syntheticContentTree }, db, function (err, result) {
                if (err) {
                  res.statusCode = 500;
                  return res.json({ success: false, message: err.message });
                }
                res.statusCode = 200;
                return res.json(result);
              });
            });
          });
        });
      }, user.tenant._id);
    });
  });

  app.contentmanager.addContentHook('update', 'course', {when:'pre'}, function (data, next) {
    if (data[1].hasOwnProperty('themeSettings') || data[1].hasOwnProperty('customStyle')) {
      var tenantId = usermanager.getCurrentUser().tenant._id;

      app.emit('rebuildCourse', tenantId, data[0]._id);
    }

    next(null, data);
  });

  ['component'].forEach(function (contentType) {
    app.contentmanager.addContentHook('create', contentType, {when: 'pre'}, function(contentType, data, next) {
      var user = usermanager.getCurrentUser();

      database.getDatabase(function (err, db) {
        if (err) {
            logger.log('error', err);
            return next(err)
        }

        var delta = data[0];

        db.retrieve('component', {_courseId: delta._courseId, _component: delta._component}, function(err, results) {
          if (results.length == 0) {
            // This is the first time this component has been added, so trigger a rebuild.
            if (user && user.tenant && user.tenant._id) {
              app.emit('rebuildCourse', user.tenant._id, delta._courseId);
            }
          }

          return next(null, data);
        });

      });
    }.bind(null, contentType));
  });

  ['component'].forEach(function (contentType) {
    app.contentmanager.addContentHook('destroy', contentType, {when: 'pre'}, function(contentType, data, next) {
      var user = usermanager.getCurrentUser();

      database.getDatabase(function (err, db) {
        if (err) {
            logger.log('error', err);
            return next(err)
        }

        db.retrieve('component', {_id: data[0]._id}, function(err, results) {
          if (err) {
            logger.log('error', err);
            return next(err);
          }

          if (results && results.length == 1) {
            var delta = results[0];

            db.retrieve('component', {_courseId: delta._courseId, _component: delta._component}, function(err, results) {
              if (results.length <= 1) {
                // This component is no longer used in this course, so trigger a rebuild.
                if (user && user.tenant && user.tenant._id) {
                  app.emit('rebuildCourse', user.tenant._id, delta._courseId.toString());
                }
              }

              return next(null, data);
            });
          } else {
            // In theory the next line should never run.
            return next(null, data);
          }
        });
      });
    }.bind(null, contentType));
  });

  // Content Hook for updatedAt and updatedBy:
  ['contentobject', 'article', 'block', 'component'].forEach(function (contentType) {
    app.contentmanager.addContentHook('update', contentType, {when:'post'}, function (contentType, data, next) {

      var userId = usermanager.getCurrentUser()._id;

      database.getDatabase(function (err, db) {
        if (err) {
            logger.log('error', err);
            return next(err)
        }

        // Defensive programming -- just in case
        if (data && data._courseId) {
          // If the _courseId is present, update the last updated date
          db.update('course', { _id: data._courseId }, { updatedAt: new Date(), updatedBy: userId }, function (err) {
            if (err) {
              logger.log('error', err);
              return next(err);
            }
            next(null, data);
          });
        } else {
          next(null, data);
        }

      });

    }.bind(null, contentType));

  });

}

/**
 * overrides base implementation of hasPermission
 *
 * @param {string} action
 * @param {object} contentItem
 * @param {callback} next (function (err, isAllowed))
 */
CourseContent.prototype.hasPermission = function (action, userId, tenantId, contentItem, next) {
  if (action === 'create' && !contentItem._courseId) {
    var createResource = permissions.buildResourceString(tenantId, '/api/content/course/*');
    return permissions.hasPermission(userId, action, createResource, next);
  }
  helpers.hasCoursePermission(action, userId, tenantId, contentItem, function(err, isAllowed) {
    if (err) {
      return next(err);
    }
    if (isAllowed) {
      return next(null, true);
    }
    var resource = permissions.buildResourceString(tenantId, `/api/content/course/${contentItem._courseId || '*'}`);
    permissions.hasPermission(userId, action, resource, next);
  });
};

/**
 * implements ContentObject#getModelName
 *
 * @return {string}
 */
CourseContent.prototype.getModelName = function () {
  return 'course';
};

/**
 * implements ContentObject#getChildType
 *
 * @return {string}
 */
CourseContent.prototype.getChildType = function () {
  return ['contentobject', 'config'];
};

/**
 * Overrides base.create
 * @param {object} data
 * @param {callback} next
 */
CourseContent.prototype.create = function (data, next) {
  var self = this;
  var user = usermanager.getCurrentUser();
  var tenantId = user.tenant && user.tenant._id;

  ContentPlugin.prototype.create.call(self, data, function (err, doc) {
    if (err) {
      logger.log('error', err);
      return next(err);
    }

    // grant the creating user full editor permissions
    permissions.createPolicy(user._id, function (err, policy) {
      if (err) {
        logger.log('error', 'there was an error granting editing permissions', err);
        return next(err, doc);
      }

      var resource = permissions.buildResourceString(tenantId, '/api/content/course/' + doc._id);
      permissions.addStatement(policy, ['create', 'read', 'update', 'delete'], resource, 'allow', function (err) {
        if (err) {
          logger.log('error', 'there was an error granting editing permissions', err);
          return next(err, doc);
        }
        return next(null, doc);
      });
    });
  });
};

/**
 * Overrides base.destroy
 * @param {object} search
 * @param {callback} next
 */
CourseContent.prototype.destroy = function (search, force, next) {
  var self = this;
  var user = app.usermanager.getCurrentUser();
  var tenantId = user.tenant && user.tenant._id;
  // shuffle params
  if ('function' === typeof force) {
    next = force;
    force = false;
  }
  self.hasPermission('delete', user._id, tenantId, search, function (err, isAllowed) {
    if (!isAllowed && !force) {
      return next(new ContentPermissionError());
    }
    // to cascade deletes, we need the _id, which may not be in the search param
    self.retrieve(search, {}, function (error, docs) {
      if (error) {
        return next(error);
      }
      if (!docs || !docs.length) {
        return next(null);
      }
      var resource = permissions.buildResourceString(tenantId, '/api/content/course/*');
      permissions.hasPermission(user._id, 'delete', resource, function(error, canDeleteAll) {
        // Final check before deletion
        if(!canDeleteAll) {
          return next(new ContentPermissionError());
        }
        // Courses use cascading delete
        async.eachSeries(docs, function(doc, cb) {
          self.destroyChildren(doc._id, '_courseId', cb);
        }, function (err) {
          ContentPlugin.prototype.destroy.call(self, search, true, function(error, result) {
            if (error) return next(error);
            var translations = docs.filter(function(doc) { return doc._translation; });
            if (!translations.length) return next(null, result);
            database.getDatabase(function(error, db) {
              if (error || !db.conn || !db.conn.db) {
                return next(new Error('The course was deleted, but its translation baseline could not be removed.'));
              }
              Promise.all(translations.map(function(doc) {
                return translationBaseline.remove(db.conn.db.collection('course_translation_baselines'), doc._id);
              })).then(function() { next(null, result); }, function() {
                next(new Error('The course was deleted, but its translation baseline could not be removed.'));
              });
            }, tenantId);
          });
        });
      });
    });
  });
};

/**
 * Duplicate a course
 * @param {array} data
 * @param {callback} cb
 */
function duplicate (data, cb) {
  var plugin = new CourseContent();
  var user = usermanager.getCurrentUser();
  if (!data || !data._id || !user) return cb(new Error('A source course and authenticated user are required.'));
  plugin.retrieve({ _id: data._id }, {}, function(error, docs) {
    if (error) return cb(error);
    if (!docs || docs.length !== 1) return cb(new Error('The source course was not found.'));
    database.getDatabase(function(error, db) {
      if (error) return cb(error);
      fullCourseCopy.copy({
        source: docs[0], db: db, user: user,
        createCourse: plugin.create.bind(plugin)
      }).then(function(result) { cb(null, result.course); }, cb);
    });
  });
}

CourseContent.prototype.createTranslationCopy = function(options, cb) {
  var plugin = this;
  var user = usermanager.getCurrentUser();
  var sourceSnapshot = options && options.sourceSnapshot;
  if (!options || !options.sourceCourseId || !user || !user._id || !user.tenant || !user.tenant._id) {
    return cb(new Error('An authenticated user and source course are required.'));
  }
  plugin.retrieve({ _id: options.sourceCourseId }, {}, function(error, docs) {
    if (error) return cb(error);
    if (!docs || docs.length !== 1) return cb(new Error('The source course was not found.'));
    database.getDatabase(function(error, db) {
      if (error) return cb(error);
      database.getDatabase(function(error, schemaDb) {
        if (error) return cb(error);
        async function currentInventory() {
          var courses = await new Promise(function(resolve, reject) {
            db.retrieve('course', { _id: options.sourceCourseId, _tenantId: user.tenant._id },
              { jsonOnly: true }, function(error, records) {
                if (error) reject(error); else resolve(records);
              });
          });
          if (!courses || courses.length !== 1) throw new Error('The source course was not found in your tenant.');
          var inventory = await translationInventory.build(courses[0], db, schemaDb, origin().contentmanager._contentSchemas);
          if (inventory.warnings.length) {
            var schemaError = new Error('The source has unmapped plugin data; review its schemas before translation.');
            schemaError.statusCode = 422;
            throw schemaError;
          }
          if (sourceSnapshot === undefined && options.captureSourceSnapshot) sourceSnapshot = inventory.snapshot;
          if (inventory.snapshot !== sourceSnapshot) {
            var staleError = new Error('The source course or its schemas have changed. Export a new translation file.');
            staleError.statusCode = 409;
            throw staleError;
          }
          return { course: courses[0], inventory: inventory };
        }
        currentInventory().then(function(current) {
          if (options.captureSourceSnapshot) {
            fullCourseCopy.validateTranslation(current.course, { sourceSnapshot: sourceSnapshot,
              targetLanguage: options.targetLanguage, direction: options.direction, verifySource: currentInventory });
          }
          if (!db.conn || !db.conn.db) throw new Error('The translation baseline database is unavailable.');
          var baselines = db.conn.db.collection('course_translation_baselines');
          return Promise.resolve(options.prepareInventory ? options.prepareInventory(current.inventory) : null)
            .then(function(translations) {
              var baselineInventory = current.inventory;
              if (translations && current.inventory.inactiveExtensionFields &&
                  current.inventory.inactiveExtensionFields.length) {
                var inactive = new Set(current.inventory.inactiveExtensionFields);
                var translated = new Set(translations.map(function(item) { return item.field.id; }));
                baselineInventory = Object.assign({}, current.inventory, {
                  fields: current.inventory.fields.filter(function(field) {
                    return !inactive.has(field.id) || translated.has(field.id);
                  })
                });
              }
              var baseline = translationBaseline.prepare(baselineInventory, translations ? translations.importIssues : undefined);
              return (options.captureSourceSnapshot ? currentInventory() : Promise.resolve(current)).then(function(latest) {
                return Promise.resolve(options.onProgress && options.onProgress('copying', 0, 0)).then(function() {
                  return fullCourseCopy.copy({
                    source: latest.course, db: db, user: user, createCourse: plugin.create.bind(plugin),
                    translation: {
                      targetLanguage: options.targetLanguage, direction: options.direction,
                      sourceSnapshot: sourceSnapshot, verifySource: currentInventory,
                      onCreated: options.onCreated,
                      saveBaseline: function(copyId) { return translationBaseline.save(baselines, copyId, baseline); },
                      removeBaseline: function(copyId) { return translationBaseline.remove(baselines, copyId); },
                      apply: translations && function(mapping, pageIds) {
                        return translationImport.apply(db, translations, mapping, pageIds);
                      }
                    }
                  });
                });
              });
            });
        }).then(function(result) { cb(null, result); }, cb);
      }, configuration.getConfig('dbName'));
    }, user.tenant._id);
  });
};

CourseContent.prototype.translateWithAzure = function(options, cb) {
  var plugin = this, user = usermanager.getCurrentUser();
  if (!options || !options.sourceCourseId || !user || !user._id || !user.tenant || !user.tenant._id) {
    return cb(new Error('An authenticated user and source course are required.'));
  }
  plugin.hasPermission('create', user._id, user.tenant._id, {}, function(error, allowed) {
    if (error) return cb(error);
    if (!allowed) return cb(new ContentPermissionError());
    plugin.createTranslationCopy({
      sourceCourseId: options.sourceCourseId, captureSourceSnapshot: true,
      targetLanguage: options.targetLanguage, direction: options.direction,
      onProgress: options.onProgress, onCreated: options.onCreated,
      prepareInventory: async function(inventory) {
        var translated = await azureCourseTranslation.translate(inventory, {
          credentials: options.credentials, targetLanguage: options.targetLanguage, glossary: options.glossary,
          onProgress: options.onProgress
        });
        return translationImport.validate(translated, inventory);
      }
    }, cb);
  });
};

CourseContent.prototype.importTranslationCopy = function(options, cb) {
  var imported;
  try {
    imported = translationImport.parse(options.format, options.text);
    if (!imported || typeof imported.snapshot !== 'string') throw new Error('The translation file has no source snapshot.');
  } catch (error) {
    if (!error.statusCode) error.statusCode = 422;
    return cb(error);
  }
  this.createTranslationCopy({
    sourceCourseId: options.sourceCourseId, sourceSnapshot: imported.snapshot,
    targetLanguage: options.targetLanguage, direction: options.direction,
    prepareInventory: function(inventory) {
      return translationImport.validate(imported, inventory, { allowMissingProtected: options.allowMissingProtected === true });
    }
  }, cb);
};

// setup course
initialize();

/**
 * Module exports
 *
 */

exports = module.exports = CourseContent;
