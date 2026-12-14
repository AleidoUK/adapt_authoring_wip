var assert = require('assert');
var XML = require('fast-xml-parser');
var parseCsv = require('../lib/helpers').parseCsv;
var exporter = require('../lib/fullCourseTranslationExport');

function inventory() {
  return { version: 1, courseId: 'course', snapshot: 'a'.repeat(64), sourceLanguage: 'en',
    warnings: [], fields: [
      { id: 'one', recordType: 'course', recordId: 'course', location: [], path: ['body'],
        value: '<p>Hello, "reader" &amp; {{name}}</p>\n<p>Next</p>' },
      { id: 'two', recordType: 'component', recordId: 'component',
        location: [{ type: 'contentobject', id: 'page' }, { type: 'component', id: 'component' }],
        path: ['properties', '_items', 0, 'title'], value: '=HYPERLINK("https://example.test")' }
    ] };
}

describe('full-course translation export formats', function() {
  it('exports the same ordered fields and mapping in JSON, CSV and XLIFF 1.2', function() {
    var data = inventory();
    var json = JSON.parse(exporter.generate(data, 'json'));
    var rows = parseCsv(exporter.generate(data, 'csv'));
    var xmlText = exporter.generate(data, 'xliff');
    assert.strictEqual(XML.XMLValidator.validate(xmlText), true);
    var file = new XML.XMLParser({ ignoreAttributes: false, trimValues: false, parseTagValue: false }).parse(xmlText).xliff.file;
    var units = file.body['trans-unit'];
    assert.strictEqual(file['@_source-language'], 'en');
    assert.strictEqual(file['@_original'], 'course');
    assert.deepStrictEqual(json.fields.map(function(field) { return field.id; }), ['one', 'two']);
    assert.deepStrictEqual(rows.map(function(row) { return row.id; }), ['one', 'two']);
    assert.deepStrictEqual(units.map(function(unit) { return unit['@_id']; }), ['one', 'two']);
    assert.deepStrictEqual(json.fields.map(function(field) { return field.source; }), data.fields.map(function(field) { return field.value; }));
    assert.strictEqual(rows[0].source, data.fields[0].value);
    assert.strictEqual(rows[1].source, "'" + data.fields[1].value);
    assert.strictEqual(rows[1].source_escaped, '1');
    assert.strictEqual(rows[0].source_escaped, '0');
    assert.strictEqual(units[0].source, data.fields[0].value);
    assert.strictEqual(units[1].source, data.fields[1].value);
    assert.deepStrictEqual(JSON.parse(units[1]['context-group'].context[3]['#text']), data.fields[1].path);
    assert.deepStrictEqual(JSON.parse(rows[1].path), data.fields[1].path);
    assert.deepStrictEqual(JSON.parse(rows[1].location), data.fields[1].location);
    assert.strictEqual(rows[0].snapshot, data.snapshot);
    assert.strictEqual(json.snapshot, data.snapshot);
    assert.strictEqual(file.header.note[1]['#text'], data.snapshot);
    assert.strictEqual(json.fields[0].target, '');
    assert.strictEqual(rows[0].target, '');
  });

  it('places the CSV source and target columns side by side after the escape indicator', function() {
    var header = exporter.generate(inventory(), 'csv').split('\r\n')[0];
    assert(header.endsWith('"source_escaped","source","target"'));
  });

  it('preserves CRLF and rejects text that XML cannot represent', function() {
    var data = inventory();
    data.fields[0].value = 'First\r\nSecond';
    assert.strictEqual(JSON.parse(exporter.generate(data, 'json')).fields[0].source, 'First\r\nSecond');
    assert(exporter.generate(data, 'csv').includes('"First\r\nSecond"'));
    assert(exporter.generate(data, 'xliff').includes('First&#13;\nSecond'));
    data.fields[0].value = 'Bad\u0001character';
    assert.throws(function() { exporter.generate(data, 'xliff'); }, /cannot represent/);
  });

  it('blocks incomplete inventories, empty courses and unsupported formats', function() {
    var data = inventory();
    data.warnings = [{ code: 'unmapped' }];
    assert.throws(function() { exporter.generate(data, 'json'); }, /unmapped plugin data/);
    data.warnings = [];
    data.fields = [];
    assert.throws(function() { exporter.generate(data, 'csv'); }, /no translatable content/);
    data = inventory();
    assert.throws(function() { exporter.generate(data, 'pdf'); }, /Unsupported/);
  });
});
