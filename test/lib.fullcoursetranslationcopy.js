var assert = require('assert');
var fs = require('fs');
var path = require('path');
var copyService = require('../lib/fullCourseCopy');

function clone(value) { return JSON.parse(JSON.stringify(value)); }
function fixture() {
  var source = { _id: 'course', _tenantId: 'tenant', title: 'Source', _isShared: true,
    _shareWithUsers: ['colleague'], _start: { _startIds: [{ _id: 'page' }] } };
  var records = {
    contentobject: [{ _id: 'page', _courseId: 'course', _parentId: 'course', _type: 'page' }],
    article: [{ _id: 'article', _courseId: 'course', _parentId: 'page' }],
    block: [{ _id: 'block', _courseId: 'course', _parentId: 'article' }],
    component: [{ _id: 'component', _courseId: 'course', _parentId: 'block',
      properties: { _link: '#/id/page', title: 'page' } }],
    config: [{ _id: 'config', _courseId: 'course', _defaultLanguage: 'en', _defaultDirection: 'ltr' }],
    courseasset: [{ _id: 'asset-join', _courseId: 'course', _contentTypeId: 'component',
      _contentTypeParentId: 'block', _assetId: 'library-asset', _fieldName: 'image.png' }]
  };
  var h = { source: source, records: records, saved: {}, verifyCount: 0 };
  var sequence = 0;
  h.db = {
    retrieve: function(type, query, options, callback) {
      if (typeof options === 'function') callback = options;
      if (type === 'course') {
        var result = clone(h.saved.course || []);
        if (h.readback === 'missing') delete result[0]._translation;
        if (h.readback === 'mapping') result[0]._translation.idMap[0].copiedId = 'incorrect';
        if (h.readback === 'sourceCourseId') result[0]._translation.sourceCourseId = 'incorrect';
        if (h.readback === 'sourceSnapshot') result[0]._translation.sourceSnapshot = 'incorrect';
        if (h.readback === 'targetLanguage') result[0]._translation.targetLanguage = 'incorrect';
        if (h.readback === 'direction') result[0]._translation.direction = 'incorrect';
        return callback(null, result);
      }
      assert.strictEqual(query._courseId, 'course');
      callback(null, clone(records[type]));
    },
    create: function(type, data, callback) {
      if (h.failCreate === type) return callback(new Error('Create failed'));
      var item = Object.assign(clone(data), { _id: 'new-' + type + '-' + ++sequence });
      (h.saved[type] || (h.saved[type] = [])).push(item);
      callback(null, clone(item));
    },
    update: function(type, query, data, callback) {
      if (h.failStatus && data._translation && data._translation.status === 'failed') {
        return callback(new Error('Mark failed'));
      }
      if (h.failUpdate === type && (!data._translation || data._translation.status !== 'failed')) {
        return callback(new Error('Update failed'));
      }
      var item = (h.saved[type] || []).find(function(record) { return record._id === query._id; });
      if (!item) return callback(null, null);
      Object.assign(item, clone(data));
      callback(null, clone(item));
    }
  };
  h.options = {
    source: source, db: h.db, user: { _id: 'author' },
    createCourse: function(data, callback) {
      var item = Object.assign(clone(data), { _id: 'new-course' });
      h.saved.course = [item];
      callback(null, clone(item));
    },
    translation: {
      sourceSnapshot: 'a'.repeat(64), targetLanguage: 'fr-fr', direction: 'ltr',
      verifySource: async function() {
        h.verifyCount++;
        if (h.stale) throw new Error('Source changed');
      }
    }
  };
  return h;
}

describe('linked full-course translation copies', function() {
  it('retains translation metadata in the course model but omits it from published JSON', async function() {
    var mongoose = require('mongoose');
    var MongooseDB = require('../lib/dml/mongoose');
    var db = new MongooseDB();
    var definition = JSON.parse(fs.readFileSync(path.join(__dirname, '../plugins/content/course/model.schema')));
    var imported = await new Promise(function(resolve, reject) {
      db.importSchema('http://localhost/system/course.schema', definition, function(error, result) {
        if (error) reject(error); else resolve(result);
      });
    });
    db.conn = mongoose.createConnection();
    db._models = {};
    try {
      db.addSchema('course', imported);
      var Course = db.getModel('course');
      assert.strictEqual(new Course({}).toObject()._translation, undefined);
      var metadata = { sourceCourseId: 'original', status: 'awaiting_review',
        idMap: [{ type: 'course', sourceId: 'original', copiedId: 'copy' }] };
      var course = new Course({ _translation: metadata });
      assert.deepStrictEqual(course.toObject()._translation, metadata);
      assert.strictEqual(course.toJSON({ transform: true, forExport: true })._translation, undefined);
    } finally {
      await db.conn.close();
    }
  });

  it('creates a private independently mapped course with shared assets and persistent translation metadata', async function() {
    var h = fixture(), before = clone([h.source, h.records]);
    var result = await copyService.copy(h.options);
    var course = h.saved.course[0], config = h.saved.config[0], component = h.saved.component[0];
    assert.strictEqual(course._isShared, false);
    assert.deepStrictEqual(course._shareWithUsers, []);
    assert.strictEqual(course.createdBy, 'author');
    assert.strictEqual(course._translation.status, 'ready');
    assert.strictEqual(result.course._translation.status, 'ready');
    assert.strictEqual(course._translation.sourceCourseId, 'course');
    assert.strictEqual(course._translation.sourceSnapshot, 'a'.repeat(64));
    assert.strictEqual(course._translation.targetLanguage, 'fr-FR');
    assert.deepStrictEqual(course._translation.idMap, result.idMap);
    assert.deepStrictEqual(result.idMap.map(function(entry) { return entry.type; }),
      ['course', 'contentobject', 'article', 'block', 'component', 'config']);
    assert.strictEqual(config._defaultLanguage, 'fr-FR');
    assert.strictEqual(config._defaultDirection, 'ltr');
    assert.strictEqual(course._start._startIds[0]._id, h.saved.contentobject[0]._id);
    assert.strictEqual(component.properties._link, '#/id/' + h.saved.contentobject[0]._id);
    assert.strictEqual(component.properties.title, 'page');
    assert.strictEqual(h.saved.courseasset[0]._assetId, 'library-asset');
    assert.strictEqual(h.saved.courseasset[0]._contentTypeId, component._id);
    assert.strictEqual(h.saved.courseasset[0]._contentTypeParentId, h.saved.block[0]._id);
    assert.strictEqual(h.verifyCount, 1);
    assert.deepStrictEqual([h.source, h.records], before);
  });

  it('marks incomplete translations failed when copying, remapping, or final verification fails', async function() {
    for (var option of [{ failCreate: 'component' }, { failUpdate: 'config' }, { stale: true }]) {
      var h = fixture();
      Object.assign(h, option);
      await assert.rejects(copyService.copy(h.options), function(error) {
        assert.strictEqual(error.courseId, 'new-course');
        assert(error.message.includes('new-course'));
        return /failed|changed/i.test(error.message);
      });

      assert.strictEqual(h.saved.course[0]._translation.status, 'failed');
      assert.strictEqual(h.saved.course[0]._isShared, false);
    }
  });

  it('rejects a successful update if translation metadata is missing or incorrect on read-back', async function() {
    for (var readback of ['missing', 'mapping', 'sourceCourseId', 'sourceSnapshot', 'targetLanguage', 'direction']) {
      var h = fixture();
      h.readback = readback;
      await assert.rejects(copyService.copy(h.options), /relationship could not be saved/);
      assert.strictEqual(h.saved.course[0]._translation.status, 'failed');
    }
  });

  it('applies translated fields before the final source check and marks failures', async function() {
    var h = fixture();
    h.options.translation.apply = async function(mapping, pageIds) {
      assert.strictEqual(h.saved.course[0]._translation.status, 'creating');
      assert.strictEqual(h.verifyCount, 1);
      assert.strictEqual(pageIds.page, h.saved.contentobject[0]._id);
      assert(mapping.some(function(item) { return item.type === 'component'; }));
    };
    await copyService.copy(h.options);
    assert.strictEqual(h.verifyCount, 2);
    h = fixture();
    h.options.translation.apply = async function() { throw new Error('Apply failed'); };
    await assert.rejects(copyService.copy(h.options), /Apply failed.*new-course/);
    assert.strictEqual(h.saved.course[0]._translation.status, 'failed');
    h = fixture();
    h.options.translation.apply = async function() { h.stale = true; };
    await assert.rejects(copyService.copy(h.options), /Source changed.*new-course/);
    assert.strictEqual(h.saved.course[0]._translation.status, 'failed');
  });

  it('records a created copy before copying content and marks it failed if recording fails', async function() {
    var h = fixture();
    h.options.translation.onCreated = async function(id) {
      assert.strictEqual(id, 'new-course');
      assert.strictEqual(h.saved.contentobject, undefined);
      throw new Error('Job state unavailable');
    };
    await assert.rejects(copyService.copy(h.options), function(error) {
      return error.courseId === 'new-course' && /Job state unavailable/.test(error.message);
    });

    assert.strictEqual(h.saved.course[0]._translation.status, 'failed');
  });

  it('saves the original baseline before finalizing and removes it if the source changes', async function() {
    var h = fixture(), saved, removed;
    h.options.translation.saveBaseline = async function(id) { saved = id; };
    h.options.translation.removeBaseline = async function(id) { removed = id; };
    await copyService.copy(h.options);
    assert.strictEqual(saved, 'new-course');
    assert.strictEqual(removed, undefined);
    assert.strictEqual(h.verifyCount, 2);
    h = fixture();
    h.options.translation.saveBaseline = async function(id) { saved = id; h.stale = true; };
    h.options.translation.removeBaseline = async function(id) { removed = id; };
    await assert.rejects(copyService.copy(h.options), /Source changed/);
    assert.strictEqual(removed, 'new-course');
    assert.strictEqual(h.saved.course[0]._translation.status, 'failed');
  });

  it('reports failures to mark incomplete copies and rejects stale asset associations', async function() {
    var h = fixture();
    h.stale = true;
    h.failStatus = true;
    await assert.rejects(copyService.copy(h.options), /could not be marked as failed: Mark failed/);
    h = fixture();
    h.records.courseasset[0]._contentTypeId = 'missing';
    await assert.rejects(copyService.copy(h.options), /asset association could not be mapped/);
    assert.strictEqual(h.saved.course[0]._translation.status, 'failed');
  });

  it('marks a created course failed if granting its permissions fails', async function() {
    var h = fixture();
    var create = h.options.createCourse;
    h.options.createCourse = function(data, callback) {
      create(data, function(error, course) { callback(new Error('Permission grant failed'), course); });
    };
    await assert.rejects(copyService.copy(h.options), /Permission grant failed/);
    assert.strictEqual(h.saved.course[0]._translation.status, 'failed');
  });

  it('rejects invalid language, direction, snapshot, or a translation as the parent', async function() {
    for (var setting of [
      { targetLanguage: 'not a language' }, { direction: 'sideways' }, { sourceSnapshot: 'stale' }
    ]) {
      var h = fixture();
      Object.assign(h.options.translation, setting);
      await assert.rejects(copyService.copy(h.options));
      assert(!h.saved.course);
    }
    var h = fixture();
    h.source._translation = { status: 'awaiting_review' };
    await assert.rejects(copyService.copy(h.options), /original course/);
    assert(!h.saved.course);
  });

  it('sets the requested right-to-left language and direction', async function() {
    var h = fixture();
    h.options.translation.targetLanguage = 'ar';
    h.options.translation.direction = 'rtl';
    await copyService.copy(h.options);
    assert.strictEqual(h.saved.config[0]._defaultLanguage, 'ar');
    assert.strictEqual(h.saved.config[0]._defaultDirection, 'rtl');
  });

  it('does not retain translation metadata when making an ordinary copy', async function() {
    var h = fixture();
    h.source._translation = { sourceCourseId: 'original', status: 'awaiting_review' };
    delete h.options.translation;
    await copyService.copy(h.options);
    assert(!h.saved.course[0]._translation);
    assert.strictEqual(h.saved.course[0]._isShared, true);
  });
});
