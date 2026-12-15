// LICENCE https://github.com/adaptlearning/adapt_authoring/blob/master/LICENSE
var Worker = require('worker_threads').Worker;
var path = require('path');
var active = 0;
var maximum = 2;

function run(fields, settings) {
  if (active >= maximum) {
    var error = new Error('Course check is busy. Please try again shortly.');
    error.statusCode = 503;
    return Promise.reject(error);
  }
  active++;
  return new Promise(function(resolve, reject) {
    var worker;
    try {
      worker = new Worker(path.join(__dirname, 'courseCheckWorker.js'), {
        workerData: { fields: fields, settings: settings }
      });
    } catch (error) {
      active--;
      return reject(error);
    }
    var result, failure;
    worker.on('message', function(message) { result = message; });
    worker.on('error', function(error) { failure = error; });
    worker.on('exit', function(code) {
      active--;
      if (failure) return reject(failure);
      if (code !== 0 || !Array.isArray(result)) return reject(new Error('Course check could not be completed.'));
      resolve(result);
    });
  });
}

module.exports = { run: run };
