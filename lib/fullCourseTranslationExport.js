var isStandaloneProtected = require('./fullCourseTranslationImport').isStandaloneProtected;

function csvCell(value) {
  return '"' + String(value).replace(/"/g, '""') + '"';
}

function csv(inventory) {
  var headers = ['version', 'course_id', 'snapshot', 'source_language', 'id', 'record_type',
    'record_id', 'location', 'path', 'source_escaped', 'source', 'target'];
  var rows = [headers];
  inventory.fields.forEach(function(field) {
    var escaped = /^[\t\r\n]/.test(field.value) || /^\s*[=+\-@]/.test(field.value);
    rows.push([inventory.version, inventory.courseId, inventory.snapshot, inventory.sourceLanguage,
      field.id, field.recordType, field.recordId, JSON.stringify(field.location), JSON.stringify(field.path),
      escaped ? '1' : '0', (escaped ? "'" : '') + field.value, '']);
  });
  return '\uFEFF' + rows.map(function(row) { return row.map(csvCell).join(','); }).join('\r\n') + '\r\n';
}

function xml(value) {
  value = String(value);
  for (var character of value) {
    var code = character.codePointAt(0);
    if (!(code === 9 || code === 10 || code === 13 || code >= 32 && code <= 0xD7FF ||
        code >= 0xE000 && code <= 0xFFFD || code >= 0x10000 && code <= 0x10FFFF)) {
      throw new Error('The course contains a character that XLIFF 1.2 cannot represent.');
    }
  }
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&apos;').replace(/\r/g, '&#13;');
}

function xliff(inventory) {
  var units = inventory.fields.map(function(field) {
    return '    <trans-unit id="' + xml(field.id) + '" xml:space="preserve">\n' +
      '      <source>' + xml(field.value) + '</source>\n' +
      '      <target state="new"></target>\n' +
      '      <context-group purpose="location">\n' +
      '        <context context-type="x-record-type">' + xml(field.recordType) + '</context>\n' +
      '        <context context-type="x-record-id">' + xml(field.recordId) + '</context>\n' +
      '        <context context-type="x-location">' + xml(JSON.stringify(field.location)) + '</context>\n' +
      '        <context context-type="x-path">' + xml(JSON.stringify(field.path)) + '</context>\n' +
      '      </context-group>\n' +
      '    </trans-unit>';
  }).join('\n');
  return '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<xliff xmlns="urn:oasis:names:tc:xliff:document:1.2" version="1.2">\n' +
    '  <file original="' + xml(inventory.courseId) + '" source-language="' + xml(inventory.sourceLanguage) +
    '" datatype="plaintext">\n' +
    '    <header><note from="adapt-translation-version">' + xml(inventory.version) + '</note>' +
    '<note from="adapt-translation-snapshot">' + xml(inventory.snapshot) + '</note></header>\n' +
    '    <body>\n' + units + '\n    </body>\n  </file>\n</xliff>\n';
}

function generate(inventory, format, options) {
  if (!inventory || !Array.isArray(inventory.fields) || !Array.isArray(inventory.warnings) ||
      !inventory.courseId || !inventory.snapshot || !inventory.sourceLanguage) {
    throw new Error('The translation inventory is incomplete.');
  }
  if (inventory.warnings.length) {
    var details = inventory.warnings.slice(0, 3).map(function(warning) {
      return warning.recordType + ' ' + warning.recordId + ' ' + JSON.stringify(warning.path);
    }).join('; ');
    var error = new Error('The course has unmapped plugin data; review its schemas before translation export: ' + details);
    error.statusCode = 422;
    throw error;
  }
  var fields = options && options.includeProtected ? inventory.fields :
    inventory.fields.filter(function(field) { return !isStandaloneProtected(field.value); });
  var inactive = new Set(inventory.inactiveExtensionFields || []);
  fields = fields.filter(function(field) { return !inactive.has(field.id); });
  if (!fields.length) throw new Error('The course has no translatable content to export.');
  inventory = Object.assign({}, inventory, { fields: fields });
  if (format === 'csv') return csv(inventory);
  if (format === 'xliff') return xliff(inventory);
  if (format === 'json') return JSON.stringify({
    version: inventory.version, courseId: inventory.courseId, snapshot: inventory.snapshot,
    sourceLanguage: inventory.sourceLanguage, fields: inventory.fields.map(function(field) {
      return { id: field.id, recordType: field.recordType, recordId: field.recordId,
        location: field.location, path: field.path, source: field.value, target: '' };
    })
  }, null, 2) + '\n';
  throw new Error('Unsupported translation export format.');
}

module.exports = { generate: generate };
