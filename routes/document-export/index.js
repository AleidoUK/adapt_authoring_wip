// LICENCE https://github.com/adaptlearning/adapt_authoring/blob/master/LICENSE
/**
 * Document export route for the Light Course Editor - Markdown/`.docx` export of a draft or an
 * immutable version, per docs/LIGHT_COURSE_PHASE5_WORDCOUNTS_EXPORTS.md. Follows the confirmed
 * routes/export/index.js convention: own top-level `routes/<name>/index.js` (picked up by
 * lib/router.js's directory scan), `permissions.ignoreRoute(...)`, own tenant/permission check.
 */

var server = module.exports = require('express')();
var database = require('../../lib/database');
var permissions = require('../../lib/permissions');
var usermanager = require('../../lib/usermanager');
var logger = require('../../lib/logger');
var origin = require('../../');
var documentGenerator = require('../../lib/lightcourse/documentGenerator');
var storyboard = require('../../lib/storyboard');
var configuration = require('../../lib/configuration');
var translationInventory = require('../../lib/fullCourseTranslationInventory');
var translationExport = require('../../lib/fullCourseTranslationExport');
var translationWord = require('../../lib/fullCourseTranslationWord');
var checkFields = require('../../lib/lightcourse/courseCheckFields');
var checkRunner = require('../../lib/lightcourse/courseCheckRunner');
var checkDismissals = require('../../lib/lightcourse/courseCheckDismissals');
var lightcourseValidation = require('../../lib/lightcourse/validation');

permissions.ignoreRoute(/^\/document-export\/?.*$/);

function handleError(res, statusCode, error) {
  logger.log('error', error);
  res.status(statusCode).json({ success: false, message: error.message || error });
}

function sendWord(res, output, filename) {
  return sendAttachment(res, output, filename, 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
}

function sendAttachment(res, output, filename, contentType) {
  res.setHeader('Content-Type', contentType);
  res.setHeader('Content-Disposition', 'attachment; filename="' + filename.replace(/[^\x20-\x7e]/g, '-') +
    '"; filename*=UTF-8\'\'' + encodeURIComponent(filename).replace(/['()*]/g, function(character) {
      return '%' + character.charCodeAt(0).toString(16).toUpperCase();
    }));
  return res.send(output);
}

server.get('/document-export/:tenant/:id/storyboard.docx', function(req, res) {
  exportFullCourse(req, res, false);
});

server.get('/document-export/:tenant/:id/content-preview', function(req, res) {
  exportFullCourse(req, res, true);
});

server.get('/document-export/:tenant/:id/audio-script.docx', function(req, res) {
  exportFullCourse(req, res, false, true);
});

server.get('/document-export/:tenant/:id/translation', function(req, res) {
  exportFullCourse(req, res, false, false, true);
});

server.get('/document-export/:tenant/:id/course-check/full', function(req, res) {
  exportFullCourse(req, res, false, false, false, true);
});

server.get('/document-export/:tenant/:id/course-check/light', function(req, res) {
  exportLightCourse(req, res, false, true);
});

server.post('/document-export/:tenant/:id/course-check/:type/dismissals', function(req, res) {
  var tenantId = req.params.tenant, id = req.params.id, type = req.params.type;
  var user = usermanager.getCurrentUser(), body = req.body;
  if (!user || !user.tenant || String(user.tenant._id) !== tenantId) {
    return res.status(401).json({ success: false, message: 'You are not permitted to do that' });
  }
  if (!['light', 'full'].includes(type) || !req.is('application/json') || !body ||
      typeof body !== 'object' || Array.isArray(body) ||
      !/^[a-f0-9]{64}$/.test(body.findingId || '') || typeof body.dismissed !== 'boolean' ||
      Object.keys(body).some(function(key) { return !['findingId', 'dismissed', 'revision'].includes(key); }) ||
      (type === 'light' && (!Number.isSafeInteger(body.revision) || body.revision < 0)) ||
      (type === 'full' && body.revision !== undefined)) {
    return res.status(400).json({ success: false, message: 'Provide a valid finding and dismissal status.' });
  }
  function loadCourse() {
    database.getDatabase(function(error, db) {
      if (error) return handleError(res, 500, error);
      var model = type === 'full' ? 'course' : 'lightcourse';
      var query = { _id: id };
      if (type === 'full') query._tenantId = tenantId;
      db.retrieve(model, query, { jsonOnly: true }, function(error, courses) {
        if (error) return handleError(res, 500, error);
        if (!courses || courses.length !== 1) return res.status(404).json({ success: false, message: 'Course not found' });
        var course = courses[0];
        origin().contentmanager.getContentPlugin(model, function(error, plugin) {
          if (error) return handleError(res, 500, error);
          plugin.hasPermission('update', String(user._id), tenantId, course, function(error, allowed) {
            if (error) return handleError(res, 500, error);
            if (!allowed) return res.status(403).json({ success: false, message: 'You are not permitted to do that' });
            if (type === 'light' && course.revision !== body.revision) {
              return res.status(409).json({ success: false, message: 'The course has changed. Run the check again.' });
            }
            checkDismissals.set(db, type, id, body.findingId, body.dismissed).then(function() {
              res.setHeader('Cache-Control', 'no-store');
              res.json({ success: true });
            }).catch(function(error) { handleError(res, error.statusCode || 500, error); });
          });
        });
      });
    }, tenantId);
  }
  if (type === 'light') return loadCourse();
  var resource = permissions.buildResourceString(tenantId, '/api/content/course/' + id);
  permissions.hasPermission(String(user._id), 'update', resource, function(error, allowed) {
    if (error) return handleError(res, 500, error);
    if (!allowed) return res.status(403).json({ success: false, message: 'You are not permitted to do that' });
    loadCourse();
  });
});

function runCheck(res, fields, language, db, type, courseId) {
  var invalid = lightcourseValidation.validateLanguage(language);
  if (invalid) return handleError(res, 400, invalid);
  var settings = Object.assign({ variant: 'en-GB', acronymFirstUseOnly: true, acronymExceptions: [] }, language);
  var indexedFields = checkDismissals.indexFields(fields);
  checkRunner.run(indexedFields, settings).then(function(findings) {
    return checkDismissals.apply(db, type, courseId, findings, indexedFields);
  }).then(function(findings) {
    res.setHeader('Cache-Control', 'no-store');
    res.json({ findings: findings });
  }).catch(function(error) { handleError(res, error.statusCode || 500, error); });
}

function validReadOptions(query) {
  return (query.format === undefined || ['json', 'docx'].includes(query.format)) &&
    ['images', 'screenshots', 'ideas'].every(function(option) {
      return query[option] === undefined || ['true', 'false'].includes(query[option]);
    });
}

function exportFullCourse(req, res, read, audio, translation, checking) {
  var tenantId = req.params.tenant, id = req.params.id, user = usermanager.getCurrentUser();
  var query = req.query || {};
  var format = query.format === 'docx' ? 'docx' : 'json';
  if (!user || !user.tenant || String(user.tenant._id) !== tenantId) {
    return res.status(401).json({ success: false, message: 'You are not permitted to do that' });
  }
  if (read && !validReadOptions(query)) {
    return res.status(400).json({ success: false,
      message: 'Choose json or docx format and true or false for images, screenshots and ideas.' });
  }
  if (translation && !['xliff', 'csv', 'json', 'docx'].includes(query.format)) {
    return res.status(400).json({ success: false, message: 'Choose xliff, csv, json or Word format.' });
  }
  var resource = permissions.buildResourceString(tenantId, '/api/content/course/' + id);
  permissions.hasPermission(String(user._id), 'read', resource, function(error, allowed) {
    if (error) return handleError(res, 500, error);
    if (!allowed) return res.status(403).json({ success: false, message: 'You are not permitted to do that' });
    database.getDatabase(function(error, db) {
      if (error) return handleError(res, 500, error);
      var courseOptions = translation ? { jsonOnly: true } : { jsonOnly: true, populate: { tags: '_id title' } };
      db.retrieve('course', { _id: id, _tenantId: tenantId }, courseOptions, function(error, courses) {
        if (error) return handleError(res, 500, error);
        if (!courses || courses.length !== 1) return res.status(404).json({ success: false, message: 'Course not found' });
        var course = courses[0];
        origin().contentmanager.getContentPlugin('course', function(error, plugin) {
          if (error) return handleError(res, 500, error);
          plugin.hasPermission('read', String(user._id), tenantId, course, function(error, allowed) {
            if (error) return handleError(res, 500, error);
            if (!allowed) return res.status(403).json({ success: false, message: 'You are not permitted to do that' });
            database.getDatabase(function(error, schemaDb) {
              if (error) return handleError(res, 500, error);
              if (checking) {
                return checkFields.full(course, db, schemaDb, origin().contentmanager._contentSchemas)
                  .then(function(fields) { runCheck(res, fields, course._courseCheck, db, 'full', id); })
                  .catch(function(error) { handleError(res, error.statusCode || 500, error); });
              }
              if (translation) {
                return translationInventory.build(course, db, schemaDb, origin().contentmanager._contentSchemas)
                  .then(function(inventory) {
                    var output = query.format === 'docx' ? translationWord.generate(inventory) :
                      translationExport.generate(inventory, query.format);
                    var formats = { xliff: ['xlf', 'application/x-xliff+xml; charset=utf-8'],
                      csv: ['csv', 'text/csv; charset=utf-8'], json: ['json', 'application/json; charset=utf-8'],
                      docx: ['docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'] };
                    var extension = formats[query.format];
                    var filename = (course.title || 'course').replace(/[\\/:*?"<>|\x00-\x1f\x7f]/g, '-').trim() +
                      '_translation.' + extension[0];
                    return Promise.resolve(output).then(function(data) {
                      res.setHeader('Cache-Control', 'no-store');
                      sendAttachment(res, data, filename, extension[1]);
                    });
                  }).catch(function(error) { handleError(res, error.statusCode || 500, error); });
              }
              var generate = audio ? storyboard.generateAudioScriptDocx :
                read ? format === 'docx' ? storyboard.generateReadDocx : storyboard.generateRead : storyboard.generate;
              generate(course, db, schemaDb, origin().contentmanager._contentSchemas, function(error, output) {
                if (error) return handleError(res, error.statusCode === 400 ? 400 : 500, error);
                if (read && format === 'json') {
                  res.setHeader('Cache-Control', 'no-store');
                  return res.json(output);
                }
                var filename = (course.tags || []).map(function(tag) { return tag.title || ''; }).filter(Boolean)
                  .concat(course.title || 'course').join('_').replace(/[\\/:*?"<>|\x00-\x1f\x7f]/g, '-').trim() +
                    (audio ? '_audio-script.docx' : read ? '_content-preview.docx' : '_storyboard.docx');
                sendWord(res, output, filename);
              }, { images: query.images === 'true' });
            }, configuration.getConfig('dbName'));
          });
        });
      });
    }, tenantId);
  });
}

/**
 * Resolves either a `lightcourse` draft or a `lightcourseversion` by ID - an export can target
 * either, per the main plan ("Allow exporting any immutable version, and the latest draft only
 * if clearly labelled as a draft").
 */
function resolveExportSource(id, db, callback) {
  db.retrieve('lightcourse', { _id: id }, { jsonOnly: true, populate: { tags: '_id title' } }, function (err, draftResults) {
    if (err) {
      return callback(err);
    }
    if (draftResults && draftResults.length) {
      return callback(null, { isDraft: true, record: draftResults[0] });
    }
    db.retrieve('lightcourseversion', { _id: id }, { jsonOnly: true }, function (err, versionResults) {
      if (err) {
        return callback(err);
      }
      if (versionResults && versionResults.length) {
        var version = versionResults[0];
        if (version.contentSnapshot && version.contentSnapshot.title) {
          return callback(null, { isDraft: false, record: version });
        }
        return db.retrieve('lightcourse', { _id: version._lightCourseId }, { jsonOnly: true }, function(error, courses) {
          if (error) return callback(error);
          if (!courses || !courses.length || !courses[0].title) {
            return callback(new Error('The course title is unavailable for this saved version.'));
          }
          callback(null, { isDraft: false, record: version, courseTitle: courses[0].title });
        });
      }
      callback(null, null);
    });
  });
}

function buildGeneratorData(source) {
  if (source.isDraft) {
    var draft = source.record;
    return {
      title: draft.title,
      body: draft.body,
      tags: draft.tags,
      versionNumber: draft.currentVersionNumber,
      isDraft: true,
      headerData: draft.headerData,
      pluginSelections: draft.pluginSelections,
      contentTree: draft.contentTree,
      glossaryItems: draft.glossaryItems,
      resourceItems: draft.resourceItems,
      helpContent: draft.helpContent,
      _lightCourseId: draft._id,
      _versionId: null
    };
  }
  var version = source.record;
  var snapshot = version.contentSnapshot || {};
  return {
    title: snapshot.title || source.courseTitle,
    body: snapshot.body,
    tags: snapshot.tags,
    versionNumber: version.versionNumber,
    isDraft: false,
    headerData: version.headerSnapshot,
    pluginSelections: snapshot.pluginSelections,
    contentTree: snapshot.contentTree,
    glossaryItems: snapshot.glossaryItems,
    resourceItems: snapshot.resourceItems,
    helpContent: snapshot.helpContent,
    _lightCourseId: version._lightCourseId,
    _versionId: version._id
  };
}

server.get('/document-export/:tenant/:id/read', function(req, res) {
  exportLightCourse(req, res, true);
});

server.get('/document-export/:tenant/:id', function(req, res) {
  exportLightCourse(req, res, false);
});

function exportLightCourse(req, res, read, checking) {
  var tenantId = req.params.tenant;
  var id = req.params.id;
  var format = req.query.format === 'docx' ? 'docx' :
    req.query.format === 'audioscript' ? 'audioscript' : read ? 'json' : 'markdown';
  var currentUser = usermanager.getCurrentUser();

  if (!currentUser || !currentUser.tenant || currentUser.tenant._id.toString() !== tenantId) {
    return res.status(401).json({ success: false, message: 'You are not permitted to do that' });
  }
  if (read && !validReadOptions(req.query)) {
    return res.status(400).json({ success: false,
      message: 'Choose json or docx format and true or false for images, screenshots and ideas.' });
  }

  database.getDatabase(function (error, db) {
    if (error) {
      return handleError(res, 500, error);
    }
    resolveExportSource(id, db, function (err, source) {
      if (err) {
        return handleError(res, 500, err);
      }
      if (!source) {
        return res.status(404).json({ success: false, message: 'Light course or version not found' });
      }
      if (checking && !source.isDraft) {
        return res.status(404).json({ success: false, message: 'Light course not found' });
      }

      origin().contentmanager.getContentPlugin(source.isDraft ? 'lightcourse' : 'lightcourseversion', function (pluginError, plugin) {
        if (pluginError) {
          return handleError(res, 500, pluginError);
        }
        plugin.hasPermission('retrieve', currentUser._id, currentUser.tenant._id, source.record, function (permError, isAllowed) {
          if (permError) {
            return handleError(res, 500, permError);
          }
          if (!isAllowed) {
            return res.status(403).json({ success: false, message: 'You are not permitted to do that' });
          }
          if (checking && req.query.revision === undefined) {
            return res.status(400).json({ success: false, message: 'The current course revision is required.' });
          }
          if ((read || checking) && source.isDraft && req.query.revision !== undefined &&
              String(source.record.revision) !== req.query.revision) {
            return res.status(409).json({ success: false,
              message: checking ? 'The course has changed. Reload the course and run the check again.' :
                'The course has changed. Close Content preview, reload the course and open Content preview again.' });
          }

          var data = buildGeneratorData(source);
          if (checking) {
            return checkFields.light(data, db, function(error, fields) {
              if (error) return handleError(res, error.statusCode || 500, error);
              runCheck(res, fields, data.headerData && data.headerData.language, db, 'light', id);
            });
          }
          if (format === 'audioscript') {
            var selectedExtensions = data.pluginSelections && data.pluginSelections.extensions || [];
            if (!selectedExtensions.includes('audio')) {
              return res.status(400).json({
                success: false,
                message: 'The audio extension is not enabled for this course.'
              });
            }
          }
          var generate = format === 'audioscript' ? documentGenerator.generateAudioScriptDocx :
            read ? format === 'docx' ? documentGenerator.generateReadDocx : documentGenerator.generateRead :
              format === 'docx' ? documentGenerator.generateDocx : documentGenerator.generateMarkdown;

          generate(data, db, function (err, output) {
            if (err) {
              return handleError(res, 500, err);
            }
            if (read && format === 'json') {
              res.setHeader('Cache-Control', 'no-store');
              return res.json(output);
            }

            persistExport(db, data, format, output, currentUser, function (persistError) {
              if (persistError) {
                return handleError(res, 500, persistError);
              }

              if (format === 'docx' || format === 'audioscript') {
                var tags = (data.tags || []).map(function(tag) {
                  return tag && typeof tag.title === 'string' ? tag.title.trim() : '';
                }).filter(Boolean);
                var filename = tags.concat(data.title || 'light-course').join('_').replace(/[\\/:*?"<>|\x00-\x1f\x7f]/g, '-').trim() +
                  '_v' + (data.versionNumber || 'draft').replace(/[^a-zA-Z0-9.-]/g, '-') +
                  (format === 'audioscript' ? '_audio-script' : read ? '_read' : '') + '.docx';
                return sendWord(res, output, filename);
              }
              res.setHeader('Content-Type', 'text/markdown');
              res.setHeader('Content-Disposition', 'attachment; filename="' + slugify(data.title) + '.md"');
              return res.send(output);
            });
          }, { images: req.query.images === 'true', screenshots: req.query.screenshots === 'true',
            ideas: req.query.ideas === 'true' });
        });
      });
    });
  }, tenantId);
}

/**
 * Point-in-time copy persistence (Phase 2's `lightcourseexport` collection): "exporting a
 * document must also persist a point-in-time copy of its rendered text ... so earlier exports
 * remain retrievable even after the draft changes further" (main plan). `.docx` output is binary,
 * so it's base64-encoded into the same `renderedText` string field as Markdown, rather than
 * introducing a separate file-storage mechanism for what are typically small text documents.
 */
function persistExport(db, data, format, output, currentUser, callback) {
  var renderedText = format === 'docx' || format === 'audioscript' ? output.toString('base64') : output;
  // Routed through app.contentmanager.create() (not db.create() directly) so the generic
  // wildcard audit-log hook fires for this too - every export is now part of the light course's
  // change history, not just draft saves/version publishes.
  origin().contentmanager.create('lightcourseexport', {
    _tenantId: currentUser.tenant._id,
    _lightCourseId: data._lightCourseId,
    _versionId: data._versionId || undefined,
    isDraft: data.isDraft,
    versionNumber: data.versionNumber || 'draft',
    format: format,
    renderedText: renderedText,
    assetSnapshotRefs: [],
    exportedAt: new Date(),
    createdBy: currentUser._id
  }, callback);
}

function slugify(title) {
  return (title || 'light-course').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '') || 'light-course';
}
