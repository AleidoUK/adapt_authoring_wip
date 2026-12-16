// LICENCE https://github.com/adaptlearning/adapt_authoring/blob/master/LICENSE
var path = require('path');
var fs = require('fs').promises;
var server = module.exports = require('express')();
var formidable = require('formidable');
var mime = require('mime');
var configuration = require('../../lib/configuration');
var credentials = require('../../lib/translationCredentialStore');
var glossary = require('../../lib/translationGlossary');
var courseTranslation = require('../../lib/azureCourseTranslation');
var documentTranslation = require('../../lib/azureDocumentTranslation');
var permissions = require('../../lib/permissions');
var usermanager = require('../../lib/usermanager');
var logger = require('../../lib/logger');
var database = require('../../lib/database');
var translationJobs = require('../../lib/translationJobs');
var timers = require('timers');
var origin = require('../../');
var ContentPermissionError = require('../../lib/contentmanager').errors.ContentPermissionError;

permissions.ignoreRoute(/^\/ai-translation\/?.*$/);

function fail(res, error) {
  logger.log('error', 'AI translation configuration failed' + (error.code ? ': ' + error.code : ''));
  return res.status(500).json({ success: false, message: 'AI translation configuration is unavailable.' });
}

function authorize(req, res, next) {
  var user = usermanager.getCurrentUser(), tenant = req.params.tenant;
  if (!user || !user._id || !user.tenant || String(user.tenant._id) !== tenant) {
    return res.status(401).json({ success: false, message: 'You are not permitted to do that.' });
  }
  if (configuration.getConfig('enableAITranslation') !== true) {
    return res.status(404).json({ success: false, message: 'AI translation is not enabled.' });
  }
  var resource = permissions.buildResourceString(tenant, '/api/content/course/*');
  permissions.hasPermission(user._id, 'create', resource, function(error, allowed) {
    if (error) return fail(res, error);
    if (!allowed) return res.status(403).json({ success: false, message: 'You are not permitted to do that.' });
    usermanager.retrieveUser({ _id: user._id }, function(error, record) {
      if (error) return fail(res, error);
      if (!record) return res.status(403).json({ success: false, message: 'You are not permitted to do that.' });
      usermanager.getUserRoles(record, function(error, roles) {
        if (error) return fail(res, error);
        var isAdmin = Array.isArray(roles) && roles.some(function(role) { return role.name === 'Super Admin'; });
        if (!isAdmin) return res.status(403).json({ success: false, message: 'Only Super Admins can use AI translation.' });
        next(user, isAdmin);
      });
    });
  });
}

function authorizeUtility(req, res, next) {
  var user = usermanager.getCurrentUser(), tenant = req.params.tenant;
  if (!user || !user._id || !user.tenant || String(user.tenant._id) !== tenant) {
    return res.status(401).json({ success: false, message: 'You are not permitted to do that.' });
  }
  if (configuration.getConfig('enableAITranslation') !== true) {
    return res.status(404).json({ success: false, message: 'AI translation is not enabled.' });
  }
  courseAccess(req, res, user, function() { next(user); });
}

function store() {
  return credentials.createStore({ directory: path.join(configuration.serverRoot, 'data', 'translation-credentials'),
    key: process.env.ADAPT_TRANSLATION_CONFIG_KEY });
}

server.get('/ai-translation/:tenant/availability', function(req, res) {
  authorize(req, res, function() {
    res.setHeader('Cache-Control', 'no-store');
    res.json({ success: true });
  });
});

server.get('/ai-translation/:tenant/clients', function(req, res) {
  authorize(req, res, function(user, isAdmin) {
    var instance;
    try { instance = store(); }
    catch (error) { return fail(res, error); }
    instance.list(req.params.tenant).then(function(clients) {
      res.setHeader('Cache-Control', 'no-store');
      res.json({ success: true, clients: clients, canManage: isAdmin });
    }, function(error) { fail(res, error); });
  });
});

server.post('/ai-translation/:tenant/clients/:client', function(req, res) {
  authorize(req, res, function(user, isAdmin) {
    if (!isAdmin) return res.status(403).json({ success: false, message: 'Only administrators can change Azure credentials.' });
    if (!req.is('application/json') || !req.body || typeof req.body !== 'object' ||
        typeof req.body.replace !== 'boolean' || !req.body.credentials ||
        Object.keys(req.body).some(function(key) { return !['replace', 'credentials'].includes(key); }) ||
        !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(req.params.client)) {
      return res.status(400).json({ success: false, message: 'Provide a client name and complete Azure configuration.' });
    }
    var instance, config;
    try {
      config = credentials.validate(req.body.credentials);
    } catch (error) {
      return res.status(422).json({ success: false, message: error.message });
    }
    try { instance = store(); }
    catch (error) { return fail(res, error); }
    instance.save(req.params.tenant, req.params.client, config, { createOnly: !req.body.replace }).then(function() {
      res.setHeader('Cache-Control', 'no-store');
      res.status(201).json({ success: true });
    }, function(error) {
      if (error.code === 'EEXIST') {
        return res.status(409).json({ success: false, message: 'That client already exists; explicitly replace it to continue.' });
      }
      if (error.statusCode === 409) return res.status(409).json({ success: false, message: error.message });
      fail(res, error);
    });
  });
});

server.post('/ai-translation/:tenant/clients/:client/document-storage', function(req, res) {
  authorize(req, res, function() {
    if (!req.is('application/json') || !req.body || typeof req.body !== 'object' ||
        Array.isArray(req.body) ||
        Object.keys(req.body).some(function(key) { return !['sourceContainerSas', 'targetContainerSas'].includes(key); }) ||
        typeof req.body.sourceContainerSas !== 'string' || typeof req.body.targetContainerSas !== 'string' ||
        !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(req.params.client)) {
      return res.status(400).json({ success: false, message: 'Provide both Azure document storage SAS URLs.' });
    }
    var instance;
    try { instance = store(); }
    catch (error) { return fail(res, error); }
    instance.updateDocumentStorage(req.params.tenant, req.params.client, req.body).then(function() {
      res.setHeader('Cache-Control', 'no-store');
      res.json({ success: true });
    }).catch(function(error) {
      if (error.code === 'ENOENT') {
        return res.status(404).json({ success: false, message: 'The selected Azure client is unavailable.' });
      }
      if (error.statusCode === 409 || error.statusCode === 422) {
        return res.status(error.statusCode).json({ success: false, message: error.message });
      }
      fail(res, error);
    });
  });
});

function glossaryStore(tenant, client) {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(client || '')) {
    return Promise.reject(Object.assign(new Error('Select a valid Azure client.'), { statusCode: 400 }));
  }
  return Promise.all([
    Promise.resolve().then(function() { return store().load(tenant, client); }),
    new Promise(function(resolve, reject) {
      database.getDatabase(function(error, db) { if (error) reject(error); else resolve(db); }, tenant);
    })
  ]).then(function(values) {
    if (!values[1].conn || !values[1].conn.db) throw new Error('Glossary database unavailable.');
    return glossary.createStore(values[1].conn.db.collection('translation_glossaries'), tenant);
  });
}

function glossaryError(res, error) {
  if (error.code === 'ENOENT') return res.status(404).json({ success: false, message: 'The selected Azure client is unavailable.' });
  if (error.statusCode) return res.status(error.statusCode).json({ success: false, message: error.message });
  return fail(res, error);
}

server.get('/ai-translation/:tenant/clients/:client/glossaries', function(req, res) {
  authorize(req, res, function() {
    glossaryStore(req.params.tenant, req.params.client).then(function(instance) {
      return instance.list(req.params.client);
    }).then(function(glossaries) {
      res.setHeader('Cache-Control', 'no-store');
      res.json({ success: true, glossaries: glossaries });
    }).catch(function(error) { glossaryError(res, error); });
  });
});

server.post('/ai-translation/:tenant/clients/:client/glossary-import', function(req, res) {
  authorize(req, res, function() {
    if (!req.is('application/json') || !req.body || typeof req.body.csvBase64 !== 'string' ||
        Object.keys(req.body).some(function(key) { return key !== 'csvBase64'; })) {
      return res.status(400).json({ success: false, message: 'Provide a glossary CSV.' });
    }
    glossaryStore(req.params.tenant, req.params.client).then(function() {
      var terms = glossary.parseUpload(req.body.csvBase64);
      res.setHeader('Cache-Control', 'no-store');
      res.json({ success: true, terms: terms });
    }).catch(function(error) { glossaryError(res, error); });
  });
});

server.get('/ai-translation/:tenant/clients/:client/glossaries/:name', function(req, res) {
  authorize(req, res, function() {
    glossaryStore(req.params.tenant, req.params.client).then(function(instance) {
      return instance.load(req.params.client, req.params.name);
    }).then(function(data) {
      res.setHeader('Cache-Control', 'no-store');
      res.json({ success: true, glossary: data });
    }).catch(function(error) { glossaryError(res, error); });
  });
});

server.post('/ai-translation/:tenant/clients/:client/glossaries/:name', function(req, res) {
  authorize(req, res, function() {
    if (!req.is('application/json') || !req.body || !req.body.glossary ||
        !Object.prototype.hasOwnProperty.call(req.body, 'revision') ||
        Object.keys(req.body).some(function(key) { return !['revision', 'glossary'].includes(key); })) {
      return res.status(400).json({ success: false, message: 'Provide a glossary and revision.' });
    }
    glossaryStore(req.params.tenant, req.params.client).then(function(instance) {
      return instance.save(req.params.client, req.params.name, req.body.glossary, req.body.revision);
    }).then(function(data) {
      res.setHeader('Cache-Control', 'no-store');
      res.json({ success: true, glossary: data });
    }).catch(function(error) { glossaryError(res, error); });
  });
});

server.delete('/ai-translation/:tenant/clients/:client/glossaries/:name', function(req, res) {
  authorize(req, res, function() {
    if (!req.is('application/json') || !req.body || req.body.confirmed !== true ||
        Object.keys(req.body).some(function(key) { return !['revision', 'confirmed'].includes(key); })) {
      return res.status(400).json({ success: false, message: 'Confirm deletion and provide the glossary revision.' });
    }
    glossaryStore(req.params.tenant, req.params.client).then(function(instance) {
      return instance.remove(req.params.client, req.params.name, req.body.revision);
    }).then(function() {
      res.setHeader('Cache-Control', 'no-store');
      res.json({ success: true });
    }).catch(function(error) { glossaryError(res, error); });
  });
});

function courseAccess(req, res, user, next) {
  var resource = permissions.buildResourceString(req.params.tenant, '/api/content/course/' + req.params.courseId);
  permissions.hasPermission(user._id, 'read', resource, function(error, allowed) {
    if (error) return fail(res, error);
    if (!allowed) return res.status(403).json({ success: false, message: 'You are not permitted to read this course.' });
    origin().contentmanager.getContentPlugin('course', function(error, plugin) {
      if (error) return fail(res, error);
      plugin.retrieve({ _id: req.params.courseId }, {}, function(error, courses) {
        if (error) return error instanceof ContentPermissionError ?
          res.status(403).json({ success: false, message: 'You are not permitted to read this course.' }) : fail(res, error);
        if (!courses || courses.length !== 1) return res.status(404).json({ success: false, message: 'Course not found.' });
        next(plugin);
      });
    });
  });
}

function utilityLanguages(source, target) {
  try {
    var config = glossary.validateConfig({ sourceLanguage: source, targetLanguage: target, terms: [] });
    return { sourceLanguage: config.sourceLanguage, targetLanguage: config.targetLanguage };
  } catch (error) {
    throw Object.assign(new Error('Provide valid source and target language codes.'), { statusCode: 422 });
  }
}

function loadUtilityOptions(tenant, body) {
  return Promise.all([
    Promise.resolve().then(function() { return store().load(tenant, body.client); }),
    body.glossary ? glossaryStore(tenant, body.client).then(function(instance) {
      return instance.load(body.client, body.glossary);
    }) : Promise.resolve(null)
  ]).then(function(values) {
    if (values[1]) {
      var languages = utilityLanguages(body.sourceLanguage, body.targetLanguage);
      if (values[1].sourceLanguage.toLowerCase() !== languages.sourceLanguage.toLowerCase() ||
          values[1].targetLanguage.toLowerCase() !== languages.targetLanguage.toLowerCase()) {
        throw Object.assign(new Error('The selected glossary does not match the source and target languages.'), { statusCode: 422 });
      }
    }
    return { credentials: values[0], glossary: values[1] };
  });
}

function utilityError(res, error) {
  if (error.code === 'ENOENT') return res.status(404).json({ success: false, message: 'The selected Azure client or glossary is unavailable.' });
  if (error.statusCode) return res.status(error.statusCode).json({ success: false, message: error.message });
  return fail(res, error);
}

server.get('/ai-translation/:tenant/utility/:courseId/clients', function(req, res) {
  authorizeUtility(req, res, function() {
    var instance;
    try { instance = store(); }
    catch (error) { return fail(res, error); }
    instance.list(req.params.tenant).then(function(names) {
      return Promise.all(names.map(function(name) {
        return instance.load(req.params.tenant, name).then(function(config) {
          return { name: name, documentsEnabled: credentials.hasUsableDocumentStorage(config.documentStorage) };
        });
      }));
    }).then(function(clients) {
      res.setHeader('Cache-Control', 'no-store');
      res.json({ success: true, clients: clients });
    }, function(error) { utilityError(res, error); });
  });
});

server.get('/ai-translation/:tenant/utility/:courseId/clients/:client/glossaries', function(req, res) {
  authorizeUtility(req, res, function() {
    var languages;
    try { languages = utilityLanguages(req.query.sourceLanguage, req.query.targetLanguage); }
    catch (error) { return res.status(error.statusCode).json({ success: false, message: error.message }); }
    glossaryStore(req.params.tenant, req.params.client).then(function(instance) {
      return instance.list(req.params.client);
    }).then(function(glossaries) {
      res.setHeader('Cache-Control', 'no-store');
      res.json({ success: true, glossaries: glossaries.filter(function(item) {
        return item.sourceLanguage.toLowerCase() === languages.sourceLanguage.toLowerCase() &&
          item.targetLanguage.toLowerCase() === languages.targetLanguage.toLowerCase();
      }) });
    }).catch(function(error) { utilityError(res, error); });
  });
});

server.post('/ai-translation/:tenant/utility/:courseId/text', function(req, res) {
  authorizeUtility(req, res, function() {
    var body = req.body;
    if (!req.is('application/json') || !body || typeof body !== 'object' ||
        Object.keys(body).some(function(key) {
          return !['client', 'sourceLanguage', 'targetLanguage', 'text', 'format', 'consent', 'glossary'].includes(key);
        }) || typeof body.client !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(body.client) ||
        body.glossary !== undefined && (typeof body.glossary !== 'string' ||
          !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(body.glossary)) ||
        typeof body.text !== 'string' || !['plain', 'html'].includes(body.format) || body.consent !== true) {
      return res.status(400).json({ success: false, message: 'Select a client, languages and format, and acknowledge the Azure notice.' });
    }
    try {
      var languages = utilityLanguages(body.sourceLanguage, body.targetLanguage);
      body.sourceLanguage = languages.sourceLanguage;
      body.targetLanguage = languages.targetLanguage;
    } catch (error) {
      return res.status(error.statusCode).json({ success: false, message: error.message });
    }
    loadUtilityOptions(req.params.tenant, body).then(function(options) {
      return courseTranslation.translateText(body.text, {
        credentials: options.credentials,
        glossary: options.glossary,
        sourceLanguage: body.sourceLanguage,
        targetLanguage: body.targetLanguage,
        format: body.format
      });
    }).then(function(text) {
      res.setHeader('Cache-Control', 'no-store');
      res.json({ success: true, text: text });
    }).catch(function(error) { utilityError(res, error); });
  });
});

server.post('/ai-translation/:tenant/utility/:courseId/document', function(req, res) {
  authorizeUtility(req, res, function() {
    var form = new formidable.IncomingForm();
    form.maxFileSize = 20 * 1024 * 1024;
    form.maxFields = 8;
    form.maxFieldsSize = 16 * 1024;
    form.parse(req, function(parseError, fields, files) {
      var uploadedFiles = Object.keys(files || {}).reduce(function(result, key) {
        var value = files[key];
        return result.concat(Array.isArray(value) ? value : value ? [value] : []);
      }, []);
      var selectedFiles = files && files.file;
      if (!Array.isArray(selectedFiles)) selectedFiles = selectedFiles ? [selectedFiles] : [];
      var file = uploadedFiles[0];
      function cleanupFile() {
        return Promise.all(uploadedFiles.filter(function(upload) { return upload && upload.path; }).map(function(upload) {
          return fs.unlink(upload.path).catch(function(error) {
            if (error.code !== 'ENOENT') logger.log('warn', 'Could not remove temporary translation upload' +
              (error.code ? ': ' + error.code : ''));
          });
        }));
      }
      if (parseError) {
        return cleanupFile().then(function() {
          res.status(400).json({ success: false, message: 'The document upload could not be read.' });
        });
      }
      var extension = file && path.extname(file.name || '').toLowerCase();
      if (uploadedFiles.length !== 1 || selectedFiles.length !== 1 || !file || !file.path ||
          Object.keys(files || {}).some(function(key) { return key !== 'file'; }) ||
          !['.docx', '.pptx', '.xlsx', '.pdf', '.txt', '.html'].includes(extension) ||
          !fields || typeof fields.client !== 'string' || typeof fields.sourceLanguage !== 'string' ||
          typeof fields.targetLanguage !== 'string' || fields.consent !== 'true' ||
          fields.glossary && typeof fields.glossary !== 'string') {
        return cleanupFile().then(function() {
          res.status(400).json({ success: false, message: 'Select a supported document, client and languages, and acknowledge the Azure notice.' });
        });
      }
      var body = {
        client: fields.client,
        sourceLanguage: fields.sourceLanguage,
        targetLanguage: fields.targetLanguage,
        glossary: fields.glossary
      };
      if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(body.client)) {
        return cleanupFile().then(function() {
          res.status(400).json({ success: false, message: 'Select a valid Azure client.' });
        });
      }
      var languages;
      try { languages = utilityLanguages(body.sourceLanguage, body.targetLanguage); }
      catch (error) {
        return cleanupFile().then(function() {
          res.status(error.statusCode).json({ success: false, message: error.message });
        });
      }
      loadUtilityOptions(req.params.tenant, body).then(function(options) {
        if (!credentials.hasUsableDocumentStorage(options.credentials.documentStorage)) {
          throw Object.assign(new Error('Document translation storage must be configured with SAS URLs valid for at least 10 minutes.'), { statusCode: 422 });
        }
        return fs.readFile(file.path).then(function(buffer) {
          return documentTranslation.translate({
            credentials: options.credentials,
            glossary: options.glossary,
            sourceLanguage: languages.sourceLanguage,
            targetLanguage: languages.targetLanguage,
            extension: extension,
            contentType: mime.getType(extension) || 'application/octet-stream',
            file: buffer
          }).then(function(result) {
            var originalName = path.basename(file.name || 'translated-document' + extension, extension);
            var outputName = originalName + '_' + languages.targetLanguage + extension;
            res.setHeader('Cache-Control', 'no-store');
            if (result.cleanupWarning) res.setHeader('X-Translation-Cleanup-Warning', 'true');
            res.type(result.contentType);
            res.attachment(outputName);
            res.send(result.file);
          });
        });
      }).catch(function(error) {
        utilityError(res, error);
      }).then(cleanupFile, function(error) {
        return cleanupFile().then(function() { throw error; });
      }).catch(function(error) {
        if (!res.headersSent) utilityError(res, error);
      });
    });
  });
});

function jobStore(tenant) {
  return new Promise(function(resolve, reject) {
    database.getDatabase(function(error, db) {
      if (error) return reject(error);
      if (!db.conn || !db.conn.db) return reject(new Error('Translation job database is unavailable.'));
      resolve(translationJobs.createStore(db.conn.db.collection('ai_translation_jobs')));
    }, tenant);
  });
}

function publicJob(job, user, isAdmin) {
  if (!job) return null;
  var owner = job.ownerId === String(user._id);
  var result = { jobId: job.jobId, status: job.status, phase: job.phase, stale: job.stale,
    startedAt: job.startedAt, completedBatches: job.completedBatches, totalBatches: job.totalBatches,
    owner: owner, canRecover: isAdmin && job.stale };
  if (owner) {
    result.targetLanguage = job.targetLanguage;
    result.copyId = job.copyId;
    result.message = job.message;
  }
  return result;
}

function runJob(plugin, jobs, courseId, jobId, options) {
  var timer = timers.setInterval(function() {
    jobs.heartbeat(courseId, jobId).catch(function(error) {
      logger.log('warn', 'Could not update AI translation job heartbeat' + (error.code ? ': ' + error.code : ''));
    });
  }, 10000);
  options.onProgress = function(phase, completed, total) {
    return jobs.progress(courseId, jobId, phase, completed, total);
  };
  options.onCreated = function(copyId) { return jobs.created(courseId, jobId, copyId); };
  new Promise(function(resolve, reject) {
    plugin.translateWithAzure(options, function(error, result) {
      if (error) reject(error); else resolve(result);
    });
  }).then(function(result) {
    return jobs.complete(courseId, jobId, result.course._id);
  }, function(error) {
    var safe = [409, 422, 429, 502, 504].includes(error.statusCode) && typeof error.message === 'string';
    return jobs.fail(courseId, jobId, safe ? error.message :
      'Translation failed. Check your courses for an incomplete copy before trying again.', error.courseId);
  }).catch(function(error) {
    logger.log('error', 'Could not save AI translation job outcome' + (error.code ? ': ' + error.code : ''));
  }).then(function() { timers.clearInterval(timer); });
}

server.get('/ai-translation/:tenant/course/:courseId/job', function(req, res) {
  authorize(req, res, function(user, isAdmin) {
    courseAccess(req, res, user, function() {
      jobStore(req.params.tenant).then(function(jobs) {
        return jobs.get(req.params.courseId);
      }).then(function(job) {
        res.setHeader('Cache-Control', 'no-store');
        res.json({ success: true, job: publicJob(job, user, isAdmin) });
      }, function(error) { fail(res, error); });
    });
  });
});

server.post('/ai-translation/:tenant/course/:courseId/job/recover', function(req, res) {
  authorize(req, res, function(user, isAdmin) {
    if (!isAdmin) return res.status(403).json({ success: false, message: 'Only administrators can recover translation jobs.' });
    if (!req.is('application/json') || !req.body || req.body.confirmed !== true ||
        typeof req.body.jobId !== 'string' || !/^[a-f0-9]{32}$/.test(req.body.jobId) ||
        Object.keys(req.body).some(function(key) { return !['jobId', 'confirmed'].includes(key); })) {
      return res.status(400).json({ success: false, message: 'Confirm that the previous worker has stopped.' });
    }
    courseAccess(req, res, user, function() {
      jobStore(req.params.tenant).then(function(jobs) {
        return jobs.recover(req.params.courseId, req.body.jobId);
      }).then(function() {
        res.setHeader('Cache-Control', 'no-store');
        res.json({ success: true });
      }, function(error) {
        if (error.statusCode === 409) return res.status(409).json({ success: false, message: error.message });
        fail(res, error);
      });
    });
  });
});

server.post('/ai-translation/:tenant/course/:courseId', function(req, res) {
  authorize(req, res, function(user) {
    var body = req.body;
    if (!req.is('application/json') || !body || typeof body !== 'object' ||
        Object.keys(body).some(function(key) { return !['client', 'targetLanguage', 'direction', 'consent', 'glossary'].includes(key); }) ||
        typeof body.client !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(body.client) ||
        body.glossary !== undefined && (typeof body.glossary !== 'string' ||
          !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(body.glossary)) ||
        typeof body.targetLanguage !== 'string' || !['ltr', 'rtl'].includes(body.direction) || body.consent !== true) {
      return res.status(400).json({ success: false, message: 'Select a client, target language and direction, and acknowledge the Azure notice.' });
    }
    courseAccess(req, res, user, function(plugin) {
      var instance;
      try { instance = store(); }
      catch (error) { return fail(res, error); }
      Promise.all([instance.load(req.params.tenant, body.client),
        body.glossary ? glossaryStore(req.params.tenant, body.client).then(function(glossaries) {
          return glossaries.load(body.client, body.glossary);
        }) : Promise.resolve(null),
        jobStore(req.params.tenant)]).then(function(config) {
        var jobs = config[2];
        return jobs.start(req.params.courseId, String(user._id), body.targetLanguage).then(function(job) {
          runJob(plugin, jobs, req.params.courseId, job.jobId, {
            sourceCourseId: req.params.courseId, targetLanguage: body.targetLanguage,
            direction: body.direction, credentials: config[0], glossary: config[1]
          });
          res.setHeader('Cache-Control', 'no-store');
          res.status(202).json({ success: true, jobId: job.jobId });
        });
      }).catch(function(error) {
        if (res.destroyed) return;
        if (error.code === 'ENOENT') return res.status(404).json({ success: false, message: 'The selected Azure client or glossary is unavailable.' });
        if (error.statusCode) return res.status(error.statusCode).json({ success: false, message: error.message });
        fail(res, error);
      });
    });
  });
});
