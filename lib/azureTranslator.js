// LICENCE https://github.com/adaptlearning/adapt_authoring/blob/master/LICENSE
var https = require('https');
var credentialsStore = require('./translationCredentialStore');

var MAX_CHARACTERS = 50000;
var MAX_ELEMENTS = 1000;
var MAX_RESPONSE_BYTES = 10 * 1024 * 1024;
var TIMEOUT_MS = 30000;

function failure(message, statusCode) {
  var error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

function language(value) {
  if (typeof value !== 'string') throw failure('A valid source and target language are required.', 422);
  try {
    var code = Intl.getCanonicalLocales(value)[0];
    if (code) return code;
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
  }
  throw failure('A valid source and target language are required.', 422);
}

function post(credentials, source, target, type, texts) {
  var endpoint = new URL(credentials.endpoint);
  var path = endpoint.hostname.endsWith('.cognitiveservices.azure.com') ?
    '/translator/text/v3.0/translate' : '/translate';
  var url = new URL(path, endpoint);
  url.searchParams.set('api-version', '3.0');
  url.searchParams.set('from', source);
  url.searchParams.set('to', target);
  url.searchParams.set('textType', type);
  var body = Buffer.from(JSON.stringify(texts.map(function(text) { return { Text: text }; })), 'utf8');
  return new Promise(function(resolve, reject) {
    var timedOut = false;
    var request = https.request(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json; charset=UTF-8',
        'Content-Length': body.length,
        'Ocp-Apim-Subscription-Key': credentials.key,
        'Ocp-Apim-Subscription-Region': credentials.region
      }
    }, function(response) {
      response.on('error', function() { reject(failure('The Azure Translator response was interrupted.', 502)); });
      if (response.statusCode !== 200) {
        response.resume();
        var status = response.statusCode;
        var message = status === 401 || status === 403 ? 'Azure Translator rejected the credentials or access.' :
          status === 429 ? 'Azure Translator rate limit reached. Try again later.' :
          'Azure Translator returned an error' + (Number.isInteger(status) ? ' (' + status + ')' : '') + '.';
        return reject(failure(message, status === 429 ? 429 : 502));
      }
      var chunks = [], size = 0;
      response.on('data', function(chunk) {
        size += chunk.length;
        if (size > MAX_RESPONSE_BYTES) {
          response.destroy();
          reject(failure('The Azure Translator response exceeded the size limit.', 502));
          return;
        }
        chunks.push(chunk);
      });
      response.on('end', function() {
        var results;
        try { results = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
        catch (error) { return reject(failure('Azure Translator returned invalid JSON.', 502)); }
        if (!Array.isArray(results) || results.length !== texts.length ||
            results.some(function(result) {
              return !result || !Array.isArray(result.translations) || result.translations.length !== 1 ||
                !result.translations[0] || typeof result.translations[0].text !== 'string' ||
                !result.translations[0].text.trim() || typeof result.translations[0].to !== 'string' ||
                result.translations[0].to.toLowerCase() !== target.toLowerCase();
            })) return reject(failure('Azure Translator returned incomplete or mismatched translations.', 502));
        resolve(results.map(function(result) { return result.translations[0].text; }));
      });
    });
    request.setTimeout(TIMEOUT_MS, function() {
      timedOut = true;
      request.destroy();
    });
    request.on('error', function() {
      reject(failure(timedOut ? 'The Azure Translator request timed out.' : 'The Azure Translator request failed.',
        timedOut ? 504 : 502));
    });
    request.end(body);
  });
}

async function translate(options) {
  if (!options || !Array.isArray(options.texts) || !options.texts.length ||
      options.texts.some(function(text) { return typeof text !== 'string' || !text.trim(); }) ||
      !['plain', 'html'].includes(options.textType)) {
    throw failure('Non-blank translation texts and a valid text type are required.', 422);
  }
  var credentials = credentialsStore.validate(options.credentials);
  var source = language(options.sourceLanguage), target = language(options.targetLanguage);
  var batches = [], current = [], size = 0;
  options.texts.forEach(function(text) {
    if (text.length > MAX_CHARACTERS) throw failure('A translation field exceeds the Azure request limit.', 422);
    if (current.length === MAX_ELEMENTS || size + text.length > MAX_CHARACTERS) {
      batches.push(current); current = []; size = 0;
    }
    current.push(text);
    size += text.length;
  });
  if (current.length) batches.push(current);
  var translated = [], completed = 0;
  if (options.onProgress) await options.onProgress('translating', 0, batches.length);
  for (var batch of batches) {
    translated.push.apply(translated, await post(credentials, source, target, options.textType, batch));
    if (options.onProgress) await options.onProgress('translating', ++completed, batches.length);
  }
  return translated;
}

module.exports = { translate: translate };
