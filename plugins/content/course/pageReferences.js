// LICENCE https://github.com/adaptlearning/adapt_authoring/blob/master/LICENSE

var textFields = new Set([
  'title', 'displayTitle', 'body', 'instruction', 'description',
  'alt', 'ariaLabel', 'attribution', 'longdescription'
]);

function remap(value, pageIds, key) {
  if (typeof value === 'string') {
    if (textFields.has(key)) return value;
    if (Object.prototype.hasOwnProperty.call(pageIds, value)) return String(pageIds[value]);
    var match = /^#\/id\/([^/?#]+)$/.exec(value);
    if (match && Object.prototype.hasOwnProperty.call(pageIds, match[1])) {
      return '#/id/' + String(pageIds[match[1]]);
    }
    return value;
  }
  if (Array.isArray(value)) {
    var array = value.map(function(item) { return remap(item, pageIds, key); });
    return array.some(function(item, index) { return item !== value[index]; }) ? array : value;
  }
  if (!value || Object.prototype.toString.call(value) !== '[object Object]' || value._bsontype) return value;
  var result = Object.create(null), changed = false;
  Object.keys(value).forEach(function(property) {
    result[property] = remap(value[property], pageIds, property);
    if (result[property] !== value[property]) changed = true;
  });
  return changed ? result : value;
}

function changes(data, pageIds) {
  var result = {};
  ['_start', '_extensions', 'properties', 'menuSettings', 'themeSettings'].forEach(function(field) {
    if (!Object.prototype.hasOwnProperty.call(data, field)) return;
    var updated = remap(data[field], pageIds, field);
    if (updated !== data[field]) result[field] = updated;
  });
  return result;
}

module.exports = { changes: changes };
