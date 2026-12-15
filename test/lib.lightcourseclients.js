var assert = require('assert');
var EventEmitter = require('events');
var fs = require('fs');
var path = require('path');
var vm = require('vm');
var createRequire = require('module').createRequire;
var Readable = require('stream').Readable;
var express = require('express');
var request = require('supertest');
var docx = require('docx');
var MongooseDB = require('../lib/dml/mongoose');
var mongoose = require('mongoose');

var ROOT = path.join(__dirname, '..');
var CLIENT = 'a'.repeat(24), OTHER = 'b'.repeat(24);

function load(file, mocks) {
  var filename = path.join(ROOT, file), nativeRequire = createRequire(filename);
  var module = { exports: {} };
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
    module: module, exports: module.exports, Buffer: Buffer, process: process, console: console,
    require: function(name) { return Object.prototype.hasOwnProperty.call(mocks, name) ? mocks[name] : nativeRequire(name); }
  }, { filename: filename });
  return module.exports;
}

function copy(value) { return JSON.parse(JSON.stringify(value)); }

function harness() {
  var app = express(), events = new EventEmitter(), files = {};
  var user = { _id: 'user', tenant: { _id: 'tenant' }, admin: true };
  var clients = [
    { _id: CLIENT, _tenantId: 'tenant', name: 'Client', notes: '<p>Notes</p>', documents: [] },
    { _id: OTHER, _tenantId: 'other', name: 'Other', documents: [] }
  ];
  var courses = [], templates = [];
  function value(record, key) {
    return key.split('.').reduce(function(item, part) { return item && item[part]; }, record);
  }
  function matches(record, query) {
    return Object.keys(query || {}).every(function(key) {
      if (key === 'documents.id') return record.documents.some(function(item) { return item.id === query[key]; });
      return String(value(record, key)) === String(query[key]);
    });
  }
  var db = {
    retrieve: function(type, query, options, done) {
      var source = type === 'lightcourseclient' ? clients : type === 'lightcourse' ? courses : templates;
      done(null, copy(source.filter(function(item) { return matches(item, query); })));
    },
    getModel: function() {
      return {
        findOneAndDelete: function(query, done) {
          var index = clients.findIndex(function(item) { return matches(item, query); });
          done(null, index === -1 ? null : clients.splice(index, 1)[0]);
        },
        findOneAndUpdate: function(query, update, options, done) {
          var client = clients.find(function(item) { return matches(item, query); });
          if (!client) return done(null, null);
          if (update.$push) client.documents.push(copy(update.$push.documents));
          if (update.$pull) client.documents = client.documents.filter(function(item) { return item.id !== update.$pull.documents.id; });
          done(null, copy(client));
        }
      };
    }
  };
  var database = { getDatabase: function(done) { done(null, db); } };
  var permissions = {
    buildResourceString: function(tenant, resource) { return resource; },
    hasPermission: function(id, action, resource, done) { done(null, user.admin || action === 'read'); }
  };
  var users = { getCurrentUser: function() { return user; } };
  var links = load('lib/lightcourse/clientLinks.js', { '../permissions': permissions, '../usermanager': users });
  function Base() {}
  Base.prototype.retrieve = function(query, options, done) {
    var self = this;
    db.retrieve('lightcourseclient', query, options, function(error, records) {
      if (error || !records.length) return done(error, records);
      self.hasPermission('retrieve', user._id, user.tenant._id, records[0], function(err, allowed) {
        done(err || (!allowed ? new Error('Permission denied') : null), allowed ? records : []);
      });
    });
  };
  Base.prototype.create = function(data, done) {
    data._id = 'c'.repeat(24); data._tenantId = user.tenant._id; clients.push(copy(data)); done(null, data);
  };
  Base.prototype.update = function(query, delta, done) {
    var client = clients.find(function(item) { return matches(item, query); });
    if (!client) return done(new Error('Client not found'));
    var self = this;
    self.hasPermission('update', user._id, user.tenant._id, client, function(error, allowed) {
      if (error || !allowed) return done(error || new Error('Permission denied'));
      Object.assign(client, delta); done(null, client);
    });
  };
  Base.prototype.destroy = function(query, force, done) {
    var index = clients.findIndex(function(item) { return matches(item, query); });
    if (index !== -1) clients.splice(index, 1);
    done(null);
  };
  var storage = {
    putFileContents: function(file, options, buffer, done) { files[file] = Buffer.from(buffer); done(null); },
    deleteFile: function(file, done) { delete files[file]; done(null); },
    createReadStream: function(file, done) {
      done(files[file] ? Readable.from([files[file]]) : Readable.from((async function*() { throw new Error('Missing file'); })()));
    }
  };
  var rest = {};
  ['post', 'get', 'delete'].forEach(function(method) {
    rest[method] = function(route, handler) { app[method]('/api' + route, handler); };
  });
  var Plugin = load('plugins/content/lightcourseclient/index.js', {
    '../../../lib/contentmanager': { ContentPlugin: Base, errors: { ContentPermissionError: Error } },
    '../../../lib/database': database,
    '../../../lib/configuration': { getMaxFileUploadSize: function() { return 1024 * 1024; }, getConfig: function() { return 'localfs'; } },
    '../../../lib/filestorage': { getStorage: function(name, done) { done(null, storage); } },
    '../../../lib/lightcourse/clientLinks': links,
    '../../../lib/permissions': permissions,
    '../../../lib/usermanager': users,
    '../../../lib/logger': { log: function() {} },
    '../../../lib/rest': rest,
    '../../../': function() { return events; }
  });
  events.emit('serverStarted');
  app.use(function(error, req, res, next) { res.status(500).json({ message: error.message }); });
  return { app: app, user: user, clients: clients, courses: courses, templates: templates,
    files: files, storage: storage, plugin: new Plugin(), db: db, links: links };
}

describe('light course clients', function() {
  var h;
  beforeEach(function() { h = harness(); });

  it('imports the client schema with persistent document metadata', function(done) {
    var db = new MongooseDB();
    var definition = JSON.parse(fs.readFileSync(path.join(ROOT, 'plugins/content/lightcourseclient/model.schema'), 'utf8'));
    db.importSchema('http://localhost/system/lightcourseclient.schema', definition, function(error, schema) {
      if (error) return done(error);
      var connection = mongoose.createConnection();
      db.conn = connection;
      db._models = {};
      db.addSchema('lightcourseclient', schema);
      var Model = db.getModel('lightcourseclient');
      var record = new Model({ name: 'Client', documents: [{
        id: 'document', name: 'guide.pdf', path: 'stored/path', repository: 'localfs', size: 12, mimeType: 'application/pdf'
      }] });
      var validationError = record.validateSync();
      if (validationError) return done(validationError);
      var saved = record.toObject().documents[0];
      assert.strictEqual(saved.id, 'document');
      assert.strictEqual(saved.path, 'stored/path');
      done();
    });
  });

  it('validates linked clients against the current tenant and read permission', function(done) {
    h.links.validate(h.db, OTHER, 'tenant', function(error) {
      assert(error && /unavailable/.test(error.message));
      h.links.validate(h.db, CLIENT, 'tenant', function(err) {
        assert.ifError(err);
        h.links.validate(h.db, '../bad', 'tenant', function(invalid) {
          assert(invalid && /Invalid/.test(invalid.message));
          done();
        });
      });
    });
  });

  it('blocks deletion while a course or template links the client', async function() {
    function destroy() {
      return new Promise(function(resolve, reject) {
        h.plugin.destroy({ _id: CLIENT }, function(error) { if (error) reject(error); else resolve(); });
      });
    }
    h.courses.push({ _tenantId: 'tenant', clientId: CLIENT });
    await assert.rejects(destroy(), /Unlink/);
    h.courses.length = 0;
    h.templates.push({ _tenantId: 'tenant', contentSnapshot: { clientId: CLIENT } });
    await assert.rejects(destroy(), /Unlink/);
    h.templates.length = 0;
    await destroy();
    assert(!h.clients.some(function(item) { return item._id === CLIENT; }));
  });

  it('removes documents added immediately before the client is deleted', async function() {
    var getModel = h.db.getModel;
    h.db.getModel = function() {
      var model = getModel();
      var remove = model.findOneAndDelete;
      model.findOneAndDelete = function(query, done) {
        h.clients[0].documents.push({ id: 'late', path: 'late.pdf', repository: 'localfs' });
        h.files['late.pdf'] = Buffer.from('document');
        remove(query, done);
      };
      return model;
    };
    await new Promise(function(resolve, reject) {
      h.plugin.destroy({ _id: CLIENT }, function(error) { if (error) reject(error); else resolve(); });
    });
    assert.strictEqual(h.files['late.pdf'], undefined);
  });

  it('uploads and downloads documents with tenant and role checks, then removes their stored bytes', async function() {
    var pdf = Buffer.from('%PDF-1.4\nexample');
    var uploaded = await request(h.app).post('/api/content/lightcourseclient/' + CLIENT + '/documents/upload')
      .attach('file', pdf, 'guide.pdf').expect(200);
    var id = uploaded.body.id;
    assert.strictEqual(uploaded.body.name, 'guide.pdf');
    assert.strictEqual(h.clients[0].documents.length, 1);
    var listed = await new Promise(function(resolve, reject) {
      h.plugin.retrieve({ _id: CLIENT }, { jsonOnly: true }, function(error, records) {
        if (error) reject(error); else resolve(records);
      });
    });
    assert.strictEqual(listed[0].documents[0].path, undefined);
    assert.strictEqual(listed[0].documents[0].repository, undefined);
    var storedPath = h.clients[0].documents[0].path;
    assert.deepStrictEqual(h.files[storedPath], pdf);
    h.user.admin = false;
    var download = await request(h.app).get('/api/content/lightcourseclient/' + CLIENT + '/documents/' + id).expect(200);
    assert.deepStrictEqual(download.body, pdf);
    assert(/attachment/.test(download.headers['content-disposition']));
    await request(h.app).post('/api/content/lightcourseclient/' + CLIENT + '/documents/upload').attach('file', pdf, 'guide.pdf').expect(403);
    await request(h.app).delete('/api/content/lightcourseclient/' + CLIENT + '/documents/' + id).expect(403);
    await request(h.app).get('/api/content/lightcourseclient/' + OTHER + '/documents/' + id).expect(404);
    h.user.admin = true;
    await request(h.app).delete('/api/content/lightcourseclient/' + CLIENT + '/documents/' + id).expect(200);
    assert.strictEqual(h.clients[0].documents.length, 0);
    assert.strictEqual(h.files[storedPath], undefined);
  });

  it('accepts Word documents and rejects disguised or unsupported files', async function() {
    var buffer = await docx.Packer.toBuffer(new docx.Document({ sections: [{ children: [new docx.Paragraph('Guide')] }] }));
    await request(h.app).post('/api/content/lightcourseclient/' + CLIENT + '/documents/upload')
      .attach('file', buffer, 'guide.docx').expect(200);
    await request(h.app).post('/api/content/lightcourseclient/' + CLIENT + '/documents/upload')
      .attach('file', Buffer.from('d0cf11e0a1b11ae100', 'hex'), 'guide.doc').expect(200);
    await request(h.app).post('/api/content/lightcourseclient/' + CLIENT + '/documents/upload')
      .attach('file', Buffer.from('not a PDF'), 'guide.pdf').expect(400);
    await request(h.app).post('/api/content/lightcourseclient/' + CLIENT + '/documents/upload')
      .attach('file', Buffer.from('%PDF-test'), 'guide.html').expect(400);
    await request(h.app).post('/api/content/lightcourseclient/' + CLIENT + '/documents/upload')
      .attach('file', Buffer.from('not a zip'), 'guide.docx').expect(400);
    assert.strictEqual(h.clients[0].documents.length, 2);
  });

  it('removes partial storage writes when an upload fails', async function() {
    h.storage.putFileContents = function(file, options, buffer, done) {
      h.files[file] = buffer;
      done(new Error('Write failed'));
    };
    await request(h.app).post('/api/content/lightcourseclient/' + CLIENT + '/documents/upload')
      .attach('file', Buffer.from('%PDF-test'), 'guide.pdf').expect(500);
    assert.strictEqual(Object.keys(h.files).length, 0);
    assert.strictEqual(h.clients[0].documents.length, 0);
  });

  it('does not allow client document metadata to be changed through generic updates', function(done) {
    h.plugin.update({ _id: CLIENT }, { documents: [] }, function(error) {
      assert(error && /Only client name and notes/.test(error.message));
      done();
    });
  });
});
