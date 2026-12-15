// LICENCE https://github.com/adaptlearning/adapt_authoring/blob/master/LICENSE
var documentGenerator = require('./documentGenerator');
var wordFields = require('./wordFields');
var storyboard = require('../storyboard');

function isLearnerField(field) {
  return !wordFields.isExtensionPath(field.path) && !String(field.path).split(/[.[\]]+/).some(function(part) {
    return /^(?:uniqueid|graphicsnotes|developernotes|comments|resourceid)$/i
      .test(part.replace(/^_/, ''));
  });
}

function light(data, db, callback) {
  var nodes = {};
  function visit(items, parents) {
    (items || []).forEach(function(node) {
      var label = node.title || node.displayTitle || node._component || node.type || '';
      var location = parents.concat([label]);
      nodes[String(node._id)] = { node: node, location: location.join(' / ') };
      visit(node.children, location);
    });
  }
  visit(data.contentTree && data.contentTree.children, []);
  documentGenerator.collectDocumentBlocks(data.contentTree, db, function(error, blocks) {
    if (error) return callback(error);
    var fields = [];
    function append(context, values) {
      (values || []).filter(isLearnerField).forEach(function(field) {
        if (typeof field.text !== 'string' || !field.text.trim()) return;
        fields.push(Object.assign({}, context, { field: field.path, text: field.text }));
      });
    }
    append({ location: 'Course', title: data.title || '' }, wordFields.courseFields(data));
    blocks.forEach(function(block) {
      var entry = nodes[String(block.id)];
      if (!entry) return;
      var node = entry.node;
      append({
        nodeId: String(block.id),
        componentId: node.type === 'component' ? String(block.id) : '',
        componentType: node.type === 'component' ? node._component || '' : '',
        uniqueId: (data.pluginSelections && data.pluginSelections.extensions || []).includes('uniqueId') ? node.uniqueId || '' : '',
        title: node.displayTitle || node.title || '',
        location: entry.location
      }, block.fields);
    });
    (data.glossaryItems || []).forEach(function(item) {
      append({ nodeId: item._id || '', title: item.term || '', location: 'Glossary', skipAcronymCheck: true },
        wordFields.fixedFields(item, 'term', 'description'));
    });
    (data.resourceItems || []).forEach(function(item) {
      append({ nodeId: item._id || '', title: item.title || '', location: 'Resources', skipAcronymCheck: true },
        wordFields.fixedFields(item, 'title', 'description'));
    });
    var help = data.helpContent || {};
    if (help.popup) append({ title: help.popup.title || '', location: 'Help / Popup' },
      wordFields.fixedFields(help.popup, 'title', 'body'));
    (help.items || []).forEach(function(item) {
      append({ nodeId: item._id || '', title: item.title || '', location: 'Help' },
        wordFields.fixedFields(item, 'title', 'body'));
    });
    callback(null, fields);
  }, { word: true, reviewLayout: true, configuredFields: true });
}

function full(course, db, schemaDb, schemas) {
  return storyboard.buildCheck(course, db, schemaDb, schemas).then(function(result) {
    var fields = [], byId = {};
    result.blocks.forEach(function(block) {
      if (block.checkContext) byId[block.id] = block;
    });
    function location(block) {
      var names = [], current = block, seen = new Set();
      while (current && !seen.has(current.id)) {
        seen.add(current.id);
        names.unshift(current.checkContext && (current.checkContext.title || current.heading) || current.heading || '');
        current = current.checkContext && byId[current.checkContext.parentId];
      }
      return names.filter(Boolean).join(' / ');
    }
    function ancestors(block) {
      var ids = [], seen = new Set([block.id]);
      var current = block.checkContext && byId[block.checkContext.parentId];
      while (current && !seen.has(current.id)) {
        seen.add(current.id);
        ids.push(current.id);
        current = current.checkContext && byId[current.checkContext.parentId];
      }
      return ids;
    }
    wordFields.courseFields(course).forEach(function(field) {
      if (field.text && field.text.trim()) fields.push({ field: field.path, text: field.text,
        title: course.title || '', location: 'Course' });
    });
    result.blocks.forEach(function(block) {
      var context = block.checkContext || {};
      (block.fields || []).filter(isLearnerField).forEach(function(field) {
        if (typeof field.text !== 'string' || !field.text.trim()) return;
        fields.push({ nodeId: block.id, componentId: context.componentId ? block.id : '',
          componentType: context.componentId || '', uniqueId: context.uniqueId || '',
          ancestorIds: ancestors(block), title: context.title || '', location: location(block),
          skipAcronymCheck: context.skipAcronymCheck, field: field.path, text: field.text });
      });
    });
    return fields;
  });
}

module.exports = { light: light, full: full, isLearnerField: isLearnerField };
