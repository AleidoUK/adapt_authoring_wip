// LICENCE https://github.com/adaptlearning/adapt_authoring/blob/master/LICENSE
var worker = require('worker_threads');
var checker = require('./courseCheck');

worker.parentPort.postMessage(checker.check(worker.workerData.fields, worker.workerData.settings));
