// LICENCE https://github.com/adaptlearning/adapt_authoring/blob/master/LICENSE
var async = require('async');
var crypto = require('crypto');
var formidable = require('formidable');
var fs = require('fs-extra');
var path = require('path');
var util = require('util');
var yauzl = require('yauzl');
var configuration = require('../../../lib/configuration');
var contentmanager = require('../../../lib/contentmanager');
var ContentPlugin = contentmanager.ContentPlugin;
var database = require('../../../lib/database');
var filestorage = require('../../../lib/filestorage');
var clientLinks = require('../../../lib/lightcourse/clientLinks');
var permissionAction = require('../../../lib/lightcourse/permissionAction');
var logger = require('../../../lib/logger');
var origin = require('../../../');
var permissions = require('../../../lib/permissions');
var rest = require('../../../lib/rest');
var usermanager = require('../../../lib/usermanager');

function LightCourseClientContent() {}
util.inherits(LightCourseClientContent, ContentPlugin);

LightCourseClientContent.prototype.getModelName = function() {
  return 'lightcourseclient';
};

LightCourseClientContent.prototype.hasPermission = function(action, userId, tenantId, item, next) {
  if (item && item._tenantId && String(item._tenantId) !== String(tenantId)) return next(null, false);
  var resource = permissions.buildResourceString(tenantId, '/api/content/lightcourseclient/' + (item && item._id || '*'));
  permissions.hasPermission(userId, permissionAction.normalize(action), resource, next);
};

LightCourseClientContent.prototype.retrieve = function(search, options, next) {
  ContentPlugin.prototype.retrieve.call(this, search, options, function(error, records) {
    if (error || !records) return next(error, records);
    next(null, records.map(function(record) {
      var result = JSON.parse(JSON.stringify(record));
      (result.documents || []).forEach(function(document) {
        delete document.path;
        delete document.repository;
      });
      return result;
    }));
  });
};

LightCourseClientContent.prototype.create = function(data, next) {
  if (!data || typeof data.name !== 'string' || !data.name.trim()) return next(new Error('Client name is required.'));
  if (data.documents && data.documents.length) return next(new Error('Upload documents separately.'));
  if (data.notes !== undefined && typeof data.notes !== 'string') return next(new Error('Client notes must be text.'));
  ContentPlugin.prototype.create.call(this, {
    name: data.name.trim(), notes: data.notes || '', documents: [], createdBy: usermanager.getCurrentUser()._id
  }, next);
};

LightCourseClientContent.prototype.update = function(search, delta, next) {
  if (Object.keys(delta).some(function(key) { return ['_id', 'name', 'notes'].indexOf(key) === -1; })) {
    return next(new Error('Only client name and notes can be updated.'));
  }
  if (delta.name !== undefined) {
    if (typeof delta.name !== 'string' || !delta.name.trim()) return next(new Error('Client name is required.'));
    delta.name = delta.name.trim();
  }
  if (delta.notes !== undefined && typeof delta.notes !== 'string') return next(new Error('Client notes must be text.'));
  var self = this;
  this.retrieve(search, { jsonOnly: true }, function(error, clients) {
    if (error) return next(error);
    if (!clients || clients.length !== 1) return next(new Error('Client not found.'));
    ContentPlugin.prototype.update.call(self, { _id: clients[0]._id, _tenantId: clients[0]._tenantId }, delta, next);
  });
};

LightCourseClientContent.prototype.destroy = function(search, force, next) {
  if (typeof force === 'function') { next = force; force = false; }
  var self = this;
  var user = usermanager.getCurrentUser();
  this.retrieve(search, { jsonOnly: true }, function(error, clients) {
    if (error) return next(error);
    if (!clients || !clients.length) return next(null);
    if (clients.length !== 1) return next(new Error('Select one client to delete.'));
    var client = clients[0];
    self.hasPermission('delete', user._id, user.tenant._id, client, function(permissionError, allowed) {
      if (permissionError) return next(permissionError);
      if (!allowed && !force) return next(new contentmanager.errors.ContentPermissionError());
      database.getDatabase(function(databaseError, db) {
        if (databaseError) return next(databaseError);
        clientLinks.findUses(db, String(client._id), user.tenant._id, function(usesError, inUse) {
          if (usesError) return next(usesError);
          if (inUse) return next(new Error('Unlink this client from all courses and templates before deleting it.'));
          db.getModel('lightcourseclient').findOneAndDelete({ _id: client._id, _tenantId: client._tenantId },
            function(deleteError, deleted) {
              if (deleteError) return next(deleteError);
              if (!deleted) return next(new Error('Client was already deleted.'));
              async.eachSeries(deleted.documents || [], removeStoredDocument, function(fileError) {
                if (fileError) {
                  logger.log('error', 'Client deleted but a document could not be removed', fileError);
                  return next(new Error('The client was deleted, but a document could not be removed from storage.'));
                }
                next(null, { success: true });
              });
            });
        });
      });
    });
  });
};

function removeStoredDocument(document, next) {
  filestorage.getStorage(document.repository, function(error, storage) {
    if (error) return next(error);
    storage.deleteFile(document.path, next);
  });
}

function statusError(status, message) {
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

async function getClient(id, action) {
  if (!/^[a-f0-9]{24}$/i.test(id)) throw statusError(400, 'Invalid client ID.');
  var user = usermanager.getCurrentUser();
  var db = await call(database, 'getDatabase');
  var records = await call(db, 'retrieve', 'lightcourseclient', { _id: id, _tenantId: user.tenant._id }, { jsonOnly: true });
  if (!records || records.length !== 1 || String(records[0]._tenantId) !== String(user.tenant._id)) {
    throw statusError(404, 'Client not found.');
  }
  var permitted = await call(new LightCourseClientContent(), 'hasPermission', action, user._id, user.tenant._id, records[0]);
  if (!permitted) throw statusError(403, 'You are not permitted to do that.');
  return { db: db, client: records[0], tenantId: user.tenant._id };
}

function parseUpload(req, paths) {
  return new Promise(function(resolve, reject) {
    var form = new formidable.IncomingForm();
    form.maxFileSize = configuration.getMaxFileUploadSize('document');
    form.on('fileBegin', function(name, file) { paths.push(file.path); });
    form.parse(req, function(error, fields, files) {
      if (error) return reject(statusError(400, 'Document upload failed: ' + error.message));
      if (paths.length !== 1 || !files.file || Array.isArray(files.file)) {
        return reject(statusError(400, 'Select one document to upload.'));
      }
      resolve(files.file);
    });
  });
}

function validDocx(buffer) {
  return new Promise(function(resolve, reject) {
    yauzl.fromBuffer(buffer, { lazyEntries: true }, function(error, zip) {
      if (error) return resolve(false);
      var found = new Set();
      zip.on('error', function() { resolve(false); });
      zip.on('entry', function(entry) {
        if (entry.fileName === '[Content_Types].xml' || entry.fileName === 'word/document.xml') found.add(entry.fileName);
        zip.readEntry();
      });
      zip.on('end', function() { resolve(found.size === 2); });
      zip.readEntry();
    });
  });
}

async function documentType(file, buffer) {
  var extension = path.extname(file.name || '').toLowerCase();
  if (extension === '.pdf' && buffer.slice(0, 5).toString('ascii') === '%PDF-') return 'application/pdf';
  if (extension === '.doc' && buffer.slice(0, 8).equals(Buffer.from('d0cf11e0a1b11ae1', 'hex'))) {
    return 'application/msword';
  }
  if (extension === '.docx' && await validDocx(buffer)) {
    return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  }
  throw statusError(400, 'Upload a valid PDF, DOC or DOCX document.');
}

function endpoint(handler) {
  return function(req, res, next) {
    handler(req, res).catch(function(error) {
      if (!error.statusCode) return next(error);
      res.status(error.statusCode).json({ success: false, message: error.message });
    });
  };
}

async function uploadDocument(req, res) {
  var context = await getClient(req.params.id, 'update');
  var paths = [];
  try {
    var file = await parseUpload(req, paths);
    if (file.size > configuration.getMaxFileUploadSize('document')) throw statusError(400, 'Document exceeds the upload limit.');
    var name = path.basename((file.name || '').replace(/\\/g, '/'));
    if (!name || /[\x00-\x1f\x7f]/.test(name)) throw statusError(400, 'Invalid document filename.');
    var buffer = await fs.readFile(file.path);
    var mimeType = await documentType(file, buffer);
    var document = {
      id: crypto.randomBytes(16).toString('hex'), name: name,
      repository: configuration.getConfig('filestorage') || 'localfs',
      size: buffer.length, mimeType: mimeType
    };
    document.path = path.join('lightcourseclientdocs', document.id + path.extname(name).toLowerCase());
    var storage = await call(filestorage, 'getStorage', document.repository);
    try {
      await call(storage, 'putFileContents', document.path, {}, buffer);
      var updated = await call(context.db.getModel('lightcourseclient'), 'findOneAndUpdate',
        { _id: context.client._id, _tenantId: context.tenantId }, { $push: { documents: document } }, { new: true });
      if (!updated) throw statusError(409, 'The client was deleted while the document was being uploaded.');
    } catch (error) {
      try { await call(storage, 'deleteFile', document.path); }
      catch (cleanupError) { logger.log('error', 'Could not remove a failed client document upload', cleanupError); }
      throw error;
    }
    res.json({ id: document.id, name: document.name, size: document.size, mimeType: document.mimeType });
  } finally {
    for (var temporaryPath of paths) await fs.remove(temporaryPath);
  }
}

async function serveDocument(req, res) {
  var context = await getClient(req.params.id, 'read');
  var document = (context.client.documents || []).find(function(item) { return item.id === req.params.documentId; });
  if (!document) throw statusError(404, 'Document not found.');
  var storage = await call(filestorage, 'getStorage', document.repository);
  var stream = await new Promise(function(resolve) { storage.createReadStream(document.path, resolve); });
  stream.on('error', function(error) {
    logger.log('error', 'Could not read client document', error);
    if (!res.headersSent) res.status(500).json({ success: false, message: 'Could not read client document.' });
    else res.destroy(error);
  });
  res.attachment(document.name);
  res.setHeader('Content-Type', 'application/octet-stream');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  stream.pipe(res);
}

async function deleteDocument(req, res) {
  var context = await getClient(req.params.id, 'update');
  var document = (context.client.documents || []).find(function(item) { return item.id === req.params.documentId; });
  if (!document) throw statusError(404, 'Document not found.');
  var updated = await call(context.db.getModel('lightcourseclient'), 'findOneAndUpdate',
    { _id: context.client._id, _tenantId: context.tenantId, 'documents.id': document.id },
    { $pull: { documents: { id: document.id } } }, { new: true });
  if (!updated) throw statusError(409, 'The document was already removed.');
  try { await call({ remove: removeStoredDocument }, 'remove', document); }
  catch (error) {
    logger.log('error', 'Client document removed from record but not storage', error);
    throw statusError(500, 'The document was removed from the client, but could not be removed from storage.');
  }
  res.json({ success: true });
}

origin().once('serverStarted', function() {
  rest.post('/content/lightcourseclient/:id/documents/upload', endpoint(uploadDocument));
  rest.get('/content/lightcourseclient/:id/documents/:documentId', endpoint(serveDocument));
  rest.delete('/content/lightcourseclient/:id/documents/:documentId', endpoint(deleteDocument));
});

module.exports = LightCourseClientContent;
