// LICENCE https://github.com/adaptlearning/adapt_authoring/blob/master/LICENSE
var crypto = require('crypto');
var importer = require('./fullCourseTranslationImport');
var TextDecoder = require('util').TextDecoder;

var MAX_BYTES = 2 * 1024 * 1024;
var MAX_TERMS = 1000;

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
      Object.keys(config).some(function(key) { return !['sourceLanguage', 'targetLanguage', 'terms'].includes(key); }) ||
      !Array.isArray(config.terms) || config.terms.length > MAX_TERMS ||
      Buffer.byteLength(JSON.stringify(config.terms), 'utf8') > MAX_BYTES) {
    throw failure('A glossary must contain no more than 1,000 terms and 2 MB of data.');
  }
  var seen = new Set();
  var terms = config.terms.map(function(term) {
    if (!term || typeof term !== 'object' || Array.isArray(term) ||
        Object.keys(term).some(function(key) { return !['source', 'target', 'keepCapitalization'].includes(key); }) ||
        typeof term.source !== 'string' || typeof term.target !== 'string' ||
        typeof term.keepCapitalization !== 'boolean') {
      throw failure('Each glossary term requires source, target and capitalization settings.');
    }
    var source = term.source.trim(), target = term.target.trim();
    if (!source || !target || source.length > 256 || target.length > 256 ||
        /[\x00-\x1f\x7f]/.test(source + target) ||
        importer.protectedTokenPattern().test(source) || importer.protectedTokenPattern().test(target) ||
        /<|&(?:#[0-9]+|#x[0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]+);/.test(source + target)) {
      throw failure('Glossary terms must be plain text without placeholders or markup.');
    }
    var key = source.toUpperCase().toLowerCase();
    if (seen.has(key)) throw failure('The glossary contains duplicate source terms.');
    seen.add(key);
    return { source: source, target: target, keepCapitalization: term.keepCapitalization };
  });
  return { sourceLanguage: language(config.sourceLanguage), targetLanguage: language(config.targetLanguage), terms: terms };
}

function parse(text) {
  if (typeof text !== 'string' || Buffer.byteLength(text, 'utf8') > MAX_BYTES) {
    throw failure('The glossary CSV must be no larger than 2 MB.');
  }
  var rows;
  try { rows = importer.csvRows(text); }
  catch (error) {
    if (error.statusCode !== 422) throw error;
    throw failure('The glossary CSV contains malformed quoted fields.');
  }
  var headers = rows.shift();
  if (!headers || ![2, 3].includes(headers.length) ||
      headers[0].trim().toLowerCase() !== 'source' || headers[1].trim().toLowerCase() !== 'target' ||
      headers.length === 3 && headers[2].trim().toLowerCase() !== 'keep_capitalization' ||
      !rows.length || rows.length > MAX_TERMS) {
    throw failure('The CSV needs source,target and an optional keep_capitalization column, with 1 to 1,000 terms.');
  }
  var terms = rows.map(function(row) {
    if (row.length !== headers.length) throw failure('The glossary CSV contains a row with an invalid number of columns.');
    var setting = headers.length === 3 ? row[2].trim().toLowerCase() : 'true';
    if (!['true', 'false'].includes(setting)) throw failure('keep_capitalization must be true or false.');
    return { source: row[0].trim(), target: row[1].trim(), keepCapitalization: setting === 'true' };
  });
  return validateConfig({ sourceLanguage: 'en', targetLanguage: 'en', terms: terms }).terms;
}

function parseUpload(base64) {
  if (typeof base64 !== 'string' || base64.length > 4 * Math.ceil(MAX_BYTES / 3) ||
      base64.length % 4 !== 0 || /[^A-Za-z0-9+/=]/.test(base64)) {
    throw failure('The glossary must be a valid UTF-8 CSV no larger than 2 MB.');
  }
  var bytes = Buffer.from(base64, 'base64'), text;
  if (bytes.length > MAX_BYTES || bytes.toString('base64') !== base64) {
    throw failure('The glossary must be a valid UTF-8 CSV no larger than 2 MB.');
  }
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch (error) { throw failure('The glossary CSV must be valid UTF-8.'); }
  return parse(text);
}

function identifier(value) {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(value)) {
    throw failure('A valid glossary client and name are required.', 400);
  }
  return value;
}

function createStore(collection, tenant) {
  identifier(tenant);
  function key(client, name) { return tenant + ':' + identifier(client) + ':' + identifier(name); }
  function result(doc) {
    if (!doc) return null;
    var config = validateConfig({ sourceLanguage: doc.sourceLanguage, targetLanguage: doc.targetLanguage, terms: doc.terms });
    return { name: doc.name, sourceLanguage: config.sourceLanguage, targetLanguage: config.targetLanguage,
      terms: config.terms, revision: doc.revision };
  }
  return {
    list: async function(client) {
      identifier(client);
      var docs = await collection.find({ tenant: tenant, client: client },
        { projection: { name: 1, sourceLanguage: 1, targetLanguage: 1 } }).toArray();
      return docs.map(function(doc) {
        return { name: identifier(doc.name), sourceLanguage: language(doc.sourceLanguage),
          targetLanguage: language(doc.targetLanguage) };
      }).sort(function(a, b) { return a.name.localeCompare(b.name); });
    },
    load: async function(client, name) {
      var doc = await collection.findOne({ _id: key(client, name), tenant: tenant, client: client });
      if (!doc) throw failure('The selected glossary is unavailable.', 404);
      return result(doc);
    },
    save: async function(client, name, config, revision) {
      var id = key(client, name), data = validateConfig(config);
      if (revision !== null && (typeof revision !== 'string' || !/^[a-f0-9]{32}$/.test(revision))) {
        throw failure('A valid glossary revision is required.', 400);
      }
      var next = crypto.randomBytes(16).toString('hex');
      var doc = { _id: id, tenant: tenant, client: client, name: name,
        sourceLanguage: data.sourceLanguage, targetLanguage: data.targetLanguage, terms: data.terms, revision: next };
      if (revision === null) {
        try { await collection.insertOne(doc); }
        catch (error) {
          if (error.code === 11000) throw failure('That glossary already exists; reload it before editing.', 409);
          throw error;
        }
      } else {
        var updated = await collection.replaceOne({ _id: id, tenant: tenant, client: client, revision: revision }, doc);
        if ((updated.matchedCount !== undefined ? updated.matchedCount : updated.result.n) !== 1) {
          throw failure('The glossary changed or was deleted. Reload it before saving.', 409);
        }
      }
      return result(doc);
    },
    remove: async function(client, name, revision) {
      var id = key(client, name);
      if (typeof revision !== 'string' || !/^[a-f0-9]{32}$/.test(revision)) {
        throw failure('A valid glossary revision is required.', 400);
      }
      var removed = await collection.deleteOne({ _id: id, tenant: tenant, client: client, revision: revision });
      if ((removed.deletedCount !== undefined ? removed.deletedCount : removed.result.n) !== 1) {
        throw failure('The glossary changed or was deleted. Reload it before deleting.', 409);
      }
    }
  };
}

function matcher(terms) {
  if (!terms || !terms.length) return null;
  var targets = new Map(), word = /[\p{L}\p{N}\p{M}_]/u;
  var patterns = terms.slice().sort(function(a, b) { return b.source.length - a.source.length; }).map(function(term) {
    targets.set(term.source.toUpperCase().toLowerCase(), term);
    var escaped = term.source.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return (word.test(Array.from(term.source)[0]) ? '(?<![\\p{L}\\p{N}\\p{M}_])' : '') + escaped +
      (word.test(Array.from(term.source).pop()) ? '(?![\\p{L}\\p{N}\\p{M}_])' : '');
  });
  return { pattern: new RegExp(patterns.join('|'), 'giu'), targets: targets };
}

function target(term, matched, sourceLanguage, targetLanguage) {
  if (term.keepCapitalization) return term.target;
  var source = Array.from(matched).find(function(char) {
    return char.toLocaleUpperCase(sourceLanguage) !== char.toLocaleLowerCase(sourceLanguage);
  });
  if (!source) return term.target;
  var upper = source === source.toLocaleUpperCase(sourceLanguage);
  var chars = Array.from(term.target);
  var index = chars.findIndex(function(char) {
    return char.toLocaleUpperCase(targetLanguage) !== char.toLocaleLowerCase(targetLanguage);
  });
  if (index !== -1) chars[index] = upper ? chars[index].toLocaleUpperCase(targetLanguage) : chars[index].toLocaleLowerCase(targetLanguage);
  return chars.join('');
}

module.exports = { createStore: createStore, validateConfig: validateConfig, parse: parse,
  parseUpload: parseUpload, matcher: matcher, target: target };
