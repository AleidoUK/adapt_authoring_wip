// LICENCE https://github.com/adaptlearning/adapt_authoring/blob/master/LICENSE
/**
 * Document export generator for the Light Course Editor (Markdown and .docx), per
 * docs/LIGHT_COURSE_PHASE5_WORDCOUNTS_EXPORTS.md. No existing reusable "build a document from a
 * course" utility was found - plugins/output/adapt/export.js's ZIP-building pipeline is the
 * closest architectural relative (build to a temp location, then package/stream) but produces
 * framework-runnable output, not a reviewable document, so this is new.
 *
 * Stable node ID embedding (resolved product decision, see the main plan/Phase 5 doc):
 *   - Markdown: an invisible `<!-- lcid:<nodeId> -->` HTML comment on its own line directly above
 *     each heading.
 *   - .docx: a named Word bookmark (`lcid_<nodeId>`) wrapping each heading's text run.
 *
 * Reuses lib/lightcoursewordcount.js's component-schema resolution and translatable-field
 * walking rather than re-implementing schema handling a third time.
 */

var async = require('async');
var docx = require('docx');
var unzipper = require('unzipper');
var XMLParser = require('fast-xml-parser').XMLParser;
var wordcount = require('../lightcoursewordcount');
var wordFields = require('./wordFields');
var wordDocument = require('./wordDocument');
var wordImages = require('./wordImages');
var wordContent = require('./wordContent');
var readDocument = require('./readDocument');
var componentLayout = require('../../frontend/src/modules/lightCourseEditor/componentLayout');
var wordTemplate = require('./wordTemplate');

var LEVEL_LABELS = { submenu: 'Submenu', page: 'Page', article: 'Article', block: 'Block' };

/**
 * Walks a contentTree (`{ children: [] }`, per lib/lightcourse/validation.js) into a flat,
 * ordered list of document blocks: `{ id, level (1-4), heading, bodyParagraphs: [string] }`.
 * Structural nodes (page/article/block) get a positional label ("Page 1", "Article 1.1" etc.);
 * component nodes get their translatable field values resolved against the installed component's
 * real schema.
 *
 * @param {object} contentTree
 * @param {object} db - a connected database handle (for component schema resolution)
 * @param {function} callback - function(error, blocks)
 */
function audioScriptData(node) {
  var audio = node && node._extensions && node._extensions._audio || {};
  var itemAudio = audio._componentItems && audio._componentItems._items;
  var items = Array.isArray(node._items) ? node._items : [];
  itemAudio = Array.isArray(itemAudio) ? itemAudio : [];
  return {
    transcript: typeof audio.transcript === 'string' ? audio.transcript : '',
    items: Array.from({ length: Math.max(items.length, itemAudio.length) }, function(_, index) {
      var item = items[index] || {};
      var itemTranscript = itemAudio[index] && itemAudio[index].transcript;
      return {
        title: typeof item.displayTitle === 'string' && wordFields.plainText(item.displayTitle).trim() ?
          item.displayTitle : typeof item.title === 'string' ? item.title : '',
        transcript: typeof itemTranscript === 'string' ? itemTranscript : ''
      };
    })
  };
}

function audioTranscriptWordCount(audio) {
  if (!audio) return 0;
  return wordcount.countWords(audio.transcript) + (audio.items || []).reduce(function(total, item) {
    return total + wordcount.countWords(item.transcript);
  }, 0);
}

function collectDocumentBlocks(contentTree, db, callback, options) {
  options = options || {};
  var blocks = [];
  var schemaCache = {};

  function walkComponent(node, position, next, layout, inSubmenu, screenGroup) {
    var heading = node._component + (node.title ? ': ' + node.title : '');
    if (!node._component) {
      var emptyBlock = { id: node._id, level: 4, layout: layout, screenGroup: screenGroup, comments: node._comments,
        heading: options.word ? 'Component' : heading || 'Component', bodyParagraphs: [],
        audio: audioScriptData(node) };
      if (inSubmenu) {
        if (options.word) { emptyBlock.headingLevel = 3; emptyBlock.readLevel = 3; }
        else emptyBlock.level = 5;
      }
      if (options.word) {
        emptyBlock.fields = wordFields.structuralFields(node, options);
        emptyBlock.wordCount = 0;
        emptyBlock.images = wordImages.componentImages({}, node, true);
        if (options.configuredFields) Object.assign(emptyBlock, wordContent.component(null, node, true));
      }
      blocks.push(emptyBlock);
      return next();
    }
    function withSchema(schema, displayName) {
      var configured = options.word && options.configuredFields ? wordContent.component(schema, node, true) : null;
      var fields = configured ? configured.fields :
        options.word ? wordFields.componentFields(schema, node, options) : wordcount.walkTranslatableFields(schema, node);
      fields = fields.filter(function(field) { return !wordFields.isExtensionPath(field.path); });
      var block = {
        id: node._id,
        level: 4,
        comments: node._comments,
        layout: layout,
        screenGroup: screenGroup,
        audio: audioScriptData(node),
        heading: options.reviewLayout ? displayName || node._component.replace(/^./, function(letter) {
          return letter.toUpperCase();
        }) : heading,
        bodyParagraphs: fields.map(function (f) { return f.text; })
      };
      if (inSubmenu) {
        if (options.word) { block.headingLevel = 3; block.readLevel = 3; }
        else block.level = 5;
      }
      if (options.word) {
        block.fields = fields;
        block.wordCount = wordcount.countNodeWords(node, schema);
        block.images = wordImages.componentImages(schema, node, true);
        if (configured) Object.assign(block, configured);
      }
      blocks.push(block);
      next();
    }
    if (schemaCache[node._component]) {
      return withSchema(schemaCache[node._component].schema, schemaCache[node._component].displayName);
    }
    wordcount.resolveComponentSchema(node._component, db, function (err, schema, displayName) {
      if (err) {
        return next(err);
      }
      schemaCache[node._component] = { schema: schema, displayName: displayName };
      withSchema(schema, displayName);
    });
  }

  var LEVEL_NUMBERS = { submenu: 1, page: 1, article: 2, block: 3 };

  function walkStructural(node, type, position, next, inSubmenu) {
    var block = { id: node._id, level: LEVEL_NUMBERS[type] + (inSubmenu && !options.word ? 1 : 0),
      summaryType: type,
      summaryTitle: node.title,
      pageBreakBefore: type === 'page' || type === 'submenu',
      heading: options.reviewLayout && type === 'page' ? (options.sectionLabel || 'Section') + ' ' + position :
        LEVEL_LABELS[type] + ' ' + position + (options.word && node.title ? ': ' + node.title : ''),
      bodyParagraphs: [] };
    if (inSubmenu && options.word && type === 'page') {
      block.headingLevel = 2;
      block.readLevel = 2;
    }
    if (options.word) {
      block.fields = wordFields.structuralFields(node);
      if (type === 'page' || type === 'submenu') {
        block.summaryWordCount = wordTemplate.countSummaryFields(['title', 'displayTitle', 'body', 'instruction']
          .map(function(path) { return { path: path, text: node[path] }; }));
      }
      if (options.configuredFields) Object.assign(block, wordContent.withValues(block.fields));
    }
    blocks.push(block);
    var layouts = type === 'block' ? componentLayout.effective(node.children || []) : [];
    async.eachOfSeries(node.children || [], function (child, index, childNext) {
      var childPosition = position + '.' + (index + 1);
      if (type === 'block') {
        return walkComponent(child, childPosition, childNext, layouts[index], inSubmenu, node._id);
      }
      var childType = type === 'submenu' ? 'page' : type === 'page' ? 'article' : 'block';
      walkStructural(child, childType, childPosition, childNext, inSubmenu || type === 'submenu');
    }, next);
  }

  async.eachOfSeries((contentTree && contentTree.children) || [], function (node, index, next) {
    walkStructural(node, node.type === 'submenu' ? 'submenu' : 'page', String(index + 1), next);
  }, function (err) {
    callback(err, blocks);
  });
}

function markdownComment(id) {
  return '<!-- lcid:' + id + ' -->';
}

/**
 * Flattens glossaryItems/resourceItems/helpContent into the single ordered list of "item blocks"
 * generateMarkdown()/generateDocx() each render as their own Glossary/Resources/Help sections -
 * same order (glossary, then resources, then the help popup, then help items) both generators
 * already use. Exposed so the Phase 6 document-import validator can build the exact same
 * "expected block IDs, in order" list the export produced, without a second hand-maintained copy
 * of this ordering ever drifting out of sync with it.
 *
 * @param {object} data - { glossaryItems, resourceItems, helpContent }
 * @return {Array<{id: string, heading: string, body: string}>}
 */
function collectFixedItemBlocks(data) {
  var blocks = [];
  (data.glossaryItems || []).forEach(function (item) {
    blocks.push({ id: item._id, heading: item.term, body: item.description || '' });
  });
  (data.resourceItems || []).forEach(function (item) {
    blocks.push({ id: item._id, heading: item.title, body: item.description || '' });
  });
  if (data.helpContent) {
    if (data.helpContent.popup && data.helpContent.popup.title) {
      blocks.push({ id: 'help-popup', heading: data.helpContent.popup.title, body: data.helpContent.popup.body || '' });
    }
    (data.helpContent.items || []).forEach(function (item) {
      blocks.push({ id: item._id, heading: item.title, body: item.body || '' });
    });
  }
  return blocks;
}

/**
 * @param {object} data - { contentTree, headerData, glossaryItems, resourceItems, helpContent,
 *   title, versionNumber, isDraft }
 * @param {object} db
 * @param {function} callback - function(error, markdownString)
 */
function generateMarkdown(data, db, callback) {
  collectDocumentBlocks(data.contentTree, db, function (err, blocks) {
    if (err) {
      return callback(err);
    }
    var lines = [];
    lines.push('# ' + (data.title || 'Untitled light course'));
    lines.push('');
    lines.push('**Version:** ' + (data.isDraft ? 'Draft (unpublished)' : (data.versionNumber || '')));
    if (data.headerData && data.headerData.reviewingInstructions) {
      lines.push('');
      lines.push('**Instructions for reviewing this document:** ' + data.headerData.reviewingInstructions);
    }
    lines.push('');

    blocks.forEach(function (block) {
      lines.push(markdownComment(block.id));
      lines.push(repeatString('#', block.level) + ' ' + block.heading);
      lines.push('');
      block.bodyParagraphs.forEach(function (paragraph) {
        lines.push(paragraph);
        lines.push('');
      });
    });

    if ((data.glossaryItems || []).length) {
      lines.push('## Glossary');
      lines.push('');
      data.glossaryItems.forEach(function (item) {
        lines.push(markdownComment(item._id));
        lines.push('##### ' + item.term);
        lines.push('');
        lines.push(item.description || '');
        lines.push('');
      });
    }

    if ((data.resourceItems || []).length) {
      lines.push('## Resources');
      lines.push('');
      data.resourceItems.forEach(function (item) {
        lines.push(markdownComment(item._id));
        lines.push('##### ' + item.title);
        lines.push('');
        lines.push(item.description || '');
        lines.push('');
      });
    }

    if (data.helpContent && ((data.helpContent.items || []).length || (data.helpContent.popup && data.helpContent.popup.title))) {
      lines.push('## Help');
      lines.push('');
      if (data.helpContent.popup && data.helpContent.popup.title) {
        lines.push(markdownComment('help-popup'));
        lines.push('##### ' + data.helpContent.popup.title);
        lines.push('');
        lines.push(data.helpContent.popup.body || '');
        if (data.helpContent.popup.instruction) {
          lines.push('');
          lines.push(data.helpContent.popup.instruction);
        }
        lines.push('');
      }
      (data.helpContent.items || []).forEach(function (item) {
        lines.push(markdownComment(item._id));
        lines.push('##### ' + item.title);
        lines.push('');
        lines.push(item.body || '');
        lines.push('');
      });
    }

    callback(null, lines.join('\n'));
  });
}

function repeatString(str, count) {
  var out = '';
  for (var i = 0; i < count; i++) {
    out += str;
  }
  return out;
}

/**
 * @param {object} data - same shape as generateMarkdown
 * @param {object} db
 * @param {function} callback - function(error, Buffer)
 */
function generateDocx(data, db, callback) {
  data = Object.assign({}, data, { configuredFields: true });
  collectDocumentBlocks(data.contentTree, db, function (err, blocks) {
    if (err) {
      return callback(err);
    }
    wordDocument.generate(data, blocks, callback, db);
  }, { word: true, reviewLayout: true, configuredFields: true,
    sectionLabel: data.headerData && data.headerData.terminology && data.headerData.terminology.section,
    includeAudio: !!(data.pluginSelections && (data.pluginSelections.extensions || []).includes('audio')) });
}

function countSummary(data, db, callback) {
  collectDocumentBlocks(data.contentTree, db, function(error, blocks) {
    if (error) return callback(error);
    callback(null, {
      total: wordTemplate.summaryTotal(wordTemplate.summaryRows(blocks, data)),
      screens: blocks.filter(function(block) { return block.level === 4; }).length
    });
  }, { word: true, reviewLayout: true, configuredFields: true });
}

/**
 * Parses a Markdown document previously produced by generateMarkdown() back into its ordered
 * `<!-- lcid:ID -->`-keyed blocks, for round-trip/import validation. Per the main plan's "reject,
 * don't guess" rule: a heading with no immediately-preceding ID comment, or a duplicated ID, is
 * reported as a structural error rather than silently assigning/reusing an ID. Full re-import
 * business logic (replacing a draft, creating the next version) is Phase 6's concern - this only
 * extracts the structure/IDs/text so that logic has something reliable to validate against.
 *
 * @param {string} markdownText
 * @return {{ blocks: Array<{id: string, level: number, heading: string, body: string}>, errors: Array<string> }}
 */
function parseMarkdown(markdownText) {
  var lines = (markdownText || '').split('\n');
  var blocks = [];
  var errors = [];
  var seenIds = {};
  var pendingId = null;
  var currentBlock = null;
  var FURNITURE_HEADINGS = ['Glossary', 'Resources', 'Help'];

  lines.forEach(function (line, index) {
    var commentMatch = line.match(/^<!--\s*lcid:(\S+)\s*-->$/);
    if (commentMatch) {
      if (pendingId) {
        errors.push('Line ' + (index + 1) + ': found a new lcid comment before the previous one ("' + pendingId + '") was followed by a heading');
      }
      pendingId = commentMatch[1];
      return;
    }
    var headingMatch = line.match(/^(#{1,6})\s+(.*)$/);
    if (headingMatch) {
      // The document title (first line) and the fixed "Glossary"/"Resources"/"Help" section
      // dividers are document furniture generateMarkdown() always emits without an lcid comment -
      // not an error, but still a heading boundary (so content after them never gets wrongly
      // appended to whatever content block came before).
      var isFurniture = index === 0 || (headingMatch[1].length === 2 && FURNITURE_HEADINGS.indexOf(headingMatch[2]) !== -1);
      if (!pendingId && !isFurniture) {
        errors.push('Line ' + (index + 1) + ': heading "' + headingMatch[2] + '" has no preceding lcid comment - structure cannot be matched to the original course, re-add it rather than guessing');
      } else if (pendingId && seenIds[pendingId]) {
        errors.push('Line ' + (index + 1) + ': duplicate lcid "' + pendingId + '"');
      } else if (pendingId) {
        seenIds[pendingId] = true;
        currentBlock = { id: pendingId, level: headingMatch[1].length, heading: headingMatch[2], body: '' };
        blocks.push(currentBlock);
      } else {
        currentBlock = null; // furniture heading - not tracked as a content block
      }
      pendingId = null;
      return;
    }
    if (currentBlock && line.trim()) {
      currentBlock.body = currentBlock.body ? (currentBlock.body + '\n' + line) : line;
    }
  });

  return { blocks: blocks, errors: errors };
}

var DOCX_FURNITURE_HEADINGS = ['Glossary', 'Resources', 'Help'];
var DOCX_STYLE_LEVELS = { Heading1: 1, Heading2: 2, Heading3: 3, Heading4: 4, Heading5: 5 };

/**
 * Finds the first child element of `nodes` (a fast-xml-parser `preserveOrder` array) with the
 * given tag name - a direct-child lookup, not recursive (OOXML elements like `w:bookmarkStart`
 * are always direct siblings of `w:r` within their parent `w:p`, never nested inside a run).
 */
function findXmlChild(nodes, tagName) {
  return (nodes || []).find(function (node) {
    return Object.prototype.hasOwnProperty.call(node, tagName);
  });
}

/**
 * Recursively concatenates every `#text` leaf under `nodes`, in document order - reconstructs a
 * paragraph's full text across however many runs/bookmarks it's split into, without needing to
 * know the exact run/bookmark nesting shape up front.
 */
function extractXmlText(nodes) {
  var text = '';
  (nodes || []).forEach(function (node) {
    Object.keys(node).forEach(function (key) {
      if (key === ':@') {
        return;
      }
      if (key === '#text') {
        text += node['#text'];
        return;
      }
      text += extractXmlText(node[key]);
    });
  });
  return text;
}

function getXmlAttr(node, attrName) {
  return node && node[':@'] && node[':@'][attrName];
}

function getBookmarkId(paragraphChildren) {
  var bookmark = findXmlChild(paragraphChildren, 'w:bookmarkStart');
  var name = bookmark && getXmlAttr(bookmark, '@_w:name');
  return name ? name.replace(/^lcid_/, '') : null;
}

/**
 * Parses a `.docx` document previously produced by generateDocx() back into the same
 * `{ blocks, errors }` shape parseMarkdown() returns, so Phase 6's import logic can validate
 * either format identically. Reads the raw OOXML (`word/document.xml`) rather than converting to
 * an intermediate text format first, so the named bookmarks (`lcid_<id>`) - invisible in any
 * text-extraction view - remain available to key each block.
 *
 * @param {Buffer} docxBuffer
 * @param {function} callback - function(error, { blocks, errors })
 */
function parseDocx(docxBuffer, callback) {
  wordDocument.parse(docxBuffer, function(error, parsed) {
    if (error || parsed) return callback(error, parsed);
    parseLegacyDocx(docxBuffer, callback);
  });
}

function parseLegacyDocx(docxBuffer, callback) {
  unzipper.Open.buffer(docxBuffer).then(function (directory) {
    var entry = directory.files.find(function (file) { return file.path === 'word/document.xml'; });
    if (!entry) {
      return callback(null, { blocks: [], errors: ['Not a valid .docx file (missing word/document.xml)'] });
    }
    return Promise.all([entry.buffer(), wordDocument.readParagraphStyles(directory)]).then(function (values) {
      var xmlBuffer = values[0];
      var getParagraphStyle = values[1];
      var parser = new XMLParser({ ignoreAttributes: false, preserveOrder: true });
      var parsed;
      try {
        parsed = wordDocument.acceptTrackedChanges(parser.parse(xmlBuffer.toString('utf8')));
      } catch (parseError) {
        return callback(null, { blocks: [], errors: ['Could not parse word/document.xml: ' + parseError.message] });
      }
      var documentNode = findXmlChild(parsed, 'w:document');
      var bodyNode = documentNode && findXmlChild(documentNode['w:document'], 'w:body');
      var paragraphs = (bodyNode && bodyNode['w:body'] || []).filter(function (node) {
        return Object.prototype.hasOwnProperty.call(node, 'w:p');
      });

      var blocks = [];
      var errors = [];
      var seenIds = {};
      var currentBlock = null;

      paragraphs.forEach(function (paragraphNode, index) {
        var children = paragraphNode['w:p'];
        var style = getParagraphStyle(children);
        var text = extractXmlText(children).trim();
        var bookmarkId = getBookmarkId(children);

        if (style === 'Title' || (style === 'Heading1' && !bookmarkId && index === 0)) {
          currentBlock = null; // document title - furniture, no lcid expected
          return;
        }
        var level = DOCX_STYLE_LEVELS[style];
        if (!level) {
          if (currentBlock && text) {
            currentBlock.body = currentBlock.body ? (currentBlock.body + '\n' + text) : text;
          }
          return;
        }
        var isFurniture = level === 2 && !bookmarkId && DOCX_FURNITURE_HEADINGS.indexOf(text) !== -1;
        if (isFurniture) {
          currentBlock = null;
          return;
        }
        if (!bookmarkId) {
          errors.push('Paragraph ' + (index + 1) + ': heading "' + text + '" has no lcid bookmark - structure cannot be matched to the original course, re-add it rather than guessing');
          currentBlock = null;
          return;
        }
        if (seenIds[bookmarkId]) {
          errors.push('Paragraph ' + (index + 1) + ': duplicate lcid "' + bookmarkId + '"');
          currentBlock = null;
          return;
        }
        seenIds[bookmarkId] = true;
        currentBlock = { id: bookmarkId, level: level, heading: text, body: '' };
        blocks.push(currentBlock);
      });

      callback(null, { blocks: blocks, errors: errors });
    });
  }).catch(function (err) {
    callback(null, { blocks: [], errors: ['Could not read .docx file: ' + err.message] });
  });
}

function generateAudioScriptDocx(data, db, callback) {
  collectDocumentBlocks(data.contentTree, db, function(error, blocks) {
    if (error) return callback(error);
    renderAudioScriptDocx(data, blocks, callback);
  }, { word: true, reviewLayout: true, configuredFields: true, includeAudio: true,
    sectionLabel: data.headerData && data.headerData.terminology && data.headerData.terminology.section });
}

function renderAudioScriptDocx(data, blocks, callback) {
    var paragraphs = [];
    var summaryBlocks = blocks.map(function(block) {
      return Object.assign({}, block, {
        wordCount: block.level === 4 ? audioTranscriptWordCount(block.audio) : 0,
        summaryWordCount: block.level === 1 ? 0 : block.summaryWordCount
      });
    });
    var summaryData = Object.assign({}, data, { summaryCourseWords: 0,
      pluginSelections: Object.assign({}, data.pluginSelections, { extensions: [] }) });
    var summaryRows = wordTemplate.summaryRows(summaryBlocks, summaryData);
    function transcriptBox(transcript) {
      var lines = wordFields.plainText(transcript).split('\n').filter(function(line) { return line.trim(); });
      if (!lines.length) return;
      var border = { style: docx.BorderStyle.SINGLE, size: 6, color: wordTemplate.COLORS.stone };
      paragraphs.push(new docx.Table({
        width: { size: 100, type: docx.WidthType.PERCENTAGE },
        rows: [new docx.TableRow({ children: [new docx.TableCell({
          margins: { top: 160, bottom: 160, left: 180, right: 180 },
          borders: { top: border, bottom: border, left: border, right: border },
          shading: { fill: wordTemplate.COLORS.paper },
          children: lines.map(function(line, index) {
            return new docx.Paragraph({
              style: 'LightCourseReadOnly',
              spacing: { after: index === lines.length - 1 ? 0 : 160 },
              children: [new docx.TextRun({ text: line, font: 'Anuphan', size: 20, color: wordTemplate.COLORS.ink })]
            });
          })
        })] })]
      }));
    }
    paragraphs.push(new docx.Paragraph({
      heading: docx.HeadingLevel.HEADING_1,
      spacing: { after: 240 },
      children: [new docx.TextRun({ text: data.title || 'Untitled light course', font: 'Anuphan SemiBold', size: 40,
        bold: false, color: wordTemplate.COLORS.navy })]
    }));
    paragraphs.push(new docx.Paragraph({ style: 'LightCourseReadOnly',
      text: 'Total word count: ' + wordTemplate.summaryTotal(summaryRows) }));
    var inTopic = false;
    blocks.forEach(function(block) {
      if (block.level === 1) {
        var pageTitle = (block.fields || []).find(function(field) { return field.path === 'title'; });
        paragraphs.push(new docx.Paragraph({
          heading: docx.HeadingLevel.HEADING_2,
          pageBreakBefore: inTopic,
          spacing: { before: 240, after: 200 },
          children: [new docx.TextRun({ text: pageTitle ? wordFields.plainText(pageTitle.text) : block.heading || 'Topic',
            font: 'Anuphan SemiBold',
            size: 28, bold: false, color: wordTemplate.COLORS.ink })]
        }));
        inTopic = true;
        return;
      }
      if (block.level !== 4) return;
      var fields = block.fields || [];
      var title = fields.find(function(field) { return field.path === 'title'; });
      var uniqueId = fields.find(function(field) { return field.path === 'uniqueId'; });
      var audio = block.audio;
      paragraphs.push(new docx.Paragraph({
        heading: docx.HeadingLevel.HEADING_3,
        spacing: { before: 400, after: 160 },
        children: [new docx.TextRun({ text: title ? wordFields.plainText(title.text) : block.heading || 'Component',
          font: 'Anuphan SemiBold', size: 24, bold: false, allCaps: true, color: wordTemplate.COLORS.darkGreen })]
      }));
      if (uniqueId && wordFields.plainText(uniqueId.text).trim()) {
        paragraphs.push(new docx.Paragraph({
          style: 'LightCourseReadOnly',
          spacing: { after: 160 },
          children: [new docx.TextRun({ text: 'Unique ID: ' + wordFields.plainText(uniqueId.text),
            font: 'Anuphan', size: 16, color: wordTemplate.COLORS.stone })]
        }));
      }
      paragraphs.push(new docx.Paragraph({
        style: 'LightCourseReadOnly',
        spacing: { after: 160 },
        children: [new docx.TextRun({ text: audioTranscriptWordCount(audio) + ' words',
          font: 'Anuphan', size: 16, color: wordTemplate.COLORS.stone })]
      }));
      if (!audio) return;
      transcriptBox(audio.transcript);
      audio.items.forEach(function(item) {
        var itemTitle = wordFields.plainText(item.title).trim();
        if (!itemTitle && !wordFields.plainText(item.transcript).trim()) return;
        paragraphs.push(new docx.Paragraph({ spacing: { before: 120, after: 120 },
          border: { bottom: { style: docx.BorderStyle.SINGLE, size: 4, color: '999999', space: 1 } },
          children: [new docx.TextRun(' ')] }));
        if (itemTitle) {
          paragraphs.push(new docx.Paragraph({
            heading: docx.HeadingLevel.HEADING_4,
            spacing: { before: 120, after: 160 },
            children: [new docx.TextRun({ text: itemTitle, font: 'Anuphan SemiBold', size: 24,
              bold: false, color: wordTemplate.COLORS.stone })]
          }));
        }
        transcriptBox(item.transcript);
      });
    });
    paragraphs.push.apply(paragraphs, wordTemplate.summary(summaryRows));
    var document = new docx.Document({
      styles: {
        default: {
          document: { run: { font: 'Anuphan', size: 20, color: wordTemplate.COLORS.ink } }
        },
        paragraphStyles: [{
          id: 'LightCourseReadOnly', name: 'Light course read-only instructions',
          basedOn: 'Normal', next: 'Normal',
          run: { font: 'Anuphan', size: 20, color: wordTemplate.COLORS.ink }
        }]
      },
      sections: [{
        properties: { page: { size: { width: 11906, height: 16838 },
          margin: { top: 1440, right: 1440, bottom: 1440, left: 1440 } } },
        footers: { default: wordTemplate.footer(data) },
        children: paragraphs
      }]
    });
    docx.Packer.toBuffer(document).then(function(buffer) { callback(null, buffer); }, callback);
}

function generateRead(data, db, callback, options) {
  collectDocumentBlocks(data.contentTree, db, function(error, blocks) {
    if (error) return callback(error);
    readDocument.build(data, blocks, db, options || {}).then(function(content) {
      callback(null, content);
    }, callback);
  }, { word: true, reviewLayout: true, configuredFields: true });
}

function generateReadDocx(data, db, callback, options) {
  generateRead(data, db, function(error, content) {
    if (error) return callback(error);
    readDocument.generateDocx(content).then(function(buffer) { callback(null, buffer); }, callback);
  }, Object.assign({}, options, { summary: true }));
}

module.exports = {
  audioScriptData: audioScriptData,
  renderAudioScriptDocx: renderAudioScriptDocx,
  generateAudioScriptDocx: generateAudioScriptDocx,
  generateRead: generateRead,
  generateReadDocx: generateReadDocx,
  countSummary: countSummary,
  collectDocumentBlocks: collectDocumentBlocks,
  collectFixedItemBlocks: collectFixedItemBlocks,
  generateMarkdown: generateMarkdown,
  generateDocx: generateDocx,
  parseMarkdown: parseMarkdown,
  parseDocx: parseDocx
};
