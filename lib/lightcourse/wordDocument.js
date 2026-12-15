var docx = require('docx');
var unzipper = require('unzipper');
var XMLParser = require('fast-xml-parser').XMLParser;
var XMLValidator = require('fast-xml-parser').XMLValidator;
var wordFields = require('./wordFields');
var richText = require('./wordRichText');
var wordImages = require('./wordImages');
var wordContent = require('./wordContent');
var wordComments = require('./wordComments');
var wordIdea = require('./wordIdea');
var wordTemplate = require('./wordTemplate');
var languageSettings = require('../../frontend/src/modules/lightCourseEditor/languageSettings');

var PROPERTY_NAME = 'LightCourseWord';
var LEVELS = [docx.HeadingLevel.HEADING_1, docx.HeadingLevel.HEADING_2,
  docx.HeadingLevel.HEADING_3, docx.HeadingLevel.HEADING_4, docx.HeadingLevel.HEADING_5];
var LABEL_STYLE = 'LightCourseFieldLabel';
var READONLY_STYLE = 'LightCourseReadOnly';
var LABEL_STYLE_NAME = 'Light course field label';
var READONLY_STYLE_NAME = 'Light course read-only instructions';
// Word requires a hex value; keep this aligned with @aleido-green in colours.less.
var HEADING_COLOR = wordTemplate.COLORS.navy;
var TEXT_COLOR = wordTemplate.COLORS.ink;
var DARK_GREEN = wordTemplate.COLORS.darkGreen;
var STONE = wordTemplate.COLORS.stone;
var LIME = wordTemplate.COLORS.lime;
var NOTE_PLACEHOLDERS = {
  graphicsNotes: 'Add graphics notes here',
  developerNotes: 'Add developer notes here'
};

function fieldLabel(path) {
  return path.replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/^_/, '').replace(/\./g, ' ').replace(/^./, function(letter) { return letter.toUpperCase(); });
}

function placeholderText(path) {
  return Object.prototype.hasOwnProperty.call(NOTE_PLACEHOLDERS, path) ? NOTE_PLACEHOLDERS[path] :
    'Add ' + fieldLabel(path).toLowerCase() + ' here';
}

function textRuns(text, options) {
  return wordFields.plainText(text).split('\n').map(function(line, index) {
    return new docx.TextRun(Object.assign({ text: line, break: index ? 1 : 0 }, options));
  });
}

function generateDocument(data, blocks, itemImages) {
  var summaryRows = wordTemplate.summaryRows(blocks, data);
  var metadata = { version: 2, compactStructure: true, courseDetailsReadOnly: true, reviewLayout: true, contentControls: true,
    configuredFields: data.configuredFields === true,
    readOnlyTableCount: 0, ideaTables: [], sourceId: data._lightCourseId || null, nodes: [], fields: [] };
  var paragraphs = [];
  var numbering = [];
  var editableStarted = false;
  var commentExport = wordComments.exportComments(data.storyboard ? [] : blocks, metadata);
  function fieldParagraph(nodeId, field, heading, wordCount, layout) {
    var name = 'lcfield_' + metadata.fields.length;
    var note = Object.prototype.hasOwnProperty.call(NOTE_PLACEHOLDERS, field.path);
    var originalText = wordFields.plainText(field.text);
    var placeholder = !originalText.trim();
    var inline = field.path === 'uniqueId';
    var inlineSuffix = inline && wordCount !== undefined ? ' | ' + wordCount + ' words' : undefined;
    if (inlineSuffix !== undefined && layout) inlineSuffix += ' | ' + layout;
    var value = placeholder ? placeholderText(field.path) : field.text;
    var models = richText.fromHtml(value, field.richText, note);
    metadata.fields.push({ bookmark: name, nodeId: nodeId, path: field.path, placeholder: placeholder,
      placeholderValue: placeholder ? originalText : undefined, inline: inline, inlineSuffix: inlineSuffix });
    if (inline) {
      var font = { font: 'Anuphan', size: 16, bold: false, color: '777777' };
      var bookmark = new docx.Bookmark({ id: name, children: textRuns(value, Object.assign({}, font,
        { border: { style: docx.BorderStyle.SINGLE, size: 6, color: HEADING_COLOR, space: 3 } })) });
      var box = richText.control(name, fieldLabel(field.path), [bookmark.start, ...bookmark.children, bookmark.end], HEADING_COLOR);
      paragraphs.push(new docx.Paragraph({ style: LABEL_STYLE, spacing: { after: 240 },
        children: inlineSuffix === undefined ? [
          new docx.TextRun(Object.assign({ text: fieldLabel(field.path) + ': ' }, font)), box
        ] : [box, new docx.TextRun(Object.assign({ text: inlineSuffix }, font))] }));
      return;
    }
    if (!heading) {
      paragraphs.push(new docx.Paragraph({ style: LABEL_STYLE,
        children: [new docx.TextRun({ text: fieldLabel(field.path), bold: true, color: '777777', italics: note })] }));
    }
    var listGroup = 0, listRefs = new Map();
    var border = { style: docx.BorderStyle.SINGLE, size: 6, color: HEADING_COLOR, space: 6 };
    var contents = models.map(function(model, index) {
      var list;
      if (model.list) {
        if (model.level > 8) throw new Error('Word exports support at most nine nested list levels.');
        var key = listGroup + model.list;
        if (!listRefs.has(key)) {
          var reference = name + '_' + key;
          numbering.push({ reference: reference, levels: Array.from({ length: 9 }, function(_, level) {
            return { level: level, format: model.list === 'ul' ? docx.LevelFormat.BULLET : docx.LevelFormat.DECIMAL,
              text: model.list === 'ul' ? '\u2022' : '%' + (level + 1) + '.', alignment: docx.AlignmentType.LEFT,
              style: { paragraph: { indent: { left: 720 * (level + 1), hanging: 360 } } } };
          }) });
          listRefs.set(key, reference);
        }
        list = { reference: listRefs.get(key), level: model.level };
      } else listGroup++;
      var children = richText.runs(model.runs);
      return new docx.Paragraph({ heading: model.heading ? 'Heading' + model.heading : heading,
        numbering: list, alignment: model.alignment === 'justify' ? docx.AlignmentType.JUSTIFIED : model.alignment,
        spacing: { after: 240 }, border: { top: border, bottom: border, left: border, right: border },
        children: index === 0 ? [new docx.Bookmark({ id: name, children: children })] : children });
    });
    paragraphs.push(richText.control(name, fieldLabel(field.path), contents, HEADING_COLOR));
  }
  function readOnlyHeading(text, size) {
    paragraphs.push(new docx.Paragraph({ style: READONLY_STYLE, spacing: { before: 240 },
      children: [new docx.TextRun({ text: text, bold: true, size: size, color: HEADING_COLOR })] }));
  }
  function horizontalRule() {
    paragraphs.push(new docx.Paragraph({ spacing: { before: 120, after: 120 },
      border: { bottom: { style: docx.BorderStyle.SINGLE, size: 4, color: '999999', space: 1 } },
      children: [new docx.TextRun(' ')] }));
  }
  function readOnlyValue(value, path) {
    if (value && typeof value === 'object' && Object.keys(value).length) {
      Object.keys(value).forEach(function(key) {
        var label = Array.isArray(value) ? String(Number(key) + 1) : key === 'duration' ? 'Estimated duration' : fieldLabel(key);
        readOnlyValue(value[key], path.concat(label));
      });
      return;
    }
    if (path.length) {
      paragraphs.push(new docx.Paragraph({ style: LABEL_STYLE,
        children: [new docx.TextRun({ text: path.join(' / '), bold: true, color: '777777' })] }));
    }
    paragraphs.push(new docx.Paragraph({ style: READONLY_STYLE, children: textRuns(readOnlyText(value)) }));
  }
  function readOnlyText(value) {
    return value === true ? 'Yes' : value === false ? 'No' :
      value == null ? '(not set)' : typeof value === 'object' ? '(none)' : String(value);
  }
  function tableRow(values, isHeader, size) {
    return new docx.TableRow({ tableHeader: isHeader, children: values.map(function(value) {
      return new docx.TableCell({ children: [new docx.Paragraph({ style: READONLY_STYLE,
        children: textRuns(value, { bold: false, font: 'Anuphan', size: size || 20,
          color: isHeader ? LIME : TEXT_COLOR }) })],
        shading: isHeader ? { fill: HEADING_COLOR } : undefined });
    }) });
  }
  function readOnlyTable(rows) {
    metadata.readOnlyTableCount++;
    paragraphs.push(new docx.Table({ width: { size: 100, type: docx.WidthType.PERCENTAGE }, rows: rows }));
  }
  function settingsTable(title, values) {
    readOnlyHeading(title, 26);
    readOnlyTable([tableRow(['Field', 'Value'], true)].concat(Object.keys(values).map(function(key) {
      return tableRow([fieldLabel(key), readOnlyText(values[key])], false);
    })));
  }
  function readOnlySection(title, value) {
    readOnlyHeading(title, 26);
    readOnlyValue(value, []);
  }
  paragraphs.push(new docx.Paragraph({ heading: docx.HeadingLevel.HEADING_1,
    text: data.title || (data.storyboard ? 'Untitled course' : 'Untitled light course') }));
  paragraphs.push(new docx.Paragraph({ style: READONLY_STYLE,
    text: 'Total word count: ' + wordTemplate.summaryTotal(summaryRows) }));
  if (!data.storyboard) {
    paragraphs.push(new docx.Paragraph({ style: READONLY_STYLE,
      text: 'Version: ' + (data.isDraft ? 'Draft (unpublished)' : data.versionNumber || '') }));
  }
  var header = data.headerData || {};
  if (!data.storyboard) {
  readOnlyHeading('Version history', 26);
  if (Array.isArray(header.versionHistory) && header.versionHistory.length) {
    var columns = ['version', 'date', 'author', 'screens', 'words', 'notes', 'duration'];
    metadata.versionHistoryTable = true;
    readOnlyTable([tableRow(columns.map(function(key) { return key === 'duration' ? 'Estimated duration' : fieldLabel(key); }), true, 18)]
        .concat(header.versionHistory.map(function(row) {
          return tableRow(columns.map(function(key) { return row[key] == null ? '' : row[key]; }), false, 18);
        })));
  } else {
    readOnlyValue([], []);
  }
  readOnlySection('Instructions for reviewing this document', header.reviewingInstructions);
  settingsTable('Developer information', Object.assign({
    navigationLinearity: 'linear', layout: 'full', tracking: 'assessment', reflectionNeeded: false
  }, header.developerInfo));
  settingsTable('Terminology', Object.assign({
    section: 'Section', course: 'Course', assessment: 'Assessment'
  }, header.terminology));
  var language = languageSettings.withDefaults(header.language);
  settingsTable('Language', {
    'English variant': language.variant === 'en-US' ? 'US English' :
      language.variant === 'en-GB' ? 'UK English' : language.variant,
    'Acronym full title should be used the first time only': language.acronymFirstUseOnly
  });
  }
  if (!data.storyboard) {
    readOnlySection('Tags', (data.tags || []).map(function(tag) { return tag.title || String(tag._id || tag); }));
  }
  function blockParagraph(block, pageBreakBefore) {
    var name = 'lcnode_' + metadata.nodes.length;
    var hidden = !data.storyboard && (block.level === 2 || block.level === 3);
    var headingLevel = block.level === 1 ? 2 : block.level === 4 ? 3 : block.headingLevel || block.level;
    metadata.nodes.push({ bookmark: name, id: block.id, level: block.level, headingLevel: headingLevel,
      heading: block.heading || '', hidden: hidden });
    if (hidden) return;
    paragraphs.push(new docx.Paragraph({ heading: LEVELS[headingLevel - 1],
      pageBreakBefore: pageBreakBefore === undefined ?
        block.level === 1 || block.level === 4 || !editableStarted : pageBreakBefore,
      children: [new docx.Bookmark({ id: name,
        children: commentExport.anchor(block.id, new docx.TextRun(block.heading || '')) })] }));
    editableStarted = true;
    var fields = (block.fields || []).filter(function(field) {
      return !wordFields.isExtensionPath(field.path);
    });
    var layout = (data.storyboard || data.configuredFields) && block.level === 4 ? block.layout : undefined;
    if ((data.storyboard || data.configuredFields) && block.level === 4 && !fields.some(function(field) { return field.path === 'uniqueId'; })) {
      paragraphs.push(new docx.Paragraph({ style: LABEL_STYLE, spacing: { after: 240 },
        children: [new docx.TextRun({ text: block.wordCount + ' words' + (layout ? ' | ' + layout : ''),
          font: 'Anuphan', size: 16, bold: false, color: '777777' })] }));
    }
    var imagesAfterField = new Map();
    var separatedItems = new Set();
    (block.images || []).filter(function(image) {
      return image.hero || !wordFields.isExtensionPath(image.type === 'imageGroup' ?
        image.images[0].path : image.path);
    }).forEach(function(image) {
      var index = -1;
      var imagePath = image.type === 'imageGroup' ? image.images[0].path : image.path;
      var item = /^(.*\[\d+\])(?:\.|$)/.exec(imagePath);
      if (block.level === 5 || item) {
        fields.forEach(function(field, fieldIndex) {
          if (!item || field.path === item[1] || field.path.startsWith(item[1] + '.')) index = fieldIndex;
        });
        if (index === -1) index = fields.length - 1;
      } else {
        index = fields.findIndex(function(field) { return field.path === 'title'; });
        if (index === -1) index = fields.findIndex(function(field) { return field.path === 'uniqueId'; });
      }
      if (!imagesAfterField.has(index)) imagesAfterField.set(index, []);
      imagesAfterField.get(index).push(image);
    });
    function renderImage(image) {
      var imagePath = image.type === 'imageGroup' ? image.images[0].path : image.path;
      var item = /^(.*\[\d+\])(?:\.|$)/.exec(imagePath);
      if (item && !separatedItems.has(item[1])) {
        horizontalRule();
        separatedItems.add(item[1]);
      }
      imageParagraph(image);
    }
    (imagesAfterField.get(-1) || []).forEach(renderImage);
    var itemIndexes = Object.create(null);
    fields.forEach(function(field, index) {
      var indexPattern = /\[(\d+)\]/g, indexMatch, startsItem = false;
      while ((indexMatch = indexPattern.exec(field.path))) {
        var arrayPath = field.path.slice(0, indexMatch.index);
        var itemPath = field.path.slice(0, indexPattern.lastIndex);
        if (!Object.prototype.hasOwnProperty.call(itemIndexes, arrayPath) ||
            itemIndexes[arrayPath] !== indexMatch[1]) {
          startsItem = true;
          separatedItems.add(itemPath);
        }
        itemIndexes[arrayPath] = indexMatch[1];
      }
      if (startsItem) horizontalRule();
      if (field.readOnly) {
        paragraphs.push(new docx.Paragraph({ style: READONLY_STYLE, children: textRuns(field.text) }));
      } else {
        fieldParagraph(block.id, field, undefined, block.level === 4 ? block.wordCount : undefined, layout);
      }
      (imagesAfterField.get(index) || []).forEach(renderImage);
    });
  }
  function imageParagraph(image) {
    var group = image.type === 'imageGroup' ? image.images : [image];
    var seenAssets = new Set();
    group = group.filter(function(member) {
      var identity = member.assetId || member.src;
      if (seenAssets.has(identity)) return false;
      seenAssets.add(identity);
      return true;
    });
    if (!group.length) return;
    if (!group.every(function(member) { return member.hero; })) {
      var labels = group.map(function(member) {
        return (member.idea ? 'Idea' :
          member.path === 'screenshotAssetId' ? 'Component screenshot' : fieldLabel(member.path)) +
          ' (image preview, not imported)';
      });
      paragraphs.push(new docx.Paragraph({ style: LABEL_STYLE,
        children: [new docx.TextRun({ text: labels.join(' / '), bold: true, color: '777777' })] }));
    }
    if (group[0].idea) {
      var marker = 'lcidea_' + metadata.ideaTables.length;
      metadata.ideaTables.push(marker);
      var preview = group[0].error ? new docx.TextRun('Image unavailable: ' + group[0].error + ' Source: ' + group[0].src) :
        new docx.ImageRun(Object.assign({}, group[0].options, { altText: {
          title: group[0].alt || fieldLabel(group[0].path), description: group[0].alt || '', name: group[0].path
        } }));
      paragraphs.push(wordIdea.table(preview, group[0].ideaTarget, group[0].notes, READONLY_STYLE, marker));
      return;
    }
    var children = group.map(function(member) {
      if (member.error) return new docx.TextRun('Image unavailable: ' + member.error + ' Source: ' + member.src);
      var options = Object.assign({}, member.options, { altText: {
        title: member.alt || fieldLabel(member.path), description: member.alt || '', name: member.path
      } });
      if (group.length > 1) options.transformation =
        wordImages.sideBySideDimensions(options.transformation.width, options.transformation.height);
      return new docx.ImageRun(options);
    });
    paragraphs.push(new docx.Paragraph({ style: READONLY_STYLE, spacing: { after: 240 },
      alignment: group.length > 1 ? docx.AlignmentType.CENTER : undefined, children: children }));
  }
  var hasPage = false, firstComponentOnPage = false;
  blocks.forEach(function(block) {
    var pageBreakBefore;
    if (block.level === 1) {
      hasPage = true;
      firstComponentOnPage = true;
      pageBreakBefore = true;
    } else if (block.level === 4) {
      pageBreakBefore = !hasPage || !firstComponentOnPage;
      firstComponentOnPage = false;
    }
    if (block.level === 5) horizontalRule();
    blockParagraph(block, pageBreakBefore);
  });
  function itemSection(title, items, titlePath, bodyPath) {
    if (!items || !items.length) return;
    paragraphs.push(new docx.Paragraph({ heading: docx.HeadingLevel.HEADING_2, text: title,
      pageBreakBefore: title === 'Glossary' || title === 'Resources' || !editableStarted }));
    editableStarted = true;
    items.forEach(function(item) {
      horizontalRule();
      var fields = title === 'Resources' ? wordFields.resourceFields(item) : wordFields.fixedFields(item, titlePath, bodyPath);
      blockParagraph({ id: item._id, level: 5, heading: item[titlePath] || '',
        headingLevel: title === 'Glossary' || title === 'Resources' ? 3 : undefined,
        fields: data.configuredFields ? wordContent.withValues(fields).fields : fields, images: itemImages.get(item._id) });
    });
  }
  itemSection('Glossary', data.glossaryItems, 'term', 'description');
  itemSection('Resources', data.resourceItems, 'title', 'description');
  var helpItems = (data.helpContent && data.helpContent.items || []).slice();
  if (data.helpContent && data.helpContent.popup && data.helpContent.popup.title) {
    helpItems.unshift(Object.assign({}, data.helpContent.popup, { _id: 'help-popup' }));
  }
  itemSection('Help', helpItems, 'title', 'body');
  if (data.summaryTable !== false) {
    metadata.summaryTable = true;
    metadata.readOnlyTableCount++;
    paragraphs.push.apply(paragraphs, wordTemplate.summary(summaryRows));
  }
  var document = new docx.Document({
    comments: { children: commentExport.children },
    features: { trackRevisions: true },
    numbering: { config: numbering },
    styles: {
      default: {
        document: { run: { font: 'Anuphan', size: 20, color: TEXT_COLOR }, paragraph: { spacing: { after: 120 } } },
        title: { run: { font: 'Anuphan SemiBold', size: 56, bold: false, color: HEADING_COLOR } },
        heading1: { run: { font: 'Anuphan SemiBold', size: 40, bold: false, color: HEADING_COLOR } },
        heading2: { run: { font: 'Anuphan SemiBold', size: 28, bold: false, color: TEXT_COLOR } },
        heading3: { run: { font: 'Anuphan SemiBold', size: 24, bold: false, allCaps: true, color: DARK_GREEN } },
        heading4: { run: { font: 'Anuphan SemiBold', size: 24, bold: false, color: STONE } },
        heading5: { run: { font: 'Anuphan SemiBold', size: 20, bold: false, color: TEXT_COLOR } }
      },
      paragraphStyles: [
        { id: LABEL_STYLE, name: LABEL_STYLE_NAME, basedOn: 'Normal', next: 'Normal',
          run: { font: 'Anuphan', size: 16 } },
        { id: READONLY_STYLE, name: READONLY_STYLE_NAME, basedOn: 'Normal', next: 'Normal' }
      ]
    },
    sections: [{
      properties: { page: { size: { width: 11906, height: 16838 }, margin: { top: 1440, right: 1440, bottom: 1440, left: 1440 } } },
      footers: { default: wordTemplate.footer(data) },
      children: paragraphs
    }]
  });
  var overrides = commentExport.overrides(document);
  if (!data.storyboard) document.CustomProperties.addCustomProperty({ name: PROPERTY_NAME, value: JSON.stringify(metadata) });
  return { document: document, overrides: overrides };
}

function generate(data, blocks, callback, db) {
  Promise.resolve().then(async function() {
    blocks = blocks.map(function(block) {
      var images = block.images || [];
      images = data.storyboard ? images.concat(wordImages.htmlImages(block.fields)) : images.filter(function(image) {
        return image.path === 'screenshotAssetId' || image.idea;
      });
      images = images.filter(function(image) {
        return image.hero || !wordFields.isExtensionPath(image.path);
      });
      images = wordImages.groupVariants(images);
      return Object.assign({}, block, { images: images });
    });
    var itemImages = new Map();
    var items = (data.glossaryItems || []).map(function(item) { return { item: item, title: 'term', body: 'description' }; })
      .concat((data.resourceItems || []).map(function(item) { return { item: item, title: 'title', body: 'description' }; }))
      .concat((data.helpContent && data.helpContent.items || []).map(function(item) {
        return { item: item, title: 'title', body: 'body' };
      }));
    if (data.helpContent && data.helpContent.popup && data.helpContent.popup.title) {
      items.push({ item: Object.assign({}, data.helpContent.popup, { _id: 'help-popup' }), title: 'title', body: 'body' });
    }
    if (data.storyboard) items.forEach(function(entry) {
      var item = entry.item;
      var images = wordImages.htmlImages(wordFields.fixedFields(item, entry.title, entry.body));
      if (item._graphic && item._graphic.src) images.push({ path: '_graphic.src', src: item._graphic.src, alt: item._graphic.alt });
      itemImages.set(item._id, wordImages.groupVariants(images));
    });
    var images = blocks.filter(function(block) { return data.storyboard || block.level !== 2 && block.level !== 3; })
      .flatMap(function(block) { return wordImages.flattenGroups(block.images); })
      .concat(Array.from(itemImages.values()).flatMap(wordImages.flattenGroups));
    await wordImages.load(images, db, data.imageAssets);
    var generated = generateDocument(data, blocks, itemImages);
    return docx.Packer.toBuffer(generated.document, undefined, generated.overrides);
  }).then(function(buffer) { callback(null, buffer); }, callback);
}

function child(nodes, tag) {
  return (nodes || []).find(function(node) { return Object.prototype.hasOwnProperty.call(node, tag); });
}
function attr(node, name) { return node && node[':@'] && node[':@']['@_' + name]; }
function visit(nodes, callback) {
  (nodes || []).forEach(function(node) {
    Object.keys(node).forEach(function(tag) {
      if (tag === ':@') return;
      callback(tag, node);
      if (Array.isArray(node[tag])) visit(node[tag], callback);
    });
  });
}
function textOf(nodes) {
  var text = '';
  visit(nodes, function(tag, node) {
    if (tag === 'w:t' || tag === 'vt:lpwstr') {
      text += (node[tag] || []).map(function(part) { return part['#text'] || ''; }).join('');
    } else if (tag === 'w:br' || tag === 'w:tab') {
      text += tag === 'w:br' ? '\n' : '\t';
    }
  });
  return text;
}

function acceptTrackedChanges(nodes) {
  var deletedParagraphMarks = new WeakSet();
  function normalize(items) {
    var accepted = [];
    (items || []).forEach(function(node) {
      var tag = Object.keys(node).find(function(key) { return key !== ':@'; });
      if (['w:del', 'w:moveFrom', 'w:delText', 'w:delInstrText', 'w:cellIns', 'w:cellDel', 'w:cellMerge'].indexOf(tag) !== -1 ||
          /^w:(?:pPr|rPr|tblPr|tblPrEx|tblGrid|trPr|tcPr|sectPr|numbering)Change$/.test(tag) ||
          /^w:(?:moveFrom|moveTo|customXmlIns|customXmlDel|customXmlMoveFrom|customXmlMoveTo)Range(?:Start|End)$/.test(tag)) return;
      if (tag === 'w:ins' || tag === 'w:moveTo') {
        accepted = accepted.concat(normalize(node[tag]));
        return;
      }
      var properties = tag === 'w:p' ? child(node[tag], 'w:pPr') :
        tag === 'w:tr' ? child(node[tag], 'w:trPr') : tag === 'w:tc' ? child(node[tag], 'w:tcPr') : null;
      var paragraphProperties = properties && tag === 'w:p' && child(properties['w:pPr'], 'w:rPr');
      if (paragraphProperties && child(paragraphProperties['w:rPr'], 'w:moveFrom') ||
          tag === 'w:tr' && properties && child(properties['w:trPr'], 'w:del') ||
          tag === 'w:tc' && properties && child(properties['w:tcPr'], 'w:cellDel')) return;
      var copy = Object.assign({}, node);
      if (Array.isArray(node[tag])) copy[tag] = normalize(node[tag]);
      if (tag === 'w:tbl' && child(node[tag], 'w:tr') && !child(copy[tag], 'w:tr')) return;
      if (paragraphProperties && child(paragraphProperties['w:rPr'], 'w:del')) deletedParagraphMarks.add(copy);
      accepted.push(copy);
    });
    var merged = [];
    accepted.forEach(function(node) {
      var previous = merged[merged.length - 1];
      if (previous && deletedParagraphMarks.has(previous)) {
        if (!node['w:p']) {
          throw new Error('A tracked paragraph merge crosses a table or section boundary. Restore the paragraph boundary before importing.');
        }
        var properties = child(node['w:p'], 'w:pPr');
        previous['w:p'] = (properties ? [properties] : [])
          .concat(previous['w:p'].filter(function(item) { return !item['w:pPr']; }),
            node['w:p'].filter(function(item) { return !item['w:pPr']; }));
        deletedParagraphMarks.delete(previous);
        if (deletedParagraphMarks.has(node)) deletedParagraphMarks.add(previous);
      } else {
        merged.push(node);
      }
    });
    return merged;
  }
  return normalize(nodes);
}

function invalid(message) { return { blocks: [], errors: [message] }; }

function readXml(data) {
  var text = data.toString('utf8');
  if (/<!DOCTYPE|<!ENTITY/i.test(text)) throw new Error('Document XML declarations are not supported.');
  var validation = XMLValidator.validate(text);
  if (validation !== true) throw new Error(validation.err.msg);
  return new XMLParser({ preserveOrder: true, ignoreAttributes: false, trimValues: false, parseTagValue: false }).parse(text);
}

async function readParagraphStyles(zip) {
  var entry = zip.files.find(function(file) { return file.path === 'word/styles.xml'; });
  var styles = new Map();
  if (entry) {
    if (entry.uncompressedSize > 20 * 1024 * 1024) throw new Error('The Word styles are too large to import.');
    visit(readXml(await entry.buffer()), function(tag, node) {
      if (tag !== 'w:style' || attr(node, 'w:type') !== 'paragraph') return;
      var id = attr(node, 'w:styleId');
      if (typeof id !== 'string' || !id) throw new Error('A Word paragraph style has no style ID.');
      var name = attr(child(node[tag], 'w:name'), 'w:val');
      if (typeof name !== 'string') return;
      name = name.trim().toLowerCase();
      var canonical = name === LABEL_STYLE_NAME.toLowerCase() ? LABEL_STYLE :
        name === READONLY_STYLE_NAME.toLowerCase() ? READONLY_STYLE : name === 'title' ? 'Title' : null;
      var heading = /^heading\s*([1-6])$/.exec(name);
      if (heading) canonical = 'Heading' + heading[1];
      if (canonical) styles.set(id, canonical);
    });
  }
  return function(nodes) {
    var properties = child(nodes, 'w:pPr');
    var id = attr(properties && child(properties['w:pPr'], 'w:pStyle'), 'w:val');
    // Word may regenerate style IDs on save; style names identify the exported roles.
    return styles.get(id) || id;
  };
}

async function parseBuffer(buffer) {
  var zip = await unzipper.Open.buffer(buffer);
  var custom = zip.files.find(function(file) { return file.path === 'docProps/custom.xml'; });
  if (!custom) return null;
  var xml = zip.files.find(function(file) { return file.path === 'word/document.xml'; });
  if (!xml) return invalid('Not a valid Word document: word/document.xml is missing.');
  if (custom.uncompressedSize > 1024 * 1024 || xml.uncompressedSize > 20 * 1024 * 1024) {
    return invalid('The Word document is too large to import.');
  }
  var properties = readXml(await custom.buffer());
  var property;
  visit(properties, function(tag, node) {
    if (tag === 'property' && attr(node, 'name') === PROPERTY_NAME) property = node;
  });
  if (!property) return null;
  var metadata = JSON.parse(textOf(property.property));
  if (metadata.version !== 2 || !Array.isArray(metadata.nodes) || !Array.isArray(metadata.fields)) {
    return invalid('Unsupported light course Word metadata. Re-export the course.');
  }
  var getParagraphStyle = await readParagraphStyles(zip);
  var document = acceptTrackedChanges(readXml(await xml.buffer()));
  var body = child(document, 'w:document');
  body = body && child(body['w:document'], 'w:body');
  if (!body) return invalid('The Word document has no document body.');
  var result = { formatVersion: 2, compactStructure: metadata.compactStructure === true,
    courseDetailsReadOnly: metadata.courseDetailsReadOnly === true,
    reviewLayout: metadata.reviewLayout === true,
    configuredFields: metadata.configuredFields === true,
    sourceId: metadata.sourceId, blocks: [], courseFields: [], errors: [] };
  result.comments = await wordComments.parse(zip, document, metadata, readXml);
  var controlledFields = new Map();
  var readRichText = metadata.contentControls ? await richText.reader(zip, readXml, getParagraphStyle) : null;
  function expandControl(node, inline) {
    var properties = (child(node['w:sdt'], 'w:sdtPr') || {})['w:sdtPr'];
    var name = attr(child(properties, 'w:tag'), 'w:val');
    var marker = metadata.fields.find(function(field) { return field.bookmark === name; });
    if (!marker) throw new Error('Unknown editable Word box. Keep the original boxes and their field identifiers.');
    if (controlledFields.has(name)) throw new Error('Duplicate editable Word box: ' + marker.path);
    var content = child(node['w:sdt'], 'w:sdtContent');
    if (!content) throw new Error('An editable Word box has no content: ' + marker.path);
    var nodes = content['w:sdtContent'];
    var models = readRichText(nodes, inline);
    var html = richText.html(models);
    controlledFields.set(name, { value: wordFields.plainText(html), html: html });
    var bookmarkIds = new Set();
    visit(nodes, function(tag, item) {
      if (tag !== 'w:bookmarkStart') return;
      var bookmark = attr(item, 'w:name');
      if (/^lc(?:node|field)_/.test(bookmark || '')) {
        if (bookmark !== name) throw new Error('A course bookmark was moved into another editable Word box.');
        bookmarkIds.add(attr(item, 'w:id'));
      }
    });
    function clean(items) {
      return (items || []).filter(function(item) {
        return !(item['w:bookmarkStart'] && attr(item, 'w:name') === name ||
          item['w:bookmarkEnd'] && bookmarkIds.has(attr(item, 'w:id')));
      }).map(function(item) {
        var copy = Object.assign({}, item);
        Object.keys(copy).forEach(function(tag) {
          if (Array.isArray(copy[tag])) copy[tag] = clean(copy[tag]);
        });
        return copy;
      });
    }
    var start = { 'w:bookmarkStart': [], ':@': { '@_w:name': name, '@_w:id': name } };
    var end = { 'w:bookmarkEnd': [], ':@': { '@_w:id': name } };
    if (inline) return [start].concat(clean(nodes), [end]);
    var paragraphs = richText.editableParagraphs(clean(nodes));
    if (!paragraphs.length) paragraphs = [{ 'w:p': [] }];
    paragraphs.forEach(function(paragraph) {
      // Formatting inside a field is not a course heading or a read-only label.
      paragraph['w:p'] = paragraph['w:p'].filter(function(item) { return !item['w:pPr']; });
    });
    paragraphs[0]['w:p'].unshift(start);
    paragraphs[paragraphs.length - 1]['w:p'].push(end);
    return paragraphs;
  }
  var bodyNodes = body['w:body'];
  if (metadata.contentControls) {
    bodyNodes = bodyNodes.flatMap(function(node) {
      if (node['w:sdt']) return expandControl(node, false);
      if (!node['w:p']) return [node];
      var copy = Object.assign({}, node);
      copy['w:p'] = node['w:p'].flatMap(function(item) {
        return item['w:sdt'] ? expandControl(item, true) : [item];
      });
      return [copy];
    });
    metadata.fields.forEach(function(field) {
      if (!controlledFields.has(field.bookmark)) result.errors.push('An editable Word box is missing: ' + field.path);
    });
  }
  var currentBlock = null;
  var activeField = null;
  var seenNodes = [];
  var seenFields = [];
  var readOnlyTableCount = Number.isInteger(metadata.readOnlyTableCount) && metadata.readOnlyTableCount >= 0
    ? metadata.readOnlyTableCount : metadata.versionHistoryTable === true ? 1 : 0;
  var seenReadOnlyTables = 0;
  var seenIdeaTables = new Set();
  var lastTableIndex = bodyNodes.length - 1;
  while (lastTableIndex >= 0 && !bodyNodes[lastTableIndex]['w:tbl']) lastTableIndex--;
  bodyNodes.forEach(function(paragraph, index) {
    if (paragraph['w:tbl']) {
      var readOnlyTable = !activeField && (
        seenReadOnlyTables < readOnlyTableCount && !seenNodes.length ||
        metadata.summaryTable === true && index === lastTableIndex
      );
      var ideaTable = !activeField && !!seenNodes.length, ideaMarker = null, ideaMarkerCount = 0;
      var hasParagraph = false;
      visit(paragraph['w:tbl'], function(tag, node) {
        if (tag === 'w:p') {
          hasParagraph = true;
          if (getParagraphStyle(node['w:p']) !== READONLY_STYLE) readOnlyTable = ideaTable = false;
        }
        if (tag === 'w:bookmarkStart') {
          var name = attr(node, 'w:name');
          if (Array.isArray(metadata.ideaTables) && metadata.ideaTables.includes(name)) {
            ideaMarker = name;
            ideaMarkerCount++;
            readOnlyTable = false;
          }
          if (/^lc(?:node|field)_/.test(name || '') ||
              metadata.nodes.concat(metadata.fields).some(function(marker) { return marker.bookmark === name; })) {
            readOnlyTable = ideaTable = false;
          }
        }
        if (tag === 'w:tbl') readOnlyTable = ideaTable = false;
      });
      if (readOnlyTable && hasParagraph) seenReadOnlyTables++;
      else if (ideaTable && hasParagraph && ideaMarkerCount === 1 && !seenIdeaTables.has(ideaMarker)) {
        seenIdeaTables.add(ideaMarker);
      }
      else result.errors.push('Adding tables or changing read-only settings table structure is not supported. Edit the existing text fields instead.');
      return;
    }
    if (!paragraph['w:p']) return;
    var nodes = paragraph['w:p'];
    var style = getParagraphStyle(nodes);
    var text = textOf(nodes);
    var nodeMarker;
    var nodeMarkerCount = 0;
    visit(nodes, function(tag, node) {
      if (tag === 'w:bookmarkStart') {
        var name = attr(node, 'w:name');
        var match = metadata.nodes.find(function(item) { return item.bookmark === name; });
        if (match) {
          nodeMarker = match;
          nodeMarkerCount++;
        } else if (/^lc(?:node|field)_/.test(name || '') &&
                   !metadata.fields.some(function(item) { return item.bookmark === name; })) {
          result.errors.push('Unknown light course bookmark. Re-export the course.');
        }
      }
    });
    var startedWithField = !!activeField;
    if (activeField) activeField.value += '\n';
    if (nodeMarker) {
      if (nodeMarkerCount !== 1) result.errors.push('Multiple section bookmarks share a heading.');
      if (activeField) result.errors.push('A field bookmark crosses a section boundary.');
      if (seenNodes.indexOf(nodeMarker.bookmark) !== -1) result.errors.push('Duplicate section bookmark: ' + nodeMarker.id);
      if (text !== nodeMarker.heading) result.errors.push('A section heading was edited. Change its labelled title field instead.');
      seenNodes.push(nodeMarker.bookmark);
      var level = /^Heading([1-5])$/.exec(style || '');
      var actualLevel = level ? Number(level[1]) : 0;
      if (actualLevel !== (nodeMarker.headingLevel || nodeMarker.level)) result.errors.push('A section heading style was changed: ' + nodeMarker.id);
      currentBlock = { id: nodeMarker.id, heading: text, level: nodeMarker.level, fields: [], body: '' };
      result.blocks.push(currentBlock);
    } else if (/^Heading[2-5]$/.test(style || '') && ['Glossary', 'Resources', 'Help'].indexOf(text) === -1 &&
        !(metadata.summaryTable === true && index === lastTableIndex - 1 &&
          style === 'Heading2' && text === 'WORD COUNT BREAKDOWN BY TOPIC' && !activeField)) {
      result.errors.push('A heading has no original section bookmark. Re-export rather than changing structure.');
    } else if (style === 'Title' || /^Heading[1-5]$/.test(style || '')) {
      currentBlock = null;
    }
    var outside = '';
    var paragraphHasField = false;
    var paragraphFields = [];
    visit(nodes, function(tag, node) {
      if (tag === 'w:bookmarkStart') {
        var marker = metadata.fields.find(function(item) { return item.bookmark === attr(node, 'w:name'); });
        if (!marker) return;
        paragraphHasField = true;
        if (activeField) result.errors.push('Overlapping field bookmarks are not supported.');
        if (seenFields.indexOf(marker.bookmark) !== -1) result.errors.push('Duplicate field bookmark: ' + marker.path);
        seenFields.push(marker.bookmark);
        if (marker.nodeId !== null && (!currentBlock || currentBlock.id !== marker.nodeId)) {
          result.errors.push('A field was moved outside its original section: ' + marker.path);
        }
        activeField = { path: marker.path, value: '', bookmarkId: attr(node, 'w:id'),
          inline: marker.inline === true && marker.path === 'uniqueId', inlineSuffix: marker.inlineSuffix };
        paragraphFields.push(activeField);
        (marker.nodeId === null ? result.courseFields : currentBlock ? currentBlock.fields : [])
          .push(activeField);
      } else if (tag === 'w:bookmarkEnd' && activeField && attr(node, 'w:id') === activeField.bookmarkId) {
        activeField = null;
      } else if (tag === 'w:t' || tag === 'w:br' || tag === 'w:tab') {
        var value = tag === 'w:br' ? '\n' : tag === 'w:tab' ? '\t' : textOf([node]);
        if (activeField) activeField.value += value;
        else outside += value;
      }
    });
    // Word can collapse a bookmark or place replacement text just outside its ends.
    // A single, closed field marker still identifies this entire editable paragraph.
    if (!startedWithField && !activeField && paragraphFields.length === 1 && paragraphFields[0].inline) {
      var suffix = paragraphFields[0].inlineSuffix;
      if (suffix !== undefined) {
        if (typeof suffix !== 'string' || !/^ \| \d+ words(?: \| (?:full|left|right))?$/.test(suffix) || !text.endsWith(suffix)) {
          result.errors.push('The component word count or layout was edited. Restore it before importing.');
        } else {
          paragraphFields[0].value = text.slice(0, -suffix.length);
          var marker = metadata.fields.find(function(field) {
            return currentBlock && field.nodeId === currentBlock.id && field.path === paragraphFields[0].path;
          });
          var controlled = marker && controlledFields.get(marker.bookmark);
          if (controlled && paragraphFields[0].value !== controlled.value) {
            result.errors.push('Text is outside an editable field box. Keep edits within the green boxes.');
          }
        }
      } else {
        var prefix = fieldLabel('uniqueId') + ': ';
        if (text.indexOf(prefix) !== 0) result.errors.push('The Unique Id label was edited. Restore the label and edit only its value.');
        else paragraphFields[0].value = text.slice(prefix.length);
      }
      outside = '';
    } else if (!startedWithField && !activeField && paragraphFields.length === 1 &&
        !nodeMarker && style !== LABEL_STYLE && style !== READONLY_STYLE) {
      paragraphFields[0].value = text;
      outside = '';
    }
    if (activeField && index === bodyNodes.length - 1) result.errors.push('A field bookmark was not closed.');
    if (!nodeMarker && style !== LABEL_STYLE && style !== READONLY_STYLE &&
        !(style === 'Title' && !paragraphHasField) && !/^Heading[1-5]$/.test(style || '') && outside.trim()) {
      result.errors.push('Text is outside an editable field bookmark. Keep edits within the existing fields.');
    }
  });
  if (activeField) result.errors.push('A field bookmark was not closed.');
  result.blocks.forEach(function(block) {
    block.fields.forEach(function(field) {
      var marker = metadata.fields.find(function(item) { return item.nodeId === block.id && item.path === field.path; });
      var controlled = marker && controlledFields.get(marker.bookmark);
      if (controlled) {
        field.value = controlled.value;
        field.html = controlled.html;
      }
      if (result.reviewLayout && marker && marker.placeholder === true &&
          field.value === placeholderText(field.path)) {
        if (marker.placeholderValue !== undefined &&
            (typeof marker.placeholderValue !== 'string' || marker.placeholderValue.trim())) {
          result.errors.push('Invalid empty-field placeholder metadata. Re-export the course.');
        } else {
          field.value = marker.placeholderValue === undefined ? '' : marker.placeholderValue;
          field.html = '';
        }
      }
    });
  });
  if (result.compactStructure) {
    var visibleNodes = metadata.nodes.filter(function(node) { return !node.hidden; });
    if (JSON.stringify(visibleNodes.map(function(node) { return node.id; })) !==
        JSON.stringify(result.blocks.map(function(block) { return block.id; }))) {
      result.errors.push('Sections are missing, duplicated or reordered. Keep the original pages and components in order.');
    }
    var visibleBlocks = result.blocks;
    result.blocks = metadata.nodes.map(function(node) {
      if (node.hidden && (node.level === 2 || node.level === 3)) {
        return { id: node.id, heading: node.heading, level: node.level, fields: [], body: '' };
      }
      return visibleBlocks.find(function(block) { return block.id === node.id; });
    }).filter(Boolean);
  }
  result.blocks.forEach(function(block) {
    block.body = block.fields.filter(function(field) {
      return block.level !== 5 || ['title', 'term'].indexOf(field.path) === -1;
    }).map(function(field) { return field.value; }).join('\n');
  });
  return result;
}

function parse(buffer, callback) {
  parseBuffer(buffer).then(function(result) { callback(null, result); }, function(error) {
    callback(null, invalid('Could not read the Word document: ' + error.message));
  });
}

module.exports = { generate: generate, parse: parse, acceptTrackedChanges: acceptTrackedChanges,
  readParagraphStyles: readParagraphStyles, readXml: readXml };
