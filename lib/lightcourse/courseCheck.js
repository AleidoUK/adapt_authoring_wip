// LICENCE https://github.com/adaptlearning/adapt_authoring/blob/master/LICENSE
var fs = require('fs');
var path = require('path');
var Parser = require('htmlparser2').Parser;
var nspell = require('nspell');

var dictionaries = {};
var familiar = new Set(['UK', 'US', 'USA', 'EU', 'UN', 'NHS', 'PDF', 'HTML', 'CSS', 'URL', 'HTTP', 'HTTPS', 'WWW', 'FAQ', 'FAQs']);
var voidTags = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);
var blockTags = new Set(['p', 'div', 'li', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'blockquote']);

function dictionary(name) {
  if (!dictionaries[name]) {
    var packageName = name === 'en-GB' ? 'dictionary-en-gb' : 'dictionary-en';
    var dir = path.dirname(require.resolve(packageName + '/package.json'));
    dictionaries[name] = nspell(fs.readFileSync(path.join(dir, 'index.aff')), fs.readFileSync(path.join(dir, 'index.dic')));
  }
  return dictionaries[name];
}

function analyzeHtml(raw) {
  var paragraphs = [], text = '', listDepth = 0, bullet = false, wordMarkup = false;
  function flush() {
    if (text.trim()) paragraphs.push({ text: text.trim(), bullet: bullet });
    text = '';
  }
  var parser = new Parser({
    onopentag: function(name, attributes) {
      if (blockTags.has(name) || name === 'br') flush();
      if (name === 'ul' || name === 'ol') listDepth++;
      if (name === 'li') bullet = listDepth > 0;
      if (/^(?:o|w|v|m):/.test(name) || /(?:^|\s)Mso/i.test(attributes.class || '') ||
          /(?:^|;)\s*mso-/i.test(attributes.style || '')) wordMarkup = true;
    },
    ontext: function(value) { text += value; },
    onclosetag: function(name) {
      if (blockTags.has(name)) flush();
      if (name === 'li') bullet = false;
      if (name === 'ul' || name === 'ol') listDepth--;
    }
  }, { decodeEntities: true });
  parser.end(raw);
  flush();
  var stack = [], malformed = false;
  var tags = raw.match(/<!--[\s\S]*?-->|<\/?[a-zA-Z][^>]*>/g) || [];
  tags.forEach(function(tag) {
    if (tag.startsWith('<!--')) return;
    var match = /^<(\/?)([a-zA-Z][\w:-]*)\b/.exec(tag);
    if (!match) return;
    var name = match[2].toLowerCase();
    if (voidTags.has(name) || /\/\s*>$/.test(tag)) return;
    if (!match[1]) stack.push(name);
    else if (stack[stack.length - 1] === name) stack.pop();
    else malformed = true;
  });
  return { paragraphs: paragraphs, malformed: malformed || stack.length > 0, wordMarkup: wordMarkup };
}

function check(fields, settings) {
  if (!Array.isArray(fields) || !settings || !['en-GB', 'en-US'].includes(settings.variant)) {
    throw new Error('Course check requires content fields and a UK or US English setting.');
  }
  if (settings.acronymExceptions !== undefined &&
      (!Array.isArray(settings.acronymExceptions) || settings.acronymExceptions.some(function(item) { return typeof item !== 'string'; }))) {
    throw new Error('Acronym exceptions must be a list of strings.');
  }
  var correct = dictionary(settings.variant);
  var other = dictionary(settings.variant === 'en-GB' ? 'en-US' : 'en-GB');
  var exceptions = new Set(Array.from(familiar).concat((settings.acronymExceptions || []).map(function(value) {
    return value.trim().toUpperCase();
  })));
  var findings = [], cases = [], acronyms = new Map(), spellings = new Map(), labels = new Map();
  function add(field, category, message, excerpt, suggestion) {
    findings.push({
      category: category, message: message, excerpt: excerpt || '', suggestion: suggestion || '',
      nodeId: field.nodeId || '', componentId: field.componentId || '', componentType: field.componentType || '',
      uniqueId: field.uniqueId || '', ancestorIds: field.ancestorIds || [],
      title: field.title || '', field: field.field || '', location: field.location || '',
      _courseCheckSourceIndex: field._courseCheckSourceIndex
    });
  }
  function consistency(field, category, group, style, text) {
    cases.push({ field: field, category: category, group: group, style: style, text: text });
  }
  fields.forEach(function(field) {
    if (!field || typeof field.text !== 'string') throw new Error('Invalid course check content field.');
    var parsed = analyzeHtml(field.text);
    if (parsed.wordMarkup) add(field, 'Word formatting', 'Possible Microsoft Word formatting remains in this content.', field.text);
    if (parsed.malformed) add(field, 'HTML', 'Check for missing, extra or incorrectly nested HTML tags.', field.text);
    parsed.paragraphs.forEach(function(paragraph) {
      var value = paragraph.text;
      if (/<\/?[a-z][^>]*>/i.test(value)) add(field, 'HTML', 'HTML tags appear as visible text.', value);
      if (/ {2,}|\t/.test(value)) add(field, 'Spacing', 'Extra spaces or tabs appear in this text.', value);
      if (/\s+(?:[,;:!?]|\.(?!\.))/.test(value)) add(field, 'Punctuation', 'Remove the space before punctuation.', value);
      if (/(?:[!?;,.:]{2,})/.test(value.replace(/\.{3}/g, ''))) {
        add(field, 'Punctuation', 'Check repeated or mixed punctuation.', value);
      }
      if (/(?:^|[^.\d])\.\.(?![.\d])/.test(value)) add(field, 'Ellipses', 'An ellipsis normally has three periods.', value);
      var balance = 0, invalidBrackets = false;
      for (var character of value) {
        if (character === '(') balance++;
        if (character === ')' && --balance < 0) invalidBrackets = true;
      }
      if (balance || invalidBrackets) add(field, 'Brackets', 'Check for missing or extra brackets.', value);
      var isHeading = /(?:^|\.)(?:title|displayTitle|term)$/.test(field.field || '');
      if (!isHeading && /(?:^|[!?]\s+|\.\s{1,2})(?:["'“‘(]*)([a-z])/.test(value)) {
        add(field, 'Capitalisation', 'Check whether each sentence starts with a capital letter.', value);
      }
      if (paragraph.bullet) {
        var bulletEnd = /[.;]$/.exec(value);
        consistency(field, 'Bullet points', 'bullet', bulletEnd ? bulletEnd[0] : 'none', value);
      } else if (!isHeading && /\w/.test(value)) {
        var punctuation = /[.!?]$/.exec(value);
        var group = /instruction/i.test(field.field || '') ? 'instruction' : /\[\d+\]/.test(field.field || '') ? 'item' : 'paragraph';
        consistency(field, 'Full stops', group, punctuation ? 'punctuated' : 'none', value);
      }
      var ellipsis = /(\s?)\.{3}(?!\.)/g, match;
      while ((match = ellipsis.exec(value))) consistency(field, 'Ellipses', 'ellipsis', match[1] ? 'space' : 'no space', value);
      if (/instruction/i.test(field.field || '')) {
        var lead = /^(select|click|choose|press|tap)\b/i.exec(value);
        if (lead) consistency(field, 'Instructions', 'instruction-opening', lead[1].toLowerCase(), value);
        var ending = /\b(to (?:find out|learn|read) more|for more information)[.!?]?\s*$/i.exec(value);
        if (ending) consistency(field, 'Instructions', 'instruction-ending', ending[1].toLowerCase(), value);
        var quoted = /["“']([^"'“”]{2,40})["”']/g;
        while ((match = quoted.exec(value))) {
          var key = match[1].toLowerCase();
          if (!labels.has(key)) labels.set(key, []);
          labels.get(key).push({ field: field, category: 'Instructions', style: match[1], text: value });
        }
      }
      var words = /\b[A-Za-z]+(?:['’][A-Za-z]+)?\b/g;
      while ((match = words.exec(value))) {
        var word = match[0], lower = word.toLowerCase();
        if (word.length < 3 || word.length > 32 || /[A-Z]{2}/.test(word) ||
            /^[A-Z]/.test(word) && match.index > 0 || exceptions.has(word.toUpperCase())) continue;
        if (!spellings.has(lower)) {
          var valid = correct.correct(lower), alternate = !valid && other.correct(lower);
          spellings.set(lower, valid ? null : {
            message: alternate ? 'This spelling may use the other English variant.' : 'Possible spelling mistake.'
          });
        }
        var spelling = spellings.get(lower);
        if (spelling) add(field, 'Spelling', spelling.message, word, spelling.suggestion);
      }
      if (settings.acronymFirstUseOnly && !field.skipAcronymCheck) {
        var pattern = /\b[A-Z]{2,8}\b/g;
        while ((match = pattern.exec(value))) {
          var acronym = match[0];
          if (exceptions.has(acronym)) continue;
          var prefix = value.slice(0, match.index);
          var expanded = new RegExp(
            acronym.split('').map(function(letter) { return '\\b' + letter + '[a-zA-Z-]*'; })
              .join('(?:\\s+(?:and|of|the|for|in|to|with|a|an)){0,4}\\s+') +
              '\\s*\\(\\s*$', 'i').test(prefix.slice(-256)) && /^\s*\)/.test(value.slice(match.index + acronym.length));
          if (!acronyms.has(acronym)) {
            acronyms.set(acronym, true);
            if (!expanded) add(field, 'Acronyms', 'Check that ' + acronym + ' is written in full on first use.', value);
          } else if (expanded) add(field, 'Acronyms', 'The full term for ' + acronym + ' appears again after its first use.', value);
        }
      }
    });
  });
  var groups = new Map();
  cases.forEach(function(item) {
    var key = item.category + ':' + item.group;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(item);
    if (item.field.componentId && item.field.nodeId) {
      var localKey = 'component:' + item.field.nodeId + ':' + key;
      if (!groups.has(localKey)) groups.set(localKey, []);
      groups.get(localKey).push(item);
    }
  });
  labels.forEach(function(items, key) { groups.set('label:' + key, items); });
  var reported = new Set();
  groups.forEach(function(items, groupKey) {
    var counts = {};
    items.forEach(function(item) { counts[item.style] = (counts[item.style] || 0) + 1; });
    var styles = Object.keys(counts).sort(function(a, b) { return counts[b] - counts[a]; });
    if (styles.length < 2) return;
    var tie = counts[styles[0]] === counts[styles[1]];
    items.forEach(function(item) {
      if (tie || item.style !== styles[0]) {
        if (reported.has(item)) return;
        reported.add(item);
        add(item.field, item.category, tie ? 'Styles are evenly split; review for consistency.' :
          'This differs from the most common style ' +
            (groupKey.indexOf('component:') === 0 ? 'in this component.' : 'in the course.'), item.text);
      }
    });
  });
  return findings;
}

module.exports = { check: check };
