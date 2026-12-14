var docx = require('docx');
var unzipper = require('unzipper');
var exporter = require('./fullCourseTranslationExport');
var richText = require('./lightcourse/wordRichText');
var wordDocument = require('./lightcourse/wordDocument');

var PROPERTY_NAME = 'FullCourseTranslation';
var MAX_XML_BYTES = 20 * 1024 * 1024;
var MAX_METADATA_BYTES = 16 * 1024 * 1024;

function invalid(message) {
  var error = new Error(message);
  error.statusCode = 422;
  return error;
}

function inputError(error) {
  if (error.statusCode) throw error;
  if (error.constructor !== Error) throw error;
  throw invalid(error.message);
}

function readXml(data) {
  try { return wordDocument.readXml(data); }
  catch (error) {
    if (error.constructor !== Error) throw error;
    throw invalid('The Word translation contains invalid XML.');
  }
}

function child(nodes, name) {
  return (nodes || []).find(function(node) { return Object.prototype.hasOwnProperty.call(node, name); });
}

function attr(node, name) {
  return node && node[':@'] && node[':@']['@_' + name];
}

function visit(nodes, callback) {
  (nodes || []).forEach(function(node) {
    Object.keys(node).forEach(function(name) {
      if (name === ':@') return;
      callback(name, node);
      if (Array.isArray(node[name])) visit(node[name], callback);
    });
  });
}

function propertyText(nodes) {
  var text = '';
  visit(nodes, function(name, node) {
    if (name === 'vt:lpwstr') {
      (node[name] || []).forEach(function(value) { if (typeof value['#text'] === 'string') text += value['#text']; });
    }
  });
  return text;
}

function checkXmlText(value) {
  for (var character of value) {
    var code = character.codePointAt(0);
    if (!(code === 9 || code === 10 || code === 13 || code >= 32 && code <= 0xD7FF ||
        code >= 0xE000 && code <= 0xFFFD || code >= 0x10000 && code <= 0x10FFFF)) {
      throw invalid('A course field contains a character that Word cannot represent.');
    }
  }
}

function fieldMode(value) {
  if (!/<\/?[a-zA-Z][\w:.-]*(?:\s|\/?>)/.test(value)) return 'plain';
  var models;
  try { models = richText.fromHtml(value, true); }
  catch (error) {
    if (error.message !== 'Only web, email and relative links are supported in editable Word fields.') throw error;
    return 'literal';
  }
  if (models.some(function(model) { return model.list; })) return 'literal';
  return richText.html(models) === value ? 'rich' : 'literal';
}

function paragraphs(value, mode) {
  return richText.fromHtml(value.replace(/\r\n?/g, '\n'), mode === 'rich').map(function(model) {
    return new docx.Paragraph({
      heading: model.heading ? 'Heading' + model.heading : undefined,
      alignment: model.alignment === 'justify' ? docx.AlignmentType.JUSTIFIED : model.alignment,
      children: richText.runs(model.runs)
    });
  });
}

function label(value) {
  return new docx.Paragraph({ children: [new docx.TextRun({ text: value, bold: true })] });
}

async function generate(inventory) {
  var exported = JSON.parse(exporter.generate(inventory, 'json'));
  var metadata = { version: exported.version, courseId: exported.courseId, snapshot: exported.snapshot,
    sourceLanguage: exported.sourceLanguage, fields: [] };
  var rows = [new docx.TableRow({ tableHeader: true, children: [
    new docx.TableCell({ children: [label('Source')] }),
    new docx.TableCell({ children: [label('Translation')] })
  ] })];
  exported.fields.forEach(function(field, index) {
    checkXmlText(field.source);
    var mode = fieldMode(field.source), sourceName = 'lcfield_' + index * 2, name = 'lcfield_' + (index * 2 + 1);
    metadata.fields.push(Object.assign({}, field, { target: undefined, sourceBookmark: sourceName, bookmark: name, mode: mode }));
    var context = [field.recordType].concat(field.path.map(String)).join(' / ');
    var source = [label(context)];
    if (mode === 'literal') source.push(label('HTML text: preserve tags, links and placeholders.'));
    source.push(richText.control(sourceName, 'Source: ' + context, paragraphs(field.source, mode), '777777'));
    var target = richText.control(name, 'Translation: ' + context, paragraphs(field.source, mode), '006B61');
    rows.push(new docx.TableRow({ children: [
      new docx.TableCell({ children: source }),
      new docx.TableCell({ children: [target] })
    ] }));
  });
  var metadataText = JSON.stringify(metadata);
  if (Buffer.byteLength(metadataText, 'utf8') > MAX_METADATA_BYTES) {
    throw invalid('The translation is too large for a Word export.');
  }
  var document = new docx.Document({ sections: [{ children: [
    new docx.Paragraph({ heading: docx.HeadingLevel.TITLE, text: 'Course translation' }),
    new docx.Paragraph('Translate the right-hand boxes. Do not edit the source or remove the boxes. Keep all formatting, links and placeholders.'),
    new docx.Paragraph('Fields marked HTML text must retain their tags and attributes exactly.'),
    new docx.Table({ width: { size: 100, type: docx.WidthType.PERCENTAGE }, rows: rows })
  ] }] });
  document.CustomProperties.addCustomProperty({ name: PROPERTY_NAME, value: metadataText });
  var buffer = await docx.Packer.toBuffer(document);
  var zip = await unzipper.Open.buffer(buffer);
  if (zip.files.some(function(file) {
    return file.path === 'word/document.xml' && file.uncompressedSize > MAX_XML_BYTES ||
      file.path === 'docProps/custom.xml' && file.uncompressedSize > MAX_XML_BYTES;
  })) throw invalid('The translation is too large for a Word export.');
  return buffer;
}

async function parse(buffer) {
  var zip;
  try { zip = await unzipper.Open.buffer(buffer); }
  catch (error) { throw invalid('The translation is not a valid Word document.'); }
  function part(name) {
    var matches = zip.files.filter(function(file) { return file.path === name; });
    if (matches.length !== 1 || matches[0].uncompressedSize > MAX_XML_BYTES) {
      throw invalid('The Word translation is missing required content or is too large.');
    }
    return matches[0];
  }
  async function contents(name) {
    try { return await part(name).buffer(); }
    catch (error) {
      if (error.statusCode) throw error;
      if (error.constructor !== Error) throw error;
      throw invalid('The Word translation contains a damaged document part.');
    }
  }
  ['word/styles.xml', 'word/numbering.xml', 'word/_rels/document.xml.rels'].forEach(function(name) {
    var matches = zip.files.filter(function(file) { return file.path === name; });
    if (matches.length > 1 || matches.length && matches[0].uncompressedSize > MAX_XML_BYTES) {
      throw invalid('The Word translation contains duplicate or oversized document parts.');
    }
  });
  var custom = readXml(await contents('docProps/custom.xml'));
  var properties = [];
  visit(custom, function(name, node) {
    if (name === 'property' && attr(node, 'name') === PROPERTY_NAME) properties.push(node);
  });
  if (properties.length !== 1) throw invalid('This is not an exported course translation Word document.');
  var metadata;
  var metadataText = propertyText(properties[0].property);
  if (Buffer.byteLength(metadataText, 'utf8') > MAX_METADATA_BYTES) {
    throw invalid('The Word translation metadata is too large.');
  }
  try { metadata = JSON.parse(metadataText); }
  catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    throw invalid('The Word translation metadata is invalid.');
  }
  if (!metadata || !Array.isArray(metadata.fields) || !metadata.fields.length) {
    throw invalid('The Word translation metadata is incomplete.');
  }
  var document, styles, readRichText;
  try {
    document = wordDocument.acceptTrackedChanges(readXml(await contents('word/document.xml')));
    styles = await wordDocument.readParagraphStyles(zip);
    readRichText = await richText.reader(zip, readXml, styles);
  } catch (error) { inputError(error); }
  var markers = new Map(), values = new Map();
  metadata.fields.forEach(function(field) {
    if (!field || typeof field.bookmark !== 'string' || !/^lcfield_\d+$/.test(field.bookmark) ||
        typeof field.sourceBookmark !== 'string' || !/^lcfield_\d+$/.test(field.sourceBookmark) ||
        field.sourceBookmark === field.bookmark || !['plain', 'rich', 'literal'].includes(field.mode) ||
        markers.has(field.bookmark) || markers.has(field.sourceBookmark)) {
      throw invalid('The Word translation field metadata is invalid or duplicated.');
    }
    markers.set(field.bookmark, { field: field, target: true });
    markers.set(field.sourceBookmark, { field: field, target: false });
  });
  visit(document, function(name, node) {
    if (name === 'w:tc') {
      var cells = node[name], targetCell = cells.some(function(item) {
        if (!item['w:sdt']) return false;
        var properties = (child(item['w:sdt'], 'w:sdtPr') || {})['w:sdtPr'];
        var entry = markers.get(attr(child(properties, 'w:tag'), 'w:val'));
        return entry && entry.target;
      });
      if (targetCell) cells.forEach(function(item) {
        if (item['w:sdt'] || item['w:tcPr']) return;
        var outside = '';
        visit([item], function(tag, part) {
          if (tag === 'w:t') (part[tag] || []).forEach(function(value) { outside += value['#text'] || ''; });
        });
        if (outside.trim() || !item['w:p']) throw invalid('Keep translations inside their original Word boxes.');
      });
    }
    if (name !== 'w:sdt') return;
    var properties = (child(node[name], 'w:sdtPr') || {})['w:sdtPr'];
    var marker = attr(child(properties, 'w:tag'), 'w:val');
    if (!markers.has(marker) || values.has(marker)) throw invalid('A Word translation box is unknown or duplicated.');
    var content = child(node[name], 'w:sdtContent');
    if (!content) throw invalid('A Word translation box has no content.');
    var models;
    try { models = readRichText(content['w:sdtContent'], false); }
    catch (error) { inputError(error); }
    var mode = markers.get(marker).field.mode;
    if (mode !== 'rich' && models.some(function(model) {
      return model.heading || model.list || model.alignment || model.runs.some(function(run) {
        return run.bold || run.italics || run.underline || run.strike || run.href;
      });
    })) throw invalid('A plain-text or HTML-text translation box contains Word formatting.');
    values.set(marker, mode === 'rich' ? richText.html(models) :
      models.map(function(model) { return model.runs.map(function(run) { return run.text; }).join(''); }).join('\n'));
  });
  metadata.fields.forEach(function(field) {
    if (!values.has(field.bookmark) || !values.has(field.sourceBookmark)) {
      throw invalid('A Word translation box is missing. Restore the original boxes.');
    }
    var source = typeof field.source === 'string' ? field.source.replace(/\r\n?/g, '\n') : field.source;
    if (values.get(field.sourceBookmark) !== source) {
      throw invalid('The source text or formatting in the Word document was changed.');
    }
    field.target = values.get(field.bookmark);
    if (field.target === source) field.target = field.source;
    delete field.bookmark;
    delete field.sourceBookmark;
    delete field.mode;
  });
  return metadata;
}

module.exports = { generate: generate, parse: parse };
