var assert = require('assert');
var EventEmitter = require('events');
var https = require('https');
var translation = require('../lib/azureDocumentTranslation');

describe('Azure document translation', function() {
  var original, requests, sourceSas, targetSas;

  beforeEach(function() {
    original = https.request;
    requests = [];
    sourceSas = 'https://storage.blob.core.windows.net/translator-input?sv=2024-01-01&se=2035-01-01T00%3A00%3A00Z&sp=rcwdl&sig=source-secret';
    targetSas = 'https://storage.blob.core.windows.net/translator-output?sv=2024-01-01&se=2035-01-01T00%3A00%3A00Z&sp=rcwdl&sig=target-secret';
    https.request = function(url, options, callback) {
      var req = new EventEmitter();
      req.setTimeout = function() {};
      req.destroy = function() { req.emit('error', new Error('test network error')); };
      req.end = function(body) {
        requests.push({ url: new URL(url.toString()), options: options, body: body && Buffer.from(body) });
        process.nextTick(function() {
          var result;
          if (options.method === 'PUT') result = { status: 201, body: '' };
          else if (options.method === 'DELETE') result = { status: 202, body: '' };
          else if (url.pathname === '/translator/document/batches') {
            result = { status: 202, body: JSON.stringify({ id: 'job-1' }) };
          } else if (url.pathname === '/translator/document/batches/job-1') {
            result = { status: 200, body: JSON.stringify({ status: 'Succeeded' }) };
          } else if (url.searchParams.get('comp') === 'list') {
            result = { status: 200, body: '<EnumerationResults><Blobs><Blob><Name>' +
              url.searchParams.get('prefix') + 'translated.docx</Name></Blob></Blobs></EnumerationResults>' };
          } else if (options.method === 'GET') {
            result = { status: 200, body: 'translated document' };
          }
          var response = new EventEmitter();
          response.statusCode = result.status;
          response.headers = {};
          response.destroy = function() {};
          callback(response);
          if (result.body) response.emit('data', Buffer.from(result.body));
          response.emit('end');
        });
      };
      return req;
    };
  });

  afterEach(function() { https.request = original; });

  it('uploads, translates, downloads and removes temporary document blobs without exposing SAS URLs', async function() {
    var result = await translation.translate({
      credentials: {
        key: 'translator-secret',
        endpoint: 'https://test.cognitiveservices.azure.com',
        region: 'westus',
        documentStorage: { sourceContainerSas: sourceSas, targetContainerSas: targetSas }
      },
      sourceLanguage: 'en',
      targetLanguage: 'fr',
      extension: '.docx',
      contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      file: Buffer.from('source document'),
      glossary: { terms: [{ source: 'hello', target: 'bonjour' }] }
    });
    assert.strictEqual(result.file.toString('utf8'), 'translated document');
    assert.strictEqual(requests.filter(function(item) { return item.options.method === 'PUT'; }).length, 2);
    assert.strictEqual(requests.filter(function(item) { return item.options.method === 'DELETE'; }).length, 3);
    var batch = requests.find(function(item) {
      return item.options.method === 'POST' && item.url.pathname === '/translator/document/batches';
    });
    var body = JSON.parse(batch.body.toString('utf8'));
    assert.strictEqual(body.inputs[0].source.language, 'en');
    assert.strictEqual(body.inputs[0].source.storageSource, 'AzureBlob');
    assert.strictEqual(body.inputs[0].source.filter.suffix, '.docx');
    assert.strictEqual(body.inputs[0].targets[0].language, 'fr');
    assert.strictEqual(body.inputs[0].targets[0].glossaries[0].storageSource, 'AzureBlob');
    assert(requests.every(function(item) { return !item.url.toString().includes('translator-secret'); }));
    assert(!JSON.stringify(result).includes('source-secret'));
    assert(!JSON.stringify(result).includes('target-secret'));
  });

  it('rejects unsupported or oversized documents before making Azure requests', async function() {
    var options = {
      credentials: { documentStorage: { sourceContainerSas: sourceSas, targetContainerSas: targetSas } },
      sourceLanguage: 'en',
      targetLanguage: 'fr',
      extension: '.exe',
      file: Buffer.from('source')
    };
    await assert.rejects(translation.translate(options), /supported document/);
    options.extension = '.pdf';
    options.file = Buffer.alloc(20 * 1024 * 1024 + 1);
    await assert.rejects(translation.translate(options), /supported document/);
    assert.strictEqual(requests.length, 0);
  });
});
