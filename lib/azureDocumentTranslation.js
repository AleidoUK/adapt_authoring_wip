// LICENCE https://github.com/adaptlearning/adapt_authoring/blob/master/LICENSE
var crypto = require('crypto');
var https = require('https');

var API_VERSION = '2024-05-01';
var MAX_RESPONSE_BYTES = 50 * 1024 * 1024;
var MAX_POLL_ATTEMPTS = 120;
var POLL_INTERVAL_MS = 3000;
var REQUEST_TIMEOUT_MS = 30000;

function failure(message, statusCode) {
  var error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

function language(value) {
  if (typeof value !== 'string') throw failure('Valid source and target languages are required.', 422);
  try {
    var code = Intl.getCanonicalLocales(value)[0];
    if (code) return code;
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
  }
  throw failure('Valid source and target languages are required.', 422);
}

function request(url, options, body, acceptedStatuses, maxBytes) {
  return new Promise(function(resolve, reject) {
    var timedOut = false;
    var req = https.request(url, options, function(res) {
      var chunks = [], size = 0;
      res.on('data', function(chunk) {
        size += chunk.length;
        if (size > maxBytes) {
          res.destroy();
          reject(failure('The Azure document translation response exceeded the size limit.', 502));
          return;
        }
        chunks.push(chunk);
      });
      res.on('end', function() {
        var buffer = Buffer.concat(chunks);
        if (!acceptedStatuses.includes(res.statusCode)) {
          return reject(failure('Azure document translation returned an error (' +
            (Number.isInteger(res.statusCode) ? res.statusCode : 'unknown') + ').', 502));
        }
        resolve({ statusCode: res.statusCode, headers: res.headers, body: buffer });
      });
      res.on('error', function() { reject(failure('The Azure document translation response was interrupted.', 502)); });
    });
    req.setTimeout(REQUEST_TIMEOUT_MS, function() {
      timedOut = true;
      req.destroy();
    });
    req.on('error', function() {
      reject(failure(timedOut ? 'The Azure document translation request timed out.' :
        'The Azure document translation request failed.', timedOut ? 504 : 502));
    });
    req.end(body);
  });
}

function sasUrl(containerSas, blobName) {
  var url = new URL(containerSas);
  var path = url.pathname.replace(/\/$/, '');
  url.pathname = path + '/' + blobName.split('/').map(encodeURIComponent).join('/');
  return url;
}

function containerPath(containerSas, prefix) {
  var url = new URL(containerSas);
  url.searchParams.set('restype', 'container');
  url.searchParams.set('comp', 'list');
  url.searchParams.set('prefix', prefix);
  return url;
}

function upload(url, buffer, contentType) {
  return request(url, {
    method: 'PUT',
    headers: {
      'Content-Length': buffer.length,
      'Content-Type': contentType,
      'x-ms-blob-type': 'BlockBlob',
      'x-ms-version': '2023-11-03'
    }
  }, buffer, [201], 1024 * 1024);
}

function remove(url) {
  return request(url, {
    method: 'DELETE',
    headers: { 'x-ms-version': '2023-11-03' }
  }, null, [202, 404], 1024 * 1024);
}

function requestAzure(credentials, url, method, body, acceptedStatuses) {
  var payload = body ? Buffer.from(JSON.stringify(body), 'utf8') : null;
  var headers = {
    'Ocp-Apim-Subscription-Key': credentials.key,
    'Ocp-Apim-Subscription-Region': credentials.region
  };
  if (payload) {
    headers['Content-Type'] = 'application/json';
    headers['Content-Length'] = payload.length;
  }
  return request(url, { method: method, headers: headers }, payload, acceptedStatuses, 1024 * 1024);
}

function csvEscape(value) {
  return '"' + value.replace(/"/g, '""') + '"';
}

function glossaryCsv(terms) {
  return Buffer.from(['source,target'].concat(terms.map(function(term) {
    return csvEscape(term.source) + ',' + csvEscape(term.target);
  })).join('\r\n') + '\r\n', 'utf8');
}

function outputBlobs(xml) {
  var names = [], match, expression = /<Name>([^<]+)<\/Name>/g;
  while ((match = expression.exec(xml))) names.push(match[1]);
  return names;
}

function wait(milliseconds) {
  return new Promise(function(resolve) { setTimeout(resolve, milliseconds); });
}

async function poll(credentials, batchId) {
  var statusUrl = new URL('/translator/document/batches/' + encodeURIComponent(batchId), credentials.endpoint);
  statusUrl.searchParams.set('api-version', API_VERSION);
  for (var attempt = 0; attempt < MAX_POLL_ATTEMPTS; attempt++) {
    var response = await requestAzure(credentials, statusUrl, 'GET', null, [200]);
    var result;
    try { result = JSON.parse(response.body.toString('utf8')); }
    catch (error) { throw failure('Azure returned an invalid document translation status.', 502); }
    if (!result || typeof result.status !== 'string') {
      throw failure('Azure returned an incomplete document translation status.', 502);
    }
    if (result.status === 'Succeeded') return;
    if (['Failed', 'Cancelled', 'ValidationFailed'].includes(result.status)) {
      throw failure('Azure document translation failed (' + result.status.toLowerCase() + ').', 502);
    }
    await wait(POLL_INTERVAL_MS);
  }
  throw failure('Azure document translation timed out. Check the Azure job before retrying.', 504);
}

async function translate(options) {
  if (!options || !options.credentials || !options.credentials.documentStorage ||
      !Buffer.isBuffer(options.file) || !options.file.length ||
      typeof options.extension !== 'string' || !/^\.(docx|pptx|xlsx|pdf|txt|html)$/i.test(options.extension) ||
      options.file.length > 20 * 1024 * 1024) {
    throw failure('Select a supported document no larger than 20 MB.', 422);
  }
  var sourceLanguage = language(options.sourceLanguage), targetLanguage = language(options.targetLanguage);
  var storage = options.credentials.documentStorage;
  var jobId = crypto.randomBytes(16).toString('hex');
  var extension = options.extension.toLowerCase();
  var fileName = jobId + extension;
  var inputBlob = jobId + '/' + fileName;
  var glossaryBlob = jobId + '/glossary.csv';
  var outputPrefix = jobId + '/';
  var outputBlobNames = [];
  var translatedFile = null;
  var operationError = null;
  var result;

  try {
    await upload(sasUrl(storage.sourceContainerSas, inputBlob), options.file, options.contentType || 'application/octet-stream');
    var source = new URL(storage.sourceContainerSas);
    var target = new URL(storage.targetContainerSas);
    target.pathname = target.pathname.replace(/\/$/, '') + '/' + jobId;
    var targetConfig = { language: targetLanguage, targetUrl: target.toString(), storageSource: 'AzureBlob' };
    if (options.glossary) {
      var csv = glossaryCsv(options.glossary.terms);
      await upload(sasUrl(storage.sourceContainerSas, glossaryBlob), csv, 'text/csv; charset=utf-8');
      targetConfig.glossaries = [{
        glossaryUrl: sasUrl(storage.sourceContainerSas, glossaryBlob).toString(),
        storageSource: 'AzureBlob',
        format: 'CSV'
      }];
    }
    var batchUrl = new URL('/translator/document/batches', options.credentials.endpoint);
    batchUrl.searchParams.set('api-version', API_VERSION);
    var batch = await requestAzure(options.credentials, batchUrl, 'POST', {
      inputs: [{
        source: {
          language: sourceLanguage,
          sourceUrl: source.toString(),
          filter: { prefix: outputPrefix, suffix: extension },
          storageSource: 'AzureBlob'
        },
        targets: [targetConfig]
      }]
    }, [202]);
    var batchResult;
    try { batchResult = JSON.parse(batch.body.toString('utf8')); }
    catch (error) { throw failure('Azure returned an invalid document translation job.', 502); }
    if (!batchResult || typeof batchResult.id !== 'string' || !batchResult.id) {
      throw failure('Azure returned an incomplete document translation job.', 502);
    }
    await poll(options.credentials, batchResult.id);
    var listing = await request(containerPath(storage.targetContainerSas, outputPrefix), {
      method: 'GET',
      headers: { 'x-ms-version': '2023-11-03' }
    }, null, [200], 2 * 1024 * 1024);
    outputBlobNames = outputBlobs(listing.body.toString('utf8')).filter(function(name) {
      return name.indexOf(outputPrefix) === 0;
    });
    if (!outputBlobNames.length) throw failure('Azure completed translation but no output document was found.', 502);
    translatedFile = await request(sasUrl(storage.targetContainerSas, outputBlobNames[0]), {
      method: 'GET',
      headers: { 'x-ms-version': '2023-11-03' }
    }, null, [200], MAX_RESPONSE_BYTES);
    result = { file: translatedFile.body, contentType: options.contentType || 'application/octet-stream' };
  } catch (error) {
    operationError = error;
  }

  var cleanupErrors = [];
  for (var sourceBlob of [inputBlob, options.glossary ? glossaryBlob : null].filter(Boolean)) {
    try { await remove(sasUrl(storage.sourceContainerSas, sourceBlob)); }
    catch (error) { cleanupErrors.push(error); }
  }
  for (var outputBlob of outputBlobNames) {
    try { await remove(sasUrl(storage.targetContainerSas, outputBlob)); }
    catch (error) { cleanupErrors.push(error); }
  }
  if (operationError) {
    if (cleanupErrors.length) operationError.message += ' Temporary Azure documents may remain in storage.';
    throw operationError;
  }
  if (cleanupErrors.length) result.cleanupWarning = true;
  return result;
}

module.exports = { translate: translate };
