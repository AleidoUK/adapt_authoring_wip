var assert = require('assert');
var update = require('../lib/fullCourseTranslationUpdate');

var SOURCE = 'a'.repeat(24), COPY = 'b'.repeat(24), ORIGINAL = 'c'.repeat(24), TARGET = 'd'.repeat(24);
function clone(value) { return JSON.parse(JSON.stringify(value)); }

function harness() {
  var h = { record: { _id: TARGET, _courseId: COPY, properties: { body: 'Old', title: 'Reviewer title' } }, hooks: [] };
  h.copy = { _id: COPY, _tenantId: 'tenant', _translation: { sourceCourseId: SOURCE, idMap: [
    { type: 'course', sourceId: SOURCE, copiedId: COPY }, { type: 'component', sourceId: ORIGINAL, copiedId: TARGET }
  ] } };
  h.change = { type: 'changed', current: { recordType: 'component', recordId: ORIGINAL, path: ['properties', 'body'] } };
  h.db = {
    retrieve: function(type, query, options, callback) { callback(null, [clone(h.record)]); },
    getModel: function() { return { findOne: function(query, callback) {
      var doc = clone(h.record), data = clone(doc);
      doc.toObject = function() { return clone(data); };
      doc.set = function(path, value) {
        var parts = path.split('.'), parent = data;
        parts.slice(0, -1).forEach(function(key) { parent = parent[key]; });
        parent[parts[parts.length - 1]] = value;
      };
      doc.markModified = function() {};
      doc.save = function(done) {
        if (h.beforeSave) h.beforeSave();
        if (JSON.stringify(doc.$where.properties) !== JSON.stringify(h.record.properties)) {
          var error = new Error('conflict'); error.name = 'DocumentNotFoundError'; return done(error);
        }
        h.record.properties.body = data.properties.body;
        done(null, doc);
      };
      callback(null, doc);
    } }; }
  };
  h.manager = { processContentHooks: function(action, type, data, options, callback) {
    h.hooks.push(options.when);
    if (h.mutateHook && options.when === 'pre') data[1].properties.body = 'Altered by hook';
    callback(null, data);
  } };
  h.apply = function(verify) { return update.apply({ db: h.db, manager: h.manager, copy: h.copy,
    change: h.change, expected: 'Old', value: 'New', verifySource: verify || async function() {} }); };
  return h;
}

describe('guarded manual translation update', function() {
  it('updates one mapped field and runs the normal content hooks', async function() {
    var h = harness(); await h.apply();
    assert.strictEqual(h.record.properties.body, 'New');
    assert.strictEqual(h.record.properties.title, 'Reviewer title');
    assert.deepStrictEqual(h.hooks, ['pre', 'post']);
  });

  it('rejects concurrent edits to the target or its containing object without overwriting them', async function() {
    var h = harness(); h.beforeSave = function() { h.record.properties.title = 'New reviewer edit'; };
    await assert.rejects(h.apply(), function(error) { return error.statusCode === 409; });
    assert.deepStrictEqual(h.record.properties, { body: 'Old', title: 'New reviewer edit' });
    assert.deepStrictEqual(h.hooks, ['pre', 'abort']);
  });

  it('does not save when the source becomes stale or a content hook alters the requested update', async function() {
    var h = harness();
    await assert.rejects(h.apply(async function() { throw new Error('Source changed'); }), /Source changed/);
    assert.strictEqual(h.record.properties.body, 'Old');
    assert.deepStrictEqual(h.hooks, ['pre', 'abort']);
    h = harness(); h.mutateHook = true;
    await assert.rejects(h.apply(), /content hook changed/);
    assert.strictEqual(h.record.properties.body, 'Old');
    assert.deepStrictEqual(h.hooks, ['pre', 'abort']);
  });
});
