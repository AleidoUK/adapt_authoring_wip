var assert = require('assert');
var baseline = require('../lib/fullCourseTranslationBaseline');

var SOURCE = 'a'.repeat(24), COPY = 'b'.repeat(24), SNAPSHOT = 'c'.repeat(64);

function field(id, value, location) {
  return { id: id, recordType: 'component', recordId: id, location: location || [], path: ['body'], value: value };
}

function inventory(fields) {
  return { version: 1, courseId: SOURCE, sourceLanguage: 'en', snapshot: SNAPSHOT, warnings: [], fields: fields };
}

function collection() {
  var records = new Map(), store = {
    records: records,
    insertOne: async function(document) {
      if (store.failId && document._id.endsWith(store.failId)) throw new Error('Storage unavailable');
      if (records.has(document._id)) throw new Error('Duplicate');
      records.set(document._id, document);
    },
    findOne: async function(query) {
      var doc = records.get(query._id);
      return doc && (!query.attempt || query.attempt === doc.attempt) ? doc : null;
    },
    deleteOne: async function(query) {
      var doc = await store.findOne(query);
      if (doc) records.delete(query._id);
    },
    deleteMany: async function(query) {
      for (var key of records.keys()) if (key >= query._id.$gte && key < query._id.$lt) records.delete(key);
    }
  };
  return store;
}

describe('full-course translation source baselines', function() {
  it('stores and reads an exact chunked source inventory and removes only the requested copy', async function() {
    var db = collection(), data = inventory([field('one', 'A'.repeat(4 * 1024 * 1024) + '😀\r\n')]);
    var prepared = baseline.prepare(data);
    assert.strictEqual(prepared.chunks, 2);
    await baseline.save(db, COPY, prepared);
    var stored = await baseline.load(db, COPY);
    assert.deepStrictEqual(stored.fields, data.fields);
    assert.strictEqual(stored.snapshot, SNAPSHOT);
    await baseline.save(db, 'd'.repeat(24), baseline.prepare(inventory([field('two', 'Other')])));
    await db.insertOne({ _id: COPY + ':resolution:' + 'f'.repeat(64) });
    await db.insertOne({ _id: COPY + ':resolution-attempt:' + 'f'.repeat(64) });
    await db.insertOne({ _id: 'd'.repeat(24) + ':resolution:' + 'f'.repeat(64) });
    await baseline.remove(db, COPY);
    assert.strictEqual(await baseline.load(db, COPY), null);
    assert(!db.records.has(COPY + ':resolution:' + 'f'.repeat(64)));
    assert(!db.records.has(COPY + ':resolution-attempt:' + 'f'.repeat(64)));
    assert(db.records.has('d'.repeat(24) + ':resolution:' + 'f'.repeat(64)));
    assert.strictEqual((await baseline.load(db, 'd'.repeat(24))).fields[0].value, 'Other');
  });

  it('cleans up partial writes and detects missing or corrupted baseline data', async function() {
    var db = collection(), prepared = baseline.prepare(inventory([field('one', 'Hello')]));
    db.failId = ':manifest';
    await assert.rejects(baseline.save(db, COPY, prepared), /Storage unavailable/);
    assert.strictEqual(db.records.size, 0);
    db.failId = null;
    await baseline.save(db, COPY, prepared);
    var manifest = db.records.get(COPY + ':manifest');
    var key = COPY + ':' + manifest.attempt + ':0';
    db.records.get(key).data = Buffer.from('broken');
    await assert.rejects(baseline.load(db, COPY), /incomplete|corrupt/);
    db.records.delete(key);
    await assert.rejects(baseline.load(db, COPY), /incomplete/);
    await assert.rejects(baseline.save(db, COPY, prepared), /Duplicate/);
    assert(db.records.has(COPY + ':manifest'));
  });

  it('persists import issues with the baseline and detects an inconsistent issue count', async function() {
    var db = collection(), issues = [{ fieldId: 'one', source: 'Hello {{name}}', target: 'XXX' }];
    await baseline.save(db, COPY, baseline.prepare(inventory([field('one', 'Hello {{name}}')]), issues));
    assert.deepStrictEqual((await baseline.load(db, COPY)).importIssues, issues);
    db.records.get(COPY + ':manifest').importIssueCount = 0;
    await assert.rejects(baseline.load(db, COPY), /inconsistent/);
  });

  it('identifies changed, moved, added and removed fields without guessing missing baselines', function() {
    var old = inventory([field('a', 'Before'), field('b', 'Same', [{ id: 'old' }]), field('c', 'Removed')]);
    var current = inventory([field('b', 'Same', [{ id: 'new' }]), field('a', 'After'), field('d', 'Added')]);
    var changes = baseline.changes(old, current);
    assert.deepStrictEqual(changes.map(function(item) { return item.type; }), ['moved', 'changed', 'added', 'removed']);
    assert.strictEqual(changes[1].previous.value, 'Before');
    assert.strictEqual(changes[1].current.value, 'After');
    assert.strictEqual(changes[1].moved, true);
    var inserted = inventory([field('new', 'New'), field('a', 'Before'),
      field('b', 'Same', [{ id: 'old' }]), field('c', 'Removed')]);
    assert.deepStrictEqual(baseline.changes(old, inserted).map(function(item) { return item.type; }), ['added']);
    assert.throws(function() { baseline.changes(null, current); }, /does not belong/);
    assert.throws(function() { baseline.changes(old, inventory([field('a', '1'), field('a', '2')])); }, /duplicate/);
  });

  it('reports an omitted inactive extension field only after it becomes active', function() {
    var before = inventory([field('title', 'Title')]);
    var current = inventory([field('title', 'Title'), field('help', 'Help')]);
    current.inactiveExtensionFields = ['help'];
    assert.deepStrictEqual(baseline.changes(before, current), []);
    var legacy = inventory(current.fields);
    assert.deepStrictEqual(baseline.changes(legacy, current), []);
    current.inactiveExtensionFields = [];
    assert.deepStrictEqual(baseline.changes(before, current).map(function(change) {
      return [change.type, change.current.id];
    }), [['added', 'help']]);
  });
});
