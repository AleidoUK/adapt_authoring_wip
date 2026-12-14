var crypto = require('crypto');
var schemaWalker = require('./schemaWalker');
var plainText = require('./lightcourse/wordFields').plainText;

var CONTENT_TYPES = ['contentobject', 'article', 'block', 'component'];
var PLUGIN_TYPES = ['componenttype', 'extensiontype', 'menutype', 'themetype'];

function retrieve(db, type, query) {
  return new Promise(function(resolve, reject) {
    db.retrieve(type, query, { jsonOnly: true }, function(error, records) {
      if (error) return reject(error);
      if (!Array.isArray(records)) return reject(new Error('Invalid ' + type + ' records.'));
      resolve(records);
    });
  });
}

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (!value || typeof value !== 'object') return value;
  return Object.keys(value).sort().reduce(function(result, key) {
    result[key] = canonical(value[key]);
    return result;
  }, Object.create(null));
}

function hash(value) {
  return crypto.createHash('sha256').update(stable(value)).digest('hex');
}

function stable(value) {
  return JSON.stringify(canonical(JSON.parse(JSON.stringify(value))));
}

function compare(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}

function pluginAttribute(plugin, type) {
  return plugin.targetAttribute || '_' + plugin[type];
}

function selectPlugins(config, plugins) {
  var selected = { componenttype: plugins.componenttype.slice(), extensiontype: [], menutype: [], themetype: [] };
  Object.keys(config._enabledExtensions || {}).sort().forEach(function(key) {
    var entry = config._enabledExtensions[key];
    var matches = plugins.extensiontype.filter(function(plugin) {
      if (entry && typeof entry === 'object' && entry._id && plugin._id) return String(plugin._id) === String(entry._id);
      if (entry && typeof entry === 'object' && entry.name) return plugin.name === entry.name;
      var attribute = typeof entry === 'string' ? entry : entry && entry.targetAttribute;
      return attribute ? pluginAttribute(plugin, 'extension') === attribute : plugin.extension === key;
    });
    if (matches.length !== 1) throw new Error('The enabled extension schema is unavailable or ambiguous: ' + key + '.');
    if (!selected.extensiontype.includes(matches[0])) selected.extensiontype.push(matches[0]);
  });
  ['menu', 'theme'].forEach(function(type) {
    var name = config['_' + type];
    if (!name) return;
    var matches = plugins[type + 'type'].filter(function(plugin) { return plugin.name === name; });
    if (matches.length !== 1) throw new Error('The selected ' + type + ' schema is unavailable or ambiguous: ' + name + '.');
    selected[type + 'type'] = matches;
  });
  PLUGIN_TYPES.forEach(function(type) {
    selected[type].sort(function(a, b) { return compare(stable(a), stable(b)); });
  });
  return selected;
}

function addProperties(target, properties, context) {
  Object.keys(properties).forEach(function(key) {
    if (target[key]) throw new Error('Conflicting translation schemas at ' + context + '.' + key + '.');
    target[key] = properties[key];
  });
}

function resolveSchema(type, node, baseSchemas, plugins) {
  var base = baseSchemas[type];
  if (!base || !base.properties) throw new Error('The translation schema is unavailable for ' + type + '.');
  var properties = Object.assign({}, base.properties);
  if (type === 'component') {
    var components = plugins.componenttype.filter(function(plugin) { return plugin.component === node._component; });
    if (components.length !== 1 || !components[0].properties) {
      throw new Error('The component translation schema is unavailable or ambiguous: ' + node._component + '.');
    }
    properties.properties = { type: 'object', properties: components[0].properties };
  }
  [
    { type: 'extension', property: '_extensions' },
    { type: 'menu', property: 'menuSettings' },
    { type: 'theme', property: 'themeSettings' }
  ].forEach(function(source) {
    var target = Object.assign({}, properties[source.property]);
    target.properties = Object.assign({}, target.properties);
    plugins[source.type + 'type'].forEach(function(plugin) {
      if (!plugin.properties && !plugin.globals) {
        throw new Error('The ' + source.type + ' translation schema is unavailable: ' + plugin.name + '.');
      }
      var locations = plugin.properties && plugin.properties.pluginLocations;
      if (!locations) return;
      if (!locations.properties || typeof locations.properties !== 'object') {
        throw new Error('Unsupported plugin locations for ' + plugin.name + '.');
      }
      var combined = {};
      [type].concat(type === 'component' ? [node._component] : []).forEach(function(location) {
        var fragment = locations.properties[location];
        if (!fragment) return;
        fragment = schemaWalker.unwrapPatch(fragment);
        if (fragment && fragment.type === 'object' && Object.keys(fragment).length === 1) return;
        if (!fragment || typeof fragment !== 'object' || !fragment.properties ||
            typeof fragment.properties !== 'object' || Array.isArray(fragment.properties)) {
          throw new Error('Unsupported ' + location + ' schema for ' + plugin.name + '.');
        }
        Object.assign(combined, fragment.properties);
      });
      addProperties(target.properties, combined, type + '.' + source.property);
    });
    properties[source.property] = target;
  });
  if (type === 'course') {
    var globals = Object.assign({}, properties._globals);
    globals.properties = Object.assign({}, globals.properties);
    [
      { type: 'component', key: '_components' },
      { type: 'extension', key: '_extensions' },
      { type: 'menu', key: '_menu' },
      { type: 'theme', key: '_theme' }
    ].forEach(function(source) {
      var group = Object.assign({}, globals.properties[source.key]);
      group.properties = Object.assign({}, group.properties);
      plugins[source.type + 'type'].forEach(function(plugin) {
        if (!plugin.globals) return;
        var name = '_' + plugin[source.type];
        if (!plugin[source.type] || typeof plugin.globals !== 'object' || Array.isArray(plugin.globals)) {
          throw new Error('Unsupported globals schema for ' + plugin.name + '.');
        }
        var existing = group.properties[name];
        var merged = Object.assign({}, existing);
        merged.properties = Object.assign({}, existing && existing.properties, plugin.globals);
        merged.type = 'object';
        group.properties[name] = merged;
      });
      globals.properties[source.key] = group;
    });
    properties._globals = globals;
  }
  return { properties: properties };
}

function collectFields(schema, data, path, emit, warn, root, inspectUnknown, type) {
  if (data === undefined || data === null) return;
  schema = schemaWalker.unwrapPatch(schema);
  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) {
    throw new Error('Unsupported translation schema at ' + JSON.stringify(path) + '.');
  }
  if (schema.allOf || schema.anyOf || schema.oneOf || schema.patternProperties || schema.$ref) {
    throw new Error('Unsupported translation schema construct at ' + JSON.stringify(path) + '.');
  }
  if (data === '' && schema.type === 'object' && schema.default === '') return;
  if (typeof data === 'object' && !Array.isArray(data)) {
    var enabled = data._isEnabled;
    if (enabled === undefined && schema.properties && schema.properties._isEnabled) {
      enabled = schema.properties._isEnabled.default;
    }
    if (!root && (enabled === false || data._isAvailable === false)) return;
  }
  if (schemaWalker.isTranslatable(schema)) {
    if (schema.type !== 'string' || typeof data !== 'string') {
      throw new Error('Invalid translatable field at ' + JSON.stringify(path) + '.');
    }
    if (!schemaWalker.isAssetField(schema) &&
        (plainText(data).trim() || /<[^>]+\b(?:alt|title|aria-label)\s*=/i.test(data))) emit(path, data);
    return;
  }
  if (schema.properties) {
    if (typeof data !== 'object' || Array.isArray(data)) {
      throw new Error('Invalid translation data at ' + JSON.stringify(path) + '.');
    }
    if (inspectUnknown) Object.keys(data).forEach(function(key) {
      if (key !== '_id' && !Object.prototype.hasOwnProperty.call(schema.properties, key)) {
        warn(path.concat(key));
      }
    });
    Object.keys(schema.properties).forEach(function(key) {
      var childPath = path.concat(key);
      var pluginRoot = type === 'component' && childPath.length === 1 && key === 'properties' ||
        childPath.length === 2 && ['_extensions', 'menuSettings', 'themeSettings'].includes(childPath[0]) ||
        childPath.length === 3 && childPath[0] === '_globals' &&
          ['_components', '_extensions', '_menu', '_theme'].includes(childPath[1]);
      collectFields(schema.properties[key], data[key], childPath, emit, warn, false, inspectUnknown || pluginRoot, type);
    });
  } else if (inspectUnknown && typeof data === 'object' && !Array.isArray(data) && Object.keys(data).some(function(key) {
    return key !== '_id';
  })) {
    warn(path);
  }
  if (schema.items) {
    if (!Array.isArray(data) || Array.isArray(schema.items)) {
      throw new Error('Unsupported translation array at ' + JSON.stringify(path) + '.');
    }
    data.forEach(function(item, index) {
      collectFields(schema.items, item, path.concat(index), emit, warn, false, inspectUnknown, type);
    });
  } else if (inspectUnknown && Array.isArray(data) && data.length) {
    warn(path);
  }
}

function checkPluginData(type, node, schema, plugins) {
  if (type === 'component' && node.properties) {
    Object.keys(node.properties).forEach(function(key) {
      if (!Object.prototype.hasOwnProperty.call(schema.properties.properties.properties, key)) {
        throw new Error('The component translation schema is missing the stored property: ' + key + '.');
      }
    });
  }
  var extensions = node._extensions || {};
  plugins.extensiontype.forEach(function(plugin) {
    var key = pluginAttribute(plugin, 'extension');
    var value = extensions[key];
    if (value == null || value._isEnabled === false) return;
    if (!schema.properties._extensions.properties[key]) {
      throw new Error('The extension translation schema is missing for ' + key + ' at ' + type + '.');
    }
  });
  [
    { type: 'menu', property: 'menuSettings' },
    { type: 'theme', property: 'themeSettings' }
  ].forEach(function(source) {
    var values = node[source.property] || {};
    plugins[source.type + 'type'].forEach(function(plugin) {
      var key = pluginAttribute(plugin, source.type);
      if (values[key] != null && values[key]._isEnabled !== false &&
          !schema.properties[source.property].properties[key]) {
        throw new Error('The ' + source.type + ' translation schema is missing for ' + key + ' at ' + type + '.');
      }
    });
  });
  if (type !== 'course' || !node._globals) return;
  [
    { type: 'component', key: '_components' },
    { type: 'extension', key: '_extensions' },
    { type: 'menu', key: '_menu' },
    { type: 'theme', key: '_theme' }
  ].forEach(function(group) {
    var values = node._globals[group.key] || {};
    plugins[group.type + 'type'].forEach(function(plugin) {
      var key = '_' + plugin[group.type];
      if (values[key] != null && !schema.properties._globals.properties[group.key].properties[key]) {
        throw new Error('The plugin globals translation schema is missing for ' + key + '.');
      }
    });
  });
}

function inactiveExtensionGlobals(course, records, plugins) {
  var nodes = [course].concat(records.config);
  CONTENT_TYPES.forEach(function(type) { nodes = nodes.concat(records[type]); });
  var content = JSON.stringify(nodes);
  return new Set(plugins.extensiontype.filter(function(plugin) {
    if (!plugin.extension) return false;
    var globalName = '_' + plugin.extension;
    if (content.includes('_globals._extensions.' + globalName)) return false;
    var key = pluginAttribute(plugin, 'extension');
    var instances = nodes.filter(function(node) {
      return node._extensions && Object.prototype.hasOwnProperty.call(node._extensions, key);
    }).map(function(node) { return node._extensions[key]; });
    return instances.length > 0 && instances.every(function(value) {
      return value && typeof value === 'object' && !Array.isArray(value) &&
        (value._isEnabled === false || value._isAvailable === false);
    });
  }).map(function(plugin) { return '_' + plugin.extension; }));
}

async function build(course, db, schemaDb, baseSchemas) {
  if (!course || !course._id) throw new Error('A saved course is required for translation.');
  var types = CONTENT_TYPES.concat('config');
  var results = await Promise.all(types.map(function(type) {
    return retrieve(db, type, { _courseId: course._id });
  }).concat(PLUGIN_TYPES.map(function(type) { return retrieve(schemaDb, type, {}); })));
  var records = {}, plugins = {};
  types.forEach(function(type, index) { records[type] = results[index]; });
  PLUGIN_TYPES.forEach(function(type, index) { plugins[type] = results[types.length + index]; });
  if (records.config.length !== 1 || !records.config[0]._id) {
    throw new Error('The translation inventory requires a unique saved course configuration.');
  }
  var config = records.config[0];
  if (String(config._id) === String(course._id)) throw new Error('The course contains duplicate content IDs.');
  var sourceLanguage;
  try {
    sourceLanguage = Intl.getCanonicalLocales(config._defaultLanguage || '')[0];
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    throw new Error('The course source language is invalid.');
  }
  if (!sourceLanguage) throw new Error('The course source language is missing.');
  var selected = selectPlugins(config, plugins);
  var inactiveGlobals = inactiveExtensionGlobals(course, records, selected);
  var ids = new Set([String(course._id), String(config._id)]);
  var children = {};
  CONTENT_TYPES.forEach(function(type) {
    children[type] = {};
    records[type].forEach(function(node) {
      if (!node._id || ids.has(String(node._id))) throw new Error('The course contains missing or duplicate content IDs.');
      ids.add(String(node._id));
      var parent = String(node._parentId);
      if (!children[type][parent]) children[type][parent] = [];
      children[type][parent].push(node);
    });
    Object.keys(children[type]).forEach(function(parent) {
      children[type][parent].sort(function(a, b) {
        return (a._sortOrder || 0) - (b._sortOrder || 0) ||
          compare(String(a._id), String(b._id));
      });
    });
  });
  var fields = [], inactiveExtensionFields = [], warnings = [], seen = new Set();
  function add(type, node, location) {
    var schema = resolveSchema(type, node, baseSchemas, selected);
    checkPluginData(type, node, schema, selected);
    collectFields(schema, node, [], function(path, value) {
      var field = { id: hash([String(course._id), type, String(node._id), path]),
        recordType: type, recordId: String(node._id), location: location, path: path, value: value };
      fields.push(field);
      if (type === 'course' && path[0] === '_globals' && path[1] === '_extensions' &&
          inactiveGlobals.has(path[2])) inactiveExtensionFields.push(field.id);
    }, function(path) {
      if (type === 'course' && path[0] === '_globals' && path[1] === '_extensions' &&
          inactiveGlobals.has(path[2])) return;
      warnings.push({ code: 'unmapped-plugin-data', recordType: type, recordId: String(node._id), path: path });
    }, true, false, type);
  }
  add('course', course, []);
  add('config', config, []);
  function visit(type, parent, location, disabled) {
    (children[type][parent] || []).forEach(function(node) {
      var id = String(node._id);
      if (seen.has(id)) throw new Error('The course contains duplicate or cyclic content.');
      seen.add(id);
      var path = location.concat({ type: type, id: id });
      var inactive = disabled || node._isAvailable === false || node._isEnabled === false;
      if (!inactive) add(type, node, path);
      if (type === 'contentobject') {
        visit('contentobject', id, path, inactive);
        visit('article', id, path, inactive);
      } else if (type === 'article') visit('block', id, path, inactive);
      else if (type === 'block') visit('component', id, path, inactive);
    });
  }
  visit('contentobject', String(course._id), [], false);
  if (seen.size !== ids.size - 2) throw new Error('Some course elements are detached from the course structure.');
  return { version: 1, courseId: String(course._id), sourceLanguage: sourceLanguage, snapshot: hash({
    course: course, config: config, records: CONTENT_TYPES.map(function(type) {
      return records[type].slice().sort(function(a, b) { return compare(String(a._id), String(b._id)); });
    }), schemas: baseSchemas, plugins: selected
  }), fields: fields, warnings: warnings, inactiveExtensionFields: inactiveExtensionFields };
}

module.exports = { build: build };
