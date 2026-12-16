// LICENCE https://github.com/adaptlearning/adapt_authoring/blob/master/LICENSE
var crypto = require('crypto');
var htmlparser = require('htmlparser2');
var exporter = require('./fullCourseTranslationExport');
var importer = require('./fullCourseTranslationImport');
var azure = require('./azureTranslator');
var glossary = require('./translationGlossary');

var TAGS = '<!--[\\s\\S]*?-->|<\\/?[a-zA-Z][\\w:.-]*(?:"[^"]*"|\'[^\']*\'|[^\'">])*\\/?>|<![^>]*>|<\\?[^>]*\\?>';
var ENTITIES = '&(?:#[0-9]+|#x[0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]+);';

function invalid(message) {
  var error = new Error(message);
  error.statusCode = 422;
  return error;
}

function escapeText(text, quote, rich) {
  if (!quote && !rich) return text;
  text = text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  if (quote === '"') text = text.replace(/"/g, '&quot;');
  if (quote === "'") text = text.replace(/'/g, '&#39;');
  return text;
}

function inputText(text) {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function prepareSegment(source, options, jobs) {
  var tokens = new Map(), id = crypto.randomBytes(16).toString('hex'), number = 0, visible = '';
  var pattern = new RegExp((options.tags ? '(?:' + TAGS + ')|' : '') +
    '(?:' + importer.protectedTokenPattern().source + ')|(?:' + ENTITIES + ')', 'g');
  function marker(value) {
    var token = 'ZXQ' + id + 'X' + number++ + 'QXZ';
    tokens.set(token, value);
    return '<span class="notranslate">' + token + '</span>';
  }
  function textValue(text) {
    if (!options.glossary) { visible += text; return inputText(text); }
    var pattern = options.glossary.pattern, last = 0, match, result = '';
    pattern.lastIndex = 0;
    while ((match = pattern.exec(text))) {
      var before = text.slice(last, match.index);
      visible += before;
      var term = options.glossary.targets.get(match[0].toUpperCase().toLowerCase());
      if (term === undefined) throw invalid('A glossary term could not be matched safely.');
      var target = glossary.target(term, match[0], options.glossary.sourceLanguage, options.glossary.targetLanguage);
      result += inputText(before) + marker(escapeText(target, options.quote, options.rich));
      last = pattern.lastIndex;
    }
    var tail = text.slice(last);
    visible += tail;
    return result + inputText(tail);
  }
  function tagValue(tag) {
    var parts = [], last = 0, re = /(\s(?:alt|title|aria-label)\s*=\s*)(["'])([\s\S]*?)\2/gi, match;
    while ((match = re.exec(tag))) {
      parts.push(tag.slice(last, match.index) + match[1] + match[2]);
      parts.push(prepareSegment(match[3], { quote: match[2], rich: true, glossary: options.glossary }, jobs));
      parts.push(match[2]);
      last = re.lastIndex;
    }
    parts.push(tag.slice(last));
    return function() {
      return parts.map(function(part) { return typeof part === 'string' ? part : part.render(); }).join('');
    };
  }
  var html = '<div>', last = 0, match;
  while ((match = pattern.exec(source))) {
    var text = source.slice(last, match.index);
    html += textValue(text);
    var value = match[0];
    html += marker(options.tags && value[0] === '<' ? tagValue(value) : value);
    last = pattern.lastIndex;
  }
  var tail = source.slice(last);
  html += textValue(tail) + '</div>';
  var segment = { input: html, output: html };
  if (visible.trim()) jobs.push(segment);
  segment.render = function() {
    var doc = htmlparser.parseDocument(segment.output, { decodeEntities: true });
    var roots = doc.children.filter(function(node) { return node.type !== 'text' || node.data.trim(); });
    if (roots.length !== 1 || roots[0].type !== 'tag' || roots[0].name !== 'div' ||
        Object.keys(roots[0].attribs).length) throw invalid('Azure changed the protected translation structure.');
    var seen = new Set();
    var result = roots[0].children.map(function(node) {
      if (node.type === 'text') {
        if (node.data.includes('ZXQ' + id + 'X')) throw invalid('Azure changed protected content.');
        return escapeText(node.data, options.quote, options.rich);
      }
      if (node.type !== 'tag' || node.name !== 'span' || node.children.length !== 1 ||
          node.children[0].type !== 'text') throw invalid('Azure changed the protected translation structure.');
      var token = node.children[0].data;
      if (!tokens.has(token) || seen.has(token)) throw invalid('Azure changed or duplicated protected content.');
      seen.add(token);
      var value = tokens.get(token);
      return typeof value === 'function' ? value() : value;
    }).join('');
    if (seen.size !== tokens.size) throw invalid('Azure omitted protected content.');
    return result;
  };
  return segment;
}

async function glossaryMatcher(config, sourceLanguage, targetLanguage, onProgress) {
  if (!config) return null;
  var validated = glossary.validateConfig({
    sourceLanguage: config.sourceLanguage,
    targetLanguage: config.targetLanguage,
    terms: config.terms
  });
  if (validated.sourceLanguage.toLowerCase() !== String(sourceLanguage).toLowerCase() ||
      validated.targetLanguage.toLowerCase() !== String(targetLanguage).toLowerCase()) {
    throw invalid('The selected glossary does not match the source and target languages.');
  }
  if (onProgress) await onProgress('glossary', 0, 0);
  if (!validated.terms.length) throw invalid('The selected glossary has no terms.');
  var terms = glossary.matcher(validated.terms);
  terms.sourceLanguage = validated.sourceLanguage;
  terms.targetLanguage = validated.targetLanguage;
  return terms;
}

async function translate(inventory, options) {
  if (!options) throw invalid('Translation options are required.');
  var file = JSON.parse(exporter.generate(inventory, 'json', { includeProtected: true }));
  file.fields.forEach(function(field) { field.target = field.source; });
  importer.validate(file, inventory);
  var terms = await glossaryMatcher(options.glossary, inventory.sourceLanguage, options.targetLanguage, options.onProgress);
  var jobs = [];
  var segments = file.fields.map(function(field) {
    var hasMarkup = new RegExp(TAGS).test(field.source);
    return prepareSegment(field.source, { tags: true, rich: hasMarkup, glossary: terms }, jobs);
  });
  if (jobs.length) {
    var results = await azure.translate({ credentials: options.credentials, sourceLanguage: inventory.sourceLanguage,
      targetLanguage: options.targetLanguage, textType: 'html', onProgress: options.onProgress,
      texts: jobs.map(function(job) { return job.input; }) });
    if (!Array.isArray(results) || results.length !== jobs.length) throw invalid('Azure returned incomplete translations.');
    jobs.forEach(function(job, index) { job.output = results[index]; });
  }
  file.fields.forEach(function(field, index) { field.target = segments[index].render(); });
  importer.validate(file, inventory);
  return file;
}

async function translateText(text, options) {
  if (typeof text !== 'string' || !text.trim() || !options ||
      typeof options.sourceLanguage !== 'string' || typeof options.targetLanguage !== 'string' ||
      !['plain', 'html'].includes(options.format)) {
    throw invalid('Provide non-blank text, source and target languages, and a valid format.');
  }
  var terms = await glossaryMatcher(options.glossary, options.sourceLanguage, options.targetLanguage, options.onProgress);
  var jobs = [];
  var segment = prepareSegment(text, {
    tags: options.format === 'html',
    rich: options.format === 'html',
    glossary: terms
  }, jobs);
  if (jobs.length) {
    var results = await azure.translate({
      credentials: options.credentials,
      sourceLanguage: options.sourceLanguage,
      targetLanguage: options.targetLanguage,
      textType: 'html',
      onProgress: options.onProgress,
      texts: [segment.input]
    });
    if (!Array.isArray(results) || results.length !== 1) throw invalid('Azure returned an incomplete translation.');
    segment.output = results[0];
  }
  return segment.render();
}

module.exports = { translate: translate, translateText: translateText };
