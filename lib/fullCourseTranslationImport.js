var XML = require('fast-xml-parser');
var util = require('util');

function invalid(message) {
  var error = new Error(message);
  error.statusCode = 422;
  return error;
}

function csvRows(text) {
  var rows = [], row = [], value = '', quoted = false, closed = false, started = false;
  text = text.replace(/^\uFEFF/, '');
  for (var i = 0; i < text.length; i++) {
    var ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { value += '"'; i++; }
      else if (ch === '"') { quoted = false; closed = true; }
      else value += ch;
      continue;
    }
    if (ch === ',' || ch === '\r' || ch === '\n') {
      row.push(value); value = ''; closed = false; started = false;
      if (ch !== ',') {
        rows.push(row); row = [];
        if (ch === '\r' && text[i + 1] === '\n') i++;
      }
    } else if (ch === '"' && !started && !closed) {
      quoted = true; started = true;
    } else {
      if (ch === '"' || closed) throw invalid('The CSV file contains malformed quoted fields.');
      value += ch; started = true;
    }
  }
  if (quoted) throw invalid('The CSV file contains an unterminated quoted field.');
  if (row.length || started || closed) { row.push(value); rows.push(row); }
  return rows;
}

function parseCsv(text) {
  var rows = csvRows(text);
  var columns = ['version', 'course_id', 'snapshot', 'source_language', 'id', 'record_type',
    'record_id', 'location', 'path', 'source', 'source_escaped', 'target'];
  var headers = rows.shift();
  if (!headers || headers.length !== columns.length || new Set(headers).size !== columns.length ||
      columns.some(function(key) { return !headers.includes(key); }) || !rows.length) {
    throw invalid('The CSV file has missing, duplicated or unexpected columns or contains no fields.');
  }
  var data = rows.map(function(row) {
    if (row.length !== headers.length) throw invalid('The CSV file has an invalid number of columns.');
    var result = {};
    headers.forEach(function(key, index) { result[key] = row[index]; });
    if (!['0', '1'].includes(result.source_escaped) ||
        result.source_escaped === '1' && result.source[0] !== "'") {
      throw invalid('The CSV source escaping metadata is invalid.');
    }
    try {
      return { version: Number(result.version), courseId: result.course_id, snapshot: result.snapshot,
        sourceLanguage: result.source_language, id: result.id, recordType: result.record_type,
        recordId: result.record_id, location: JSON.parse(result.location), path: JSON.parse(result.path),
        source: result.source_escaped === '1' ? result.source.slice(1) : result.source, target: result.target };
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      throw invalid('The CSV file contains invalid field location metadata.');
    }
  });
  var first = data[0];
  if (data.some(function(row) {
    return row.version !== first.version || row.courseId !== first.courseId ||
      row.snapshot !== first.snapshot || row.sourceLanguage !== first.sourceLanguage;
  })) throw invalid('The CSV file contains inconsistent course metadata.');
  return { version: first.version, courseId: first.courseId, snapshot: first.snapshot,
    sourceLanguage: first.sourceLanguage, fields: data };
}

function array(value) { return value === undefined ? [] : Array.isArray(value) ? value : [value]; }
function xmlText(value, label) {
  if (!value || Array.isArray(value) || typeof value !== 'object' ||
      Object.keys(value).some(function(key) { return key !== '#text' && !key.startsWith('@_'); })) {
    throw invalid('The XLIFF ' + label + ' must contain plain text, not inline XML.');
  }
  if (value['#text'] === undefined) return '';
  if (typeof value['#text'] !== 'string') throw invalid('The XLIFF ' + label + ' is invalid.');
  return value['#text'];
}

function parseXliff(text) {
  if (/<!DOCTYPE|<!ENTITY/i.test(text) || /&(?!(?:amp|lt|gt|apos|quot|#\d+|#x[0-9a-fA-F]+);)/.test(text) ||
      XML.XMLValidator.validate(text) !== true) throw invalid('The XLIFF file is not valid safe XML.');
  var parsed = new XML.XMLParser({ ignoreAttributes: false, trimValues: false, parseTagValue: false,
    htmlEntities: true, alwaysCreateTextNode: true }).parse(text);
  var root = parsed.xliff;
  if (!root || root['@_version'] !== '1.2' || root['@_xmlns'] !== 'urn:oasis:names:tc:xliff:document:1.2') {
    throw invalid('The file must be an Authoring Tool XLIFF 1.2 export.');
  }
  var files = array(root.file);
  if (files.length !== 1 || !files[0].header || !files[0].body || files[0].body.group) {
    throw invalid('The XLIFF file must contain one ungrouped course export.');
  }
  var file = files[0], notes = array(file.header.note);
  function note(name) {
    var found = notes.filter(function(item) { return item['@_from'] === name; });
    if (found.length !== 1) throw invalid('The XLIFF course metadata is missing or duplicated.');
    return xmlText(found[0], 'metadata');
  }
  var units = array(file.body['trans-unit']);
  if (!units.length) throw invalid('The XLIFF file contains no translation fields.');
  var fields = units.map(function(unit) {
    var groups = array(unit['context-group']);
    if (groups.length !== 1) throw invalid('The XLIFF field context is missing or duplicated.');
    var contexts = array(groups[0].context);
    function context(name) {
      var found = contexts.filter(function(item) { return item['@_context-type'] === name; });
      if (found.length !== 1) throw invalid('The XLIFF field context is missing or duplicated.');
      return xmlText(found[0], 'field context');
    }
    var location, path;
    try {
      location = JSON.parse(context('x-location'));
      path = JSON.parse(context('x-path'));
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      throw invalid('The XLIFF field location metadata is invalid.');
    }
    return { id: unit['@_id'], recordType: context('x-record-type'), recordId: context('x-record-id'),
      location: location, path: path, source: xmlText(unit.source, 'source'),
      target: xmlText(unit.target, 'target') };
  });
  return { version: Number(note('adapt-translation-version')), courseId: file['@_original'],
    sourceLanguage: file['@_source-language'], snapshot: note('adapt-translation-snapshot'), fields: fields };
}

function parse(format, text) {
  if (typeof text !== 'string') throw invalid('The translation file is not valid UTF-8 text.');
  if (format === 'csv') return parseCsv(text);
  if (format === 'xliff') return parseXliff(text);
  if (format === 'json') {
    try { return JSON.parse(text.replace(/^\uFEFF/, '')); }
    catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      throw invalid('The translation JSON is malformed.');
    }
  }
  throw invalid('Choose an XLIFF, JSON or CSV translation file.');
}

function protectedTokenPattern() {
  return /\{\{\{[\s\S]*?\}\}\}|\{\{[\s\S]*?\}\}|\$\{[^{}]+\}|%\{[^{}]+\}|\{[A-Za-z_][\w.:-]*\}|%(?:\d+\$)?[sdif]|\$\d+|https?:\/\/[^\s<>"']+|#\/id\/[A-Za-z0-9_-]+/g;
}

function markupPattern() {
  return /<!--[\s\S]*?-->|<\/?[a-zA-Z][\w:.-]*(?:"[^"]*"|'[^']*'|[^'">])*\/?>|<![^>]*>|<\?[^>]*\?>/g;
}

function isStandaloneProtected(text) {
  if (typeof text !== 'string' || /\s(?:alt|title|aria-label)\s*=/i.test(text)) return false;
  var content = text.replace(markupPattern(), '').replace(/&nbsp;|&#160;/gi, ' ');
  if (!protectedTokenPattern().test(content)) return false;
  return !content.replace(protectedTokenPattern(), '').trim();
}

function protectedParts(text) {
  var tags = [], attributeText = [];
  var rest = text.replace(markupPattern(),
    function(tag) {
      tags.push(tag.replace(/(\s(?:alt|title|aria-label)\s*=\s*)(["'])([\s\S]*?)\2/gi,
        function(match, prefix, quote, value) {
          attributeText.push(value);
          return prefix + quote + '{translatable}' + quote;
        }));
      return '';
    });
  if (/<\s*[/!?]?[a-zA-Z]/.test(rest)) throw invalid('A translation contains malformed markup.');
  function tokens(value) {
    return (value.match(protectedTokenPattern()) || []).sort();
  }
  return { tags: tags, tokens: tokens(rest), attributeTokens: attributeText.map(tokens) };
}

function containsOnly(original, replacement) {
  var remaining = original.slice();
  return replacement.every(function(value) {
    var index = remaining.indexOf(value);
    if (index === -1) return false;
    remaining.splice(index, 1);
    return true;
  });
}

function removableParts(source, target) {
  var sameTags = util.isDeepStrictEqual(source.tags, target.tags);
  if (!sameTags && target.tags.length) return false;
  if (!containsOnly(source.tokens, target.tokens)) return false;
  return !sameTags || source.attributeTokens.every(function(tokens, index) {
    return containsOnly(tokens, target.attributeTokens[index]);
  });
}

function validate(imported, inventory, options) {
  if (!imported || imported.version !== inventory.version || imported.courseId !== inventory.courseId ||
      imported.snapshot !== inventory.snapshot || imported.sourceLanguage !== inventory.sourceLanguage) {
    throw invalid('The translation file belongs to another course or the source has changed.');
  }
  if (!Array.isArray(imported.fields)) throw invalid('The translation file has no valid fields.');
  var expected = new Map(inventory.fields.map(function(field) { return [field.id, field]; }));
  var inactive = new Set(inventory.inactiveExtensionFields || []);
  var seen = new Set(), problems = [], issues = [], result = [], hardFailure = false;
  imported.fields.forEach(function(field) {
    if (!field || typeof field.id !== 'string' || seen.has(field.id) || !expected.has(field.id)) {
      problems.push('Unexpected, missing or duplicate field ID.');
      hardFailure = true;
      return;
    }
    seen.add(field.id);
    var original = expected.get(field.id);
    var label = original.recordType + ' ' + original.recordId + ' ' + JSON.stringify(original.path);
    if (field.recordType !== original.recordType || field.recordId !== original.recordId ||
        !util.isDeepStrictEqual(field.path, original.path) || !util.isDeepStrictEqual(field.location, original.location) ||
        field.source !== original.value) {
      problems.push('Source or metadata changed for ' + label + '.');
      hardFailure = true;
      return;
    }
    if (typeof field.target !== 'string' || !field.target.trim()) {
      problems.push('Translation is blank for ' + label + '.');
      hardFailure = true;
      return;
    }
    try {
      var sourceParts = protectedParts(original.value), targetParts = protectedParts(field.target);
      if (!util.isDeepStrictEqual(sourceParts, targetParts)) {
        problems.push('Formatting, links or placeholders changed for ' + label + '.');
        var overridable = removableParts(sourceParts, targetParts);
        issues.push({ fieldId: original.id, recordType: original.recordType, recordId: original.recordId,
          location: original.location, path: original.path, source: original.value, target: field.target,
          expected: sourceParts, actual: targetParts, overridable: overridable });
        if (!overridable) hardFailure = true;
        if (!overridable || !options || options.allowMissingProtected !== true) return;
      }
    } catch (error) {
      if (error.statusCode !== 422) throw error;
      problems.push('Malformed markup for ' + label + '.');
      hardFailure = true;
      return;
    }
    result.push({ field: original, value: field.target });
  });
  inventory.fields.forEach(function(field) {
    if (!seen.has(field.id) && !inactive.has(field.id) && !isStandaloneProtected(field.value)) {
      problems.push('Missing field ' + field.recordType + ' ' + field.recordId + ' ' + JSON.stringify(field.path) + '.');
      hardFailure = true;
    }
  });
  if (problems.length && (hardFailure || !options || options.allowMissingProtected !== true)) {
    var error = invalid(problems.slice(0, 10).join(' ') + (problems.length > 10 ? ' Additional fields also need attention.' : ''));
    error.errors = problems;
    error.issues = issues;
    error.canImportAnyway = !hardFailure && issues.length > 0;
    throw error;
  }
  result.importIssues = issues;
  return result;
}

function call(db, method) {
  var args = Array.prototype.slice.call(arguments, 2);
  return new Promise(function(resolve, reject) {
    args.push(function(error, result) { if (error) reject(error); else resolve(result); });
    db[method].apply(db, args);
  });
}

function get(root, path) {
  return path.reduce(function(value, key) {
    if (['__proto__', 'prototype', 'constructor'].includes(key) ||
        value == null || !Object.prototype.hasOwnProperty.call(value, key)) {
      throw new Error('A copied translation field could not be located.');
    }
    return value[key];
  }, root);
}

function remapLinks(value, pageIds) {
  return value.replace(/<a\b(?:"[^"]*"|'[^']*'|[^'">])*>/gi, function(tag) {
    return tag.replace(/(\shref\s*=\s*)(["'])(#\/id\/([^"'/?#]+))\2/gi,
      function(match, prefix, quote, route, id) {
        return Object.prototype.hasOwnProperty.call(pageIds, id) ? prefix + quote + '#/id/' + pageIds[id] + quote : match;
      });
  });
}

async function apply(db, translations, mapping, pageIds) {
  var mapped = new Map(mapping.map(function(entry) { return [entry.type + ':' + entry.sourceId, entry.copiedId]; }));
  var groups = new Map();
  translations.forEach(function(item) {
    var field = item.field, key = field.recordType + ':' + field.recordId, id = mapped.get(key);
    if (!id || !Array.isArray(field.path) || !field.path.length) throw new Error('A copied translation record could not be mapped.');
    if (!groups.has(key)) groups.set(key, { type: field.recordType, id: id, items: [] });
    groups.get(key).items.push(item);
  });
  for (var group of groups.values()) {
    var records = await call(db, 'retrieve', group.type, { _id: group.id }, { jsonOnly: true });
    if (!Array.isArray(records) || records.length !== 1) throw new Error('A copied translation record could not be read.');
    var record = records[0], updates = {};
    group.items.forEach(function(item) {
      var path = item.field.path, parent = get(record, path.slice(0, -1)), key = path[path.length - 1];
      if (typeof get(parent, [key]) !== 'string') throw new Error('A copied translation field is not a string.');
      parent[key] = remapLinks(item.value, pageIds);
      updates[path[0]] = record[path[0]];
    });
    var saved = await call(db, 'update', group.type, { _id: group.id }, updates);
    if (!saved) throw new Error('A translated course record could not be saved.');
    var actual = typeof saved.toObject === 'function' ? saved.toObject() : saved;
    group.items.forEach(function(item) {
      if (get(actual, item.field.path) !== remapLinks(item.value, pageIds)) {
        throw new Error('A translated course field was not saved correctly.');
      }
    });
  }
}

module.exports = { parse: parse, validate: validate, apply: apply, csvRows: csvRows,
  protectedTokenPattern: protectedTokenPattern, isStandaloneProtected: isStandaloneProtected };
