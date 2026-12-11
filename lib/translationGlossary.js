// LICENCE https://github.com/adaptlearning/adapt_authoring/blob/master/LICENSE
var dns = require('dns');
var https = require('https');
var net = require('net');
var TextDecoder = require('util').TextDecoder;
var importer = require('./fullCourseTranslationImport');

var MAX_BYTES = 2 * 1024 * 1024;
var blocked = new net.BlockList();
[
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24],
  ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24],
  ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4]
].forEach(function(range) { blocked.addSubnet(range[0], range[1], 'ipv4'); });

function failure(message, status) {
  var error = new Error(message);
  error.statusCode = status || 422;
  return error;
}

function language(value) {
  try {
    if (typeof value === 'string') {
      var codes = Intl.getCanonicalLocales(value);
      if (codes.length === 1) return codes[0];
    }
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
  }
  throw failure('A valid glossary source and target language are required.');
}

function validateConfig(config) {
  if (!config || typeof config !== 'object' || Array.isArray(config) ||
      Object.keys(config).some(function(key) { return !['url', 'sourceLanguage', 'targetLanguage'].includes(key); }) ||
      typeof config.url !== 'string' || config.url.length > 8192 || /[\r\n]/.test(config.url)) {
    throw failure('A valid Azure Blob glossary URL and language pair are required.');
  }
  var url;
  try { url = new URL(config.url); }
  catch (error) {
    if (!(error instanceof TypeError)) throw error;
    throw failure('The glossary URL is invalid.');
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.port || url.hash || url.href.length > 8192 ||
      !/^[a-z0-9]{3,24}\.blob\.core\.windows\.net$/.test(url.hostname) ||
      !/^\/[^/]+\/.+/.test(url.pathname)) {
    throw failure('The glossary URL must point to a CSV blob on an approved Azure Blob HTTPS host.');
  }
  return { url: url.href, sourceLanguage: language(config.sourceLanguage), targetLanguage: language(config.targetLanguage) };
}

function parse(text) {
  var rows;
  try { rows = importer.csvRows(text); }
  catch (error) {
    if (error.statusCode !== 422) throw error;
    throw failure('The glossary CSV contains malformed quoted fields.');
  }
  var headers = rows.shift();
  if (!headers || headers.length !== 2 ||
      headers[0].trim().toLowerCase() !== 'source' || headers[1].trim().toLowerCase() !== 'target' ||
      !rows.length || rows.length > 1000) {
    throw failure('The glossary CSV must have source,target columns and 1 to 1,000 terms.');
  }
  var seen = new Set();
  var terms = rows.map(function(row) {
    if (row.length !== 2) throw failure('The glossary CSV contains a row with an invalid number of columns.');
    var source = row[0].trim(), target = row[1].trim();
    if (!source || !target || source.length > 256 || target.length > 256 ||
        /[\x00-\x1f\x7f]/.test(source + target) ||
        importer.protectedTokenPattern().test(source) || importer.protectedTokenPattern().test(target) ||
        /<|&(?:#[0-9]+|#x[0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]+);/.test(source + target)) {
      throw failure('The glossary contains an invalid term; terms must be plain text without placeholders or markup.');
    }
    var key = source.toUpperCase().toLowerCase();
    if (seen.has(key)) throw failure('The glossary contains duplicate source terms.');
    seen.add(key);
    return { source: source, target: target };
  });
  return terms;
}

function lookup(hostname, options, callback) {
  dns.lookup(hostname, { family: 4, all: true }, function(error, addresses) {
    if (error || !addresses.length || addresses.some(function(address) {
      return net.isIP(address.address) !== 4 || blocked.check(address.address, 'ipv4');
    })) return callback(new Error('Glossary host resolution failed.'));
    callback(null, addresses[0].address, 4);
  });
}

function download(config) {
  config = validateConfig(config);
  return new Promise(function(resolve, reject) {
    var finished = false, request, timer;
    function done(error, result) {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      if (error) reject(error); else resolve(result);
    }
    timer = setTimeout(function() {
      done(failure('The glossary download timed out.', 504));
      request.destroy();
    }, 30000);
    try {
      request = https.get(config.url, { lookup: lookup, family: 4 }, function(response) {
        if (response.statusCode !== 200) {
          response.resume();
          return done(failure('The selected glossary could not be downloaded; check its access and URL.', 502));
        }
        var chunks = [], size = 0;
        response.on('error', function() { done(failure('The glossary download was interrupted.', 502)); });
        response.on('aborted', function() { done(failure('The glossary download was interrupted.', 502)); });
        response.on('data', function(chunk) {
          size += chunk.length;
          if (size > MAX_BYTES) {
            done(failure('The glossary exceeds the 2 MB size limit.'));
            response.destroy();
            return;
          }
          chunks.push(chunk);
        });
        response.on('end', function() {
          if (finished) return;
          var text;
          try { text = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)); }
          catch (error) { return done(failure('The glossary must be valid UTF-8.')); }
          try { done(null, parse(text)); }
          catch (error) { done(error); }
        });
      });
    } catch (error) {
      return done(failure('The glossary download failed.', 502));
    }
    request.on('error', function() { done(failure('The glossary download failed.', 502)); });
  });
}

function matcher(terms) {
  if (!terms || !terms.length) return null;
  var targets = new Map(), word = /[\p{L}\p{N}\p{M}_]/u;
  var patterns = terms.slice().sort(function(a, b) { return b.source.length - a.source.length; }).map(function(term) {
    targets.set(term.source.toUpperCase().toLowerCase(), term.target);
    var escaped = term.source.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return (word.test(Array.from(term.source)[0]) ? '(?<![\\p{L}\\p{N}\\p{M}_])' : '') + escaped +
      (word.test(Array.from(term.source).pop()) ? '(?![\\p{L}\\p{N}\\p{M}_])' : '');
  });
  return { pattern: new RegExp(patterns.join('|'), 'giu'), targets: targets };
}

module.exports = { validateConfig: validateConfig, parse: parse, download: download, matcher: matcher };
