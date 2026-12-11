var assert = require('assert');
var dns = require('dns');
var https = require('https');
var EventEmitter = require('events');
var glossary = require('../lib/translationGlossary');

describe('Azure translation glossaries', function() {
  var config = { url: 'https://storage123.blob.core.windows.net/container/fr.csv?sig=synthetic-secret',
    sourceLanguage: 'en', targetLanguage: 'fr' };

  it('only accepts direct Azure Blob HTTPS links and valid language pairs', function() {
    assert.strictEqual(glossary.validateConfig(config).targetLanguage, 'fr');
    ['http://storage123.blob.core.windows.net/c/file.csv', 'https://evil.example/c/file.csv',
      'https://storage123.blob.core.windows.net.evil.example/c/file.csv',
      'https://user@storage123.blob.core.windows.net/c/file.csv',
      'https://storage123.blob.core.windows.net:444/c/file.csv',
      'https://storage123.blob.core.windows.net/container'].forEach(function(url) {
      assert.throws(function() { glossary.validateConfig(Object.assign({}, config, { url: url })); }, /glossary URL/);
    });
    assert.throws(function() { glossary.validateConfig(Object.assign({}, config, { targetLanguage: 'invalid language' })); }, /language/);
  });

  it('parses quoted CSV and rejects malformed, unsafe and duplicate terms', function() {
    assert.deepStrictEqual(glossary.parse('\ufeffsource,target\r\n"hello, friend","bonjour, ami"\r\n'), [
      { source: 'hello, friend', target: 'bonjour, ami' }
    ]);
    ['source,target\nfoo,', 'source,target\nfoo,"broken', 'source,target\nfoo,bar,extra',
      'source,target\ncat,chat\nCAT,autre', 'source,target\nfoo,{{name}}',
      'source,target\nfoo,<script>', 'source,target\nfoo,&amp;', 'wrong,target\nfoo,bar']
      .forEach(function(text) { assert.throws(function() { glossary.parse(text); }); });
  });

  it('rejects redirects, private addresses and oversized downloads without exposing the URL', async function() {
    var originalGet = https.get, originalLookup = dns.lookup, status = 200, address = '8.8.8.8', body = 'source,target\ncat,chat';
    dns.lookup = function(host, options, callback) { callback(null, [{ address: address, family: 4 }]); };
    https.get = function(url, options, callback) {
      var request = new EventEmitter();
      request.destroy = function() {};
      process.nextTick(function() {
        options.lookup('storage123.blob.core.windows.net', {}, function(error) {
          if (error) return request.emit('error', error);
          var response = new EventEmitter();
          response.statusCode = status;
          response.resume = function() {};
          response.destroy = function() {};
          callback(response);
          if (status === 200) { response.emit('data', Buffer.from(body)); response.emit('end'); }
        });
      });
      return request;
    };
    try {
      assert.deepStrictEqual(await glossary.download(config), [{ source: 'cat', target: 'chat' }]);
      status = 302;
      await assert.rejects(glossary.download(config), function(error) {
        return /could not be downloaded/.test(error.message) && !error.message.includes('synthetic-secret');
      });
      status = 200; address = '127.0.0.1';
      await assert.rejects(glossary.download(config), /download failed/);
      address = '8.8.8.8'; body = 'x'.repeat(2 * 1024 * 1024 + 1);
      await assert.rejects(glossary.download(config), /size limit/);
      https.get = function() { throw new Error('synthetic-secret'); };
      await assert.rejects(glossary.download(config), function(error) {
        return /download failed/.test(error.message) && !error.message.includes('synthetic-secret');
      });
    } finally { https.get = originalGet; dns.lookup = originalLookup; }
  });
});
