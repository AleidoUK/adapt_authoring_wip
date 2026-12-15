var wordcount = require('./lightcoursewordcount');
var wordFields = require('./lightcourse/wordFields');
var wordImages = require('./lightcourse/wordImages');
var wordDocument = require('./lightcourse/wordDocument');
var wordContent = require('./lightcourse/wordContent');
var readDocument = require('./lightcourse/readDocument');
var wordTemplate = require('./lightcourse/wordTemplate');
var documentGenerator = require('./lightcourse/documentGenerator');

function retrieve(db, type, query, options) {
  return new Promise(function(resolve, reject) {
    db.retrieve(type, query, Object.assign({ jsonOnly: true }, options), function(error, records) {
      if (error) reject(error); else resolve(records);
    });
  });
}

function copy(value) { return JSON.parse(JSON.stringify(value)); }

function isHeroPath(path) {
  return /(?:^|\.)_hero(?:\.|$)/.test(path);
}

function enabledExtensions(config) {
  return Object.values(config._enabledExtensions || {}).map(function(plugin) {
    return typeof plugin === 'string' ? plugin : plugin.targetAttribute;
  });
}

function schemaFor(type, node, baseSchemas, plugins, config) {
  if (!baseSchemas[type]) throw new Error('The storyboard schema is unavailable for ' + type + '.');
  var schema = copy(baseSchemas[type]);
  if (type === 'component') {
    var component = plugins.componenttype.find(function(plugin) { return plugin.component === node._component; });
    if (!component) throw new Error('The component schema is unavailable for ' + node._component + '.');
    Object.assign(schema.properties, copy(component.properties || {}));
    Object.assign(schema.properties, schema.properties.properties && schema.properties.properties.properties);
    delete schema.properties.properties;
  }
  var enabled = enabledExtensions(config);
  [
    { type: 'extensiontype', property: '_extensions', name: 'extension' },
    { type: 'menutype', property: 'menuSettings', name: 'menu' },
    { type: 'themetype', property: 'themeSettings', name: 'theme' }
  ].forEach(function(source) {
    plugins[source.type].forEach(function(plugin) {
      var selected = source.type === 'extensiontype' ? enabled.includes(plugin.targetAttribute || '_' + plugin.extension) :
        plugin.name === config['_' + source.name];
      if (!selected) return;
      var locations = plugin.properties && plugin.properties.pluginLocations;
      var properties = locations && locations.properties || {};
      var location = Object.assign({}, properties[type] && properties[type].properties,
        type === 'component' && properties[node._component] && properties[node._component].properties);
      if (Object.keys(location).length) {
        var target = schema.properties[source.property] || { type: 'object', properties: {} };
        target.properties = Object.assign({}, target.properties, copy(location));
        schema.properties[source.property] = target;
      }
    });
  });
  return schema;
}

async function build(course, db, schemaDb, baseSchemas, reading, audio, checking) {
  var types = ['contentobject', 'article', 'block', 'component', 'config'];
  var pluginTypes = ['componenttype', 'extensiontype', 'menutype', 'themetype'];
  var results = await Promise.all(types.map(function(type) {
    return retrieve(db, type, { _courseId: course._id }, { operators: { sort: { _sortOrder: 1 } } });
  }).concat(pluginTypes.map(function(type) { return retrieve(schemaDb, type, {}); }), [
    retrieve(db, 'asset', {}, { fields: '_id filename path repository mimeType' })
  ]));
  var content = {}, plugins = {};
  types.forEach(function(type, index) { content[type] = results[index]; });
  pluginTypes.forEach(function(type, index) { plugins[type] = results[types.length + index]; });
  if (content.config.length !== 1) throw new Error('The storyboard requires a unique course configuration.');
  var config = content.config[0], blocks = [], seen = new Set(), heroAssetIncluded = false;
  if (audio && !enabledExtensions(config).includes('_audio')) {
    var error = new Error('The audio extension is not enabled for this course.');
    error.statusCode = 400;
    throw error;
  }
  function add(type, stored, level, heading) {
    var node = Object.assign({}, stored, type === 'component' ? stored.properties : {});
    var schema = schemaFor(type, node, baseSchemas, plugins, config);
    if (type === 'component') delete schema.properties._extensions;
    var component = type === 'component' || reading ? wordContent.component(schema, node) : null;
    var uniqueId = node.uniqueId || node._extensions && node._extensions._uniqueId && node._extensions._uniqueId._id;
    node.uniqueId = uniqueId || '';
    var fields = component ? component.fields :
      wordcount.walkTranslatableFields(schema, node).map(function(field) {
      return wordFields.field(field.path, field.text, /(?:^|\.)(?:body|instruction|pageBody)$/.test(field.path));
    });
    if (!reading && type === 'contentobject' && node._type === 'page') {
      fields = fields.filter(function(field) { return !['title', 'linkText'].includes(field.path); });
    }
    if (reading && !checking && ['article', 'block'].includes(type)) {
      fields = fields.filter(function(field) { return !['title', 'displayTitle'].includes(field.path); });
    }
    fields = fields.filter(function(field) {
      return !wordFields.isExtensionPath(field.path) && !isHeroPath(field.path);
    });
    if (type !== 'component' && uniqueId) fields.unshift(wordFields.field('uniqueId', uniqueId, false));
    var summaryWordCount = type === 'contentobject' ?
      wordTemplate.countSummaryFields(wordcount.walkTranslatableFields(schema, wordContent.activeContent(schema, node, true))
        .filter(function(field) {
          return !wordFields.isExtensionPath(field.path) && !isHeroPath(field.path) &&
            !['uniqueId', 'graphicsNotes', 'developerNotes'].includes(field.path);
        })) : undefined;
    var images = (component ? component.images : wordImages.componentImages(schema, node)).filter(function(image) {
      if (!isHeroPath(image.path)) return true;
      if (heroAssetIncluded) return false;
      heroAssetIncluded = true;
      image.hero = true;
      return true;
    });
    var block = { id: String(node._id), level: level, heading: heading, fields: fields,
      summaryType: type === 'contentobject' ? node._type : undefined,
      summaryTitle: type === 'contentobject' ?
        (wordFields.plainText(node.displayTitle).trim() ? node.displayTitle : node.title) : undefined,
      summaryWordCount: summaryWordCount,
      readLevel: reading ? (type === 'component' ? 2 : level) : undefined,
      layout: type === 'component' ? node._layout || 'full' : undefined,
      screenGroup: type === 'component' ? String(node._parentId) : undefined,
      headingLevel: type === 'component' ? 2 : level,
      wordCount: component ? component.wordCount : undefined,
      images: images, audio: audio && type === 'component' ? documentGenerator.audioScriptData(node) : undefined };
    if (checking) block.checkContext = {
      parentId: node._parentId ? String(node._parentId) : '',
      componentId: type === 'component' ? node._component || '' : '',
      uniqueId: enabledExtensions(config).includes('_uniqueId') ? uniqueId || '' : '',
      title: node.displayTitle || node.title || '',
      type: type
    };
    blocks.push(block);
  }
  function fieldsFor(node, paths) {
    return paths.filter(function(path) { return typeof node[path] === 'string'; }).map(function(path) {
      return wordFields.field(path, node[path], false);
    });
  }
  if (!reading) blocks.push({ id: String(course._id), level: 1, heading: 'Course content',
    fields: fieldsFor(course, ['title', 'displayTitle']) });
  function addExtension(attribute, heading, itemsPath, titlePath) {
    var extension = course._extensions && course._extensions[attribute];
    if (!enabledExtensions(config).includes(attribute) || !extension || extension._isEnabled === false) return;
    var summaryExtension = extension;
    if (reading || ['_resources', '_glossary'].includes(attribute)) {
      var courseSchema = schemaFor('course', course, baseSchemas, plugins, config);
      var schemas = courseSchema.properties._extensions && courseSchema.properties._extensions.properties || {};
      summaryExtension = wordContent.activeContent(schemas[attribute], extension);
      if (reading) {
        extension = summaryExtension;
        if (!extension) return;
      }
    }
    var id = String(course._id) + ':' + attribute;
    var fields = ['_resources', '_glossary'].includes(attribute) ? [] :
      fieldsFor(extension, ['title', 'displayTitle', 'description', 'body', 'instruction']);
    if (reading && attribute === '_help') {
      var hasText = function(items) {
        return items.some(function(field) { return wordFields.plainText(field.text).trim().length > 0; });
      };
      var popupFields = extension._popup && extension._popup._isEnabled !== false ?
        wordFields.fixedFields(extension._popup, 'title', 'body') : [];
      var hasItems = (extension[itemsPath] || []).some(function(item) {
        return item && item._isEnabled !== false &&
          (wordFields.plainText(item.title).trim() || wordFields.plainText(item.body).trim() ||
            item._graphic && item._graphic.src);
      });
      if (!hasText(fields) && !hasText(popupFields) && !hasItems) return;
    }
    var extensionBlock = { id: id, level: 1, heading: heading, fields: fields,
      pageBreakBefore: ['_resources', '_glossary'].includes(attribute) };
    if (checking) extensionBlock.checkContext = {
      title: heading, skipAcronymCheck: ['_resources', '_glossary'].includes(attribute)
    };
    blocks.push(extensionBlock);
    if (reading && attribute === '_help' && extension._popup && extension._popup._isEnabled !== false) {
      var popup = { id: id + ':popup', level: 5, readLevel: 2,
        fields: wordFields.fixedFields(extension._popup, 'title', 'body') };
      if (checking) popup.checkContext = { parentId: id, title: extension._popup.title || 'Popup' };
      blocks.push(popup);
    }
    (extension[itemsPath] || []).forEach(function(item, index) {
      if (reading && (!item || item._isEnabled === false)) return;
      var fields = attribute === '_resources' ? wordFields.resourceFields(item) :
        wordFields.fixedFields(item, titlePath, attribute === '_help' ? 'body' : 'description');
      if (attribute === '_resources' && !checking) fields = fields.concat(fieldsFor(item, ['filename', '_link']));
      var itemBlock = { id: id + ':' + index, level: 5, readLevel: reading ? 2 : undefined,
        summaryCategory: ['_resources', '_glossary'].includes(attribute) && summaryExtension &&
          (summaryExtension[itemsPath] || [])[index] && (summaryExtension[itemsPath] || [])[index]._isEnabled !== false ?
          attribute.slice(1) : undefined,
        readTitlePath: attribute === '_glossary' ? 'term' : undefined,
        headingLevel: ['_resources', '_glossary'].includes(attribute) ? 3 : 2,
        heading: wordFields.plainText(item[titlePath]),
        fields: fields, images: item._graphic && item._graphic.src ? [{
          path: '_graphic.src', src: item._graphic.src, alt: item._graphic.alt || ''
        }] : [] };
      if (checking) itemBlock.checkContext = {
        parentId: id, title: item[titlePath] || '',
        skipAcronymCheck: ['_resources', '_glossary'].includes(attribute)
      };
      blocks.push(itemBlock);
    });
  }
  if (!reading) {
    addExtension('_resources', 'Resources', '_resourcesItems', 'title');
    addExtension('_glossary', 'Glossary', '_glossaryItems', 'term');
  }
  function children(type, parentId, level, position) {
    var nodes = content[type].filter(function(node) { return String(node._parentId) === String(parentId); })
      .sort(function(a, b) { return (a._sortOrder || 0) - (b._sortOrder || 0); });
    nodes.forEach(function(node, index) {
      var id = String(node._id);
      if (seen.has(id)) throw new Error('The course contains duplicate or cyclic storyboard elements.');
      seen.add(id);
      var location = position ? position + '.' + (index + 1) : String(index + 1);
      if (type === 'contentobject') {
        var label = node._type === 'menu' ? 'Menu' : 'Page';
        var heading = !reading && label === 'Page' && node.displayTitle && wordFields.plainText(node.displayTitle).trim() ?
          wordFields.plainText(node.displayTitle) : label + ' ' + location;
        add(type, node, level, heading);
      } else if (type === 'component') {
        var component = plugins.componenttype.find(function(plugin) { return plugin.component === node._component; });
        var heading = component && component.displayName || node._component.replace(/^./, function(letter) { return letter.toUpperCase(); });
        add(type, node, level, heading);
      } else if (reading) {
        add(type, node, level, type);
      }
      if (type === 'contentobject') {
        children('contentobject', id, 1, location);
        children('article', id, 2, location);
      } else if (type === 'article') children('block', id, 3, location);
      else if (type === 'block') children('component', id, 4, location);
    });
  }
  children('contentobject', course._id, 1, '');
  if (reading) {
    addExtension('_glossary', 'Glossary', '_glossaryItems', 'term');
    addExtension('_resources', 'Resources', '_resourcesItems', 'title');
    addExtension('_help', 'Help', '_items', 'title');
  }
  var total = types.slice(0, 4).reduce(function(count, type) { return count + content[type].length; }, 0);
  if (seen.size !== total) throw new Error('Some course elements are detached from the course structure. Repair them before exporting the storyboard.');
  var data = { title: wordFields.plainText(reading && course.displayTitle || course.title),
    body: reading ? course.body : undefined, tags: course.tags, storyboard: true,
    summaryCourseWords: wordTemplate.countSummaryFields(fieldsFor(course, ['title', 'displayTitle', 'description', 'body'])),
    imageAssets: results[results.length - 1] };
  data.totalWordCount = wordTemplate.summaryTotal(wordTemplate.summaryRows(blocks, data));
  return { data: data, blocks: blocks };
}

function generate(course, db, schemaDb, baseSchemas, callback) {
  build(course, db, schemaDb, baseSchemas).then(function(result) {
    wordDocument.generate(result.data, result.blocks, callback, db);
  }, callback);
}

function generateRead(course, db, schemaDb, baseSchemas, callback, options) {
  build(course, db, schemaDb, baseSchemas, true).then(function(result) {
    return readDocument.build(result.data, result.blocks, db, options || {});
  }).then(function(content) { callback(null, content); }, callback);
}

function generateReadDocx(course, db, schemaDb, baseSchemas, callback, options) {
  generateRead(course, db, schemaDb, baseSchemas, function(error, content) {
    if (error) return callback(error);
    readDocument.generateDocx(content).then(function(buffer) { callback(null, buffer); }, callback);
  }, Object.assign({}, options, { summary: true }));
}

function generateAudioScriptDocx(course, db, schemaDb, baseSchemas, callback) {
  build(course, db, schemaDb, baseSchemas, true, true).then(function(result) {
    var blocks = result.blocks.filter(function(block) {
      return block.level === 4 || block.level === 1 && block.summaryType;
    });
    documentGenerator.renderAudioScriptDocx(result.data, blocks, callback);
  }, callback);
}

module.exports = { generate: generate, generateRead: generateRead, generateReadDocx: generateReadDocx,
  generateAudioScriptDocx: generateAudioScriptDocx,
  buildCheck: function(course, db, schemaDb, baseSchemas) {
    return build(course, db, schemaDb, baseSchemas, true, false, true);
  } };
