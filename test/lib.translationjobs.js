var assert = require('assert');
var jobsModule = require('../lib/translationJobs');

function collection() {
  var records = new Map();
  function matches(record, query) {
    return Object.keys(query).every(function(key) {
      var condition = query[key], value = record[key];
      if (condition && typeof condition === 'object' && !(condition instanceof Date)) {
        if ('$ne' in condition) return value !== condition.$ne;
        if ('$lt' in condition) return value < condition.$lt;
      }
      return value === condition;
    });
  }
  function apply(record, update) {
    Object.assign(record, update.$set);
    Object.keys(update.$unset || {}).forEach(function(key) { delete record[key]; });
  }
  return {
    findOneAndUpdate: async function(query, update, options) {
      var record = records.get(query._id);
      if (record && !matches(record, query)) throw Object.assign(new Error('duplicate key'), { code: 11000 });
      if (!record) { record = { _id: query._id }; records.set(query._id, record); }
      assert.strictEqual(options.upsert, true);
      apply(record, update);
      return { value: Object.assign({}, record) };
    },
    findOne: async function(query) {
      var record = records.get(query._id);
      return record ? Object.assign({}, record) : null;
    },
    updateOne: async function(query, update) {
      var record = records.get(query._id);
      if (!record || !matches(record, query)) return { result: { n: 0 } };
      apply(record, update);
      return { result: { n: 1 } };
    }
  };
}

describe('durable translation job state', function() {
  it('atomically excludes other workers and persists progress and completion', async function() {
    var db = collection(), now = new Date('2026-01-01T00:00:00Z');
    var clock = function() { return new Date(now); };
    var first = jobsModule.createStore(db, clock), second = jobsModule.createStore(db, clock);
    var results = await Promise.allSettled([first.start('course', 'author', 'fr'), second.start('course', 'other', 'es')]);
    assert.strictEqual(results.filter(function(result) { return result.status === 'fulfilled'; }).length, 1);
    assert.strictEqual(results.filter(function(result) { return result.status === 'rejected'; })[0].reason.statusCode, 409);
    var job = results.find(function(result) { return result.status === 'fulfilled'; }).value;
    await first.progress('course', job.jobId, 'translating', 1, 3);
    await first.created('course', job.jobId, 'private-copy');
    var state = await second.get('course');
    assert.strictEqual(state.completedBatches, 1);
    assert.strictEqual(state.totalBatches, 3);
    assert.strictEqual(state.copyId, 'private-copy');
    await first.complete('course', job.jobId, 'private-copy');
    assert.strictEqual((await second.get('course')).status, 'completed');
    var next = await second.start('course', 'other', 'es');
    assert.notStrictEqual(next.jobId, job.jobId);
    assert.strictEqual((await first.get('course')).copyId, undefined);
    await assert.rejects(first.progress('course', job.jobId, 'copying', 0, 0), /no longer active/);
  });

  it('never automatically unlocks a stale job and requires an unchanged stale job to recover', async function() {
    var db = collection(), now = new Date('2026-01-01T00:00:00Z');
    var store = jobsModule.createStore(db, function() { return new Date(now); });
    var job = await store.start('course', 'author', 'fr');
    await assert.rejects(store.recover('course', job.jobId), /not stale/);
    now = new Date(now.getTime() + jobsModule.STALE_MS + 1);
    assert.strictEqual((await store.get('course')).stale, true);
    await assert.rejects(store.start('course', 'author', 'fr'), /already running/);
    await store.heartbeat('course', job.jobId);
    await assert.rejects(store.recover('course', job.jobId), /not stale/);
    now = new Date(now.getTime() + jobsModule.STALE_MS + 1);
    await store.recover('course', job.jobId);
    assert.strictEqual((await store.get('course')).status, 'interrupted');
    await assert.rejects(store.complete('course', job.jobId, 'copy'), /no longer active/);
    await store.start('course', 'author', 'fr');
  });
});
