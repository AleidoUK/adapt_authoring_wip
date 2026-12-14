var assert = require('assert');
var EventEmitter = require('events');
var https = require('https');
var translator = require('../lib/azureTranslator');

describe('Azure Translator request client', function() {
  var original, requests, responseFactory;
  var config = { key: 'synthetic-key', endpoint: 'https://test.cognitiveservices.azure.com', region: 'westus' };
  beforeEach(function() {
    original = https.request;
    requests = [];
    responseFactory = function(texts, url) {
      return { status: 200, body: JSON.stringify(texts.map(function(item) {
        return { translations: [{ text: 'FR ' + item.Text, to: url.searchParams.get('to') }] };
      })) };
    };
    https.request = function(url, options, callback) {
      var req = new EventEmitter(), onTimeout;
      req.setTimeout = function(ms, fn) { onTimeout = fn; };
      req.destroy = function() { req.emit('error', new Error('test network error')); };
      req.end = function(body) {
        var texts = JSON.parse(body.toString('utf8'));
        requests.push({ url: url, options: options, texts: texts });
        process.nextTick(function() {
          var result = responseFactory(texts, url), res = new EventEmitter();
          if (result.timeout) return onTimeout();
          res.statusCode = result.status;
          res.resume = function() {};
          res.destroy = function() {};
          callback(res);
          if (result.body !== undefined) {
            res.emit('data', Buffer.from(result.body));
          }
          res.emit('end');
        });
      };
      return req;
    };
  });
  afterEach(function() { https.request = original; });

  function run(texts) {
    return translator.translate({ credentials: config, sourceLanguage: 'en', targetLanguage: 'fr',
      textType: 'plain', texts: texts });
  }

  it('batches at the Azure element and character limits, preserving input order', async function() {
    var texts = Array.from({ length: 1001 }, function(value, index) { return 'item ' + index; });
    var translated = await run(texts);
    assert.strictEqual(requests.length, 2);
    assert.strictEqual(requests[0].texts.length, 1000);
    assert.strictEqual(requests[1].texts.length, 1);
    assert.strictEqual(translated[1000], 'FR item 1000');
    assert.strictEqual(requests[0].url.searchParams.get('api-version'), '3.0');
    assert.strictEqual(requests[0].url.searchParams.get('from'), 'en');
    assert.strictEqual(requests[0].url.pathname, '/translator/text/v3.0/translate');
    assert.strictEqual(requests[0].options.headers['Ocp-Apim-Subscription-Key'], 'synthetic-key');
    requests = [];
    await run(['x'.repeat(50000), 'y']);
    assert.strictEqual(requests.length, 2);
    assert.strictEqual(requests[0].texts[0].Text.length, 50000);
    requests = [];
    await translator.translate({ credentials: Object.assign({}, config, { endpoint: 'https://api.cognitive.microsofttranslator.com' }),
      sourceLanguage: 'en', targetLanguage: 'fr', textType: 'plain', texts: ['hello'] });
    assert.strictEqual(requests[0].url.pathname, '/translate');
  });

  it('validates input and endpoint before making any request', async function() {
    await assert.rejects(run(['x'.repeat(50001)]), /exceeds/);
    await assert.rejects(run(['']), /Non-blank/);
    await assert.rejects(translator.translate({ credentials: Object.assign({}, config, { endpoint: 'https://evil.example' }),
      sourceLanguage: 'en', targetLanguage: 'fr', textType: 'plain', texts: ['hello'] }), /approved/);
    assert.strictEqual(requests.length, 0);
  });

  it('records batch progress and stops before another request if job state cannot be saved', async function() {
    var steps = [];
    var options = { credentials: config, sourceLanguage: 'en', targetLanguage: 'fr', textType: 'plain',
      texts: Array.from({ length: 1001 }, function() { return 'hello'; }),
      onProgress: async function(phase, completed, total) {
        steps.push([phase, completed, total]);
        if (completed === 1) throw new Error('Job state unavailable');
      } };
    await assert.rejects(translator.translate(options), /Job state unavailable/);
    assert.strictEqual(requests.length, 1);
    assert.deepStrictEqual(steps, [['translating', 0, 2], ['translating', 1, 2]]);
  });

  it('reports Azure errors without exposing response text or credentials', async function() {
    responseFactory = function() { return { status: 429, body: 'synthetic-key private course text' }; };
    await assert.rejects(run(['private course text']), function(error) {
      return error.statusCode === 429 && !/synthetic-key|private course text/.test(error.message);
    });
    responseFactory = function() { return { status: 401 }; };
    await assert.rejects(run(['hello']), /HTTP 401, Azure error code unavailable.*Azure response: empty/);
    responseFactory = function() { return { status: 403, body: JSON.stringify({
      error: { code: 403001, message: 'synthetic-key private course text' }
    }) }; };
    await assert.rejects(run(['hello']), function(error) {
      return error.statusCode === 502 && /HTTP 403, Azure error code 403001/.test(error.message) &&
        !/synthetic-key|private course text/.test(error.message);
    });
    responseFactory = function() { return { status: 401, body: '{"error":{"code":"401000"}}' }; };
    await assert.rejects(run(['hello']), /HTTP 401, Azure error code 401000/);
    responseFactory = function() { return { status: 403, body: '{"error":{"code":"403001 private course text"}}' }; };
    await assert.rejects(run(['hello']), /HTTP 403, Azure error code unavailable.*JSON error code without message/);
    responseFactory = function() { return { status: 403, body: '{"error":{"code":"403","message":"private course text"}}' }; };
    await assert.rejects(run(['hello']), function(error) {
      return /Azure response: JSON error message/.test(error.message) && !/private course text/.test(error.message);
    });
    responseFactory = function() { return { status: 403, body: JSON.stringify({
      error: { code: '403', message: 'Access denied due to Virtual Network/Firewall rules.' }
    }) }; };
    await assert.rejects(run(['hello']), /virtual network or firewall rules blocked the request/);
    responseFactory = function() { return { status: 403, body: JSON.stringify({
      error: { code: '403', message: 'Public access is disabled. Please configure private endpoint.' }
    }) }; };
    await assert.rejects(run(['hello']), /public access is disabled and a private endpoint is required/);
    responseFactory = function() { return { status: 403, body: JSON.stringify({
      error: { code: 'AuthenticationTypeDisabled', message: 'synthetic-key private course text' }
    }) }; };
    await assert.rejects(run(['hello']), function(error) {
      return /authentication type is disabled/.test(error.message) && !/synthetic-key|private course text/.test(error.message);
    });
    responseFactory = function() { return { status: 403, body: 'x'.repeat(16 * 1024 + 1) }; };
    await assert.rejects(run(['hello']), /Azure response: too large to inspect/);
    responseFactory = function() { return { status: 200, body: '{"invalid":true}' }; };
    await assert.rejects(run(['hello']), /incomplete or mismatched/);
    responseFactory = function() { return { status: 200, body: 'not JSON' }; };
    await assert.rejects(run(['hello']), /invalid JSON/);
    responseFactory = function() { return { status: 200, body: '[{"translations":[{"text":"x","to":"de"}]}]' }; };
    await assert.rejects(run(['hello']), /mismatched/);
    responseFactory = function() { return { timeout: true }; };
    await assert.rejects(run(['hello']), function(error) { return error.statusCode === 504; });
    responseFactory = function() { return { status: 200, body: 'x'.repeat(10 * 1024 * 1024 + 1) }; };
    await assert.rejects(run(['hello']), /size limit/);
  });
});
