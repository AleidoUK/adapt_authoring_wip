// LICENCE https://github.com/adaptlearning/adapt_authoring/blob/master/LICENSE
var crypto = require('crypto');

var STALE_MS = 2 * 60 * 1000;

function failure(message, status) {
  var error = new Error(message);
  error.statusCode = status;
  return error;
}

function createStore(collection, clock) {
  clock = clock || function() { return new Date(); };

  function matched(result) {
    return result.matchedCount !== undefined ? result.matchedCount : result.result.n;
  }

  async function update(courseId, jobId, values) {
    var result = await collection.updateOne({ _id: courseId, jobId: jobId, status: 'running' },
      { $set: values });
    if (matched(result) !== 1) throw failure('The translation job is no longer active.', 409);
  }

  return {
    start: async function(courseId, userId, targetLanguage) {
      var job = { jobId: crypto.randomBytes(16).toString('hex'), ownerId: userId,
        targetLanguage: targetLanguage, status: 'running', phase: 'preparing', startedAt: clock(),
        heartbeatAt: clock(), completedBatches: 0, totalBatches: 0 };
      try {
        await collection.findOneAndUpdate({ _id: courseId, status: { $ne: 'running' } },
          { $set: job, $unset: { copyId: '', message: '', completedAt: '' } },
          { upsert: true, returnOriginal: false });
      } catch (error) {
        if (error.code === 11000) throw failure('A translation for this course is already running or requires administrator recovery.', 409);
        throw error;
      }
      return job;
    },

    get: async function(courseId) {
      var job = await collection.findOne({ _id: courseId });
      if (!job) return null;
      job.stale = job.status === 'running' && clock().getTime() - new Date(job.heartbeatAt).getTime() > STALE_MS;
      return job;
    },

    heartbeat: function(courseId, jobId) {
      return update(courseId, jobId, { heartbeatAt: clock() });
    },

    progress: function(courseId, jobId, phase, completed, total) {
      if (!['preparing', 'glossary', 'translating', 'copying'].includes(phase) ||
          !Number.isInteger(completed) || !Number.isInteger(total) || completed < 0 || total < completed) {
        throw new Error('Invalid translation job progress.');
      }
      return update(courseId, jobId, { heartbeatAt: clock(), phase: phase,
        completedBatches: completed, totalBatches: total });
    },

    created: function(courseId, jobId, copyId) {
      return update(courseId, jobId, { heartbeatAt: clock(), copyId: String(copyId) });
    },

    complete: function(courseId, jobId, copyId) {
      return update(courseId, jobId, { status: 'completed', phase: 'completed',
        copyId: String(copyId), completedAt: clock(), heartbeatAt: clock() });
    },

    fail: function(courseId, jobId, message, copyId) {
      var values = { status: 'failed', phase: 'failed', message: message,
        completedAt: clock(), heartbeatAt: clock() };
      if (copyId) values.copyId = String(copyId);
      return update(courseId, jobId, values);
    },

    recover: async function(courseId, jobId) {
      var result = await collection.updateOne({ _id: courseId, jobId: jobId, status: 'running',
        heartbeatAt: { $lt: new Date(clock().getTime() - STALE_MS) } },
      { $set: { status: 'interrupted', phase: 'interrupted', completedAt: clock() } });
      if (matched(result) !== 1) throw failure('The job is not stale or has already changed.', 409);
    }
  };
}

module.exports = { createStore: createStore, STALE_MS: STALE_MS };
