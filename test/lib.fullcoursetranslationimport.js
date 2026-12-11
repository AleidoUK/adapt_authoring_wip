var assert = require('assert');
var exporter = require('../lib/fullCourseTranslationExport');
var importer = require('../lib/fullCourseTranslationImport');

function inventory() {
  return { version: 1, courseId: 'course', snapshot: 'a'.repeat(64), sourceLanguage: 'en', warnings: [], fields: [
    { id: 'one', recordType: 'course', recordId: 'course', location: [], path: ['body'],
      value: '<p title="Greeting">Hello {{name}}</p>\r\n<a href="#/id/page">Continue</a>' },
    { id: 'two', recordType: 'component', recordId: 'component',
      location: [{ type: 'contentobject', id: 'page' }], path: ['properties', '_items', 0, 'title'],
      value: '=Example "quoted"\r\ntext' }
  ] };
}

function withTargets(data) {
  var exported = JSON.parse(exporter.generate(data, 'json'));
  exported.fields.forEach(function(field) { field.target = field.source; });
  return exported;
}

describe('full-course translation import', function() {
  it('round-trips JSON, CSV and XLIFF exports with exact CRLF and CSV formula escaping', function() {
    var data = inventory();
    var json = withTargets(data);
    var csvIndex = 0;
    var csv = exporter.generate(data, 'csv').replace(/,""\r\n/g, function() {
      return ',"' + data.fields[csvIndex++].value.replace(/"/g, '""') + '"\r\n';
    });
    var xmlIndex = 0;
    var xml = exporter.generate(data, 'xliff').replace(/<target state="new"><\/target>/g, function() {
      var value = data.fields[xmlIndex++].value.replace(/&/g, '&amp;').replace(/</g, '&lt;')
        .replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/\r/g, '&#13;');
      return '<target>' + value + '</target>';
    });
    [['json', JSON.stringify(json)], ['csv', csv], ['xliff', xml]].forEach(function(pair) {
      var translated = importer.validate(importer.parse(pair[0], pair[1]), data);
      assert.deepStrictEqual(translated.map(function(item) { return item.value; }),
        data.fields.map(function(field) { return field.value; }), pair[0]);
    });
  });

  it('rejects blanks, missing or duplicate IDs and tampered metadata or sources', function() {
    var data = inventory();
    [
      function(file) { file.fields[0].target = ' \n'; },
      function(file) { file.fields.pop(); },
      function(file) { file.fields.push(file.fields[0]); },
      function(file) { file.fields[0].id = 'unexpected'; },
      function(file) { file.fields[0].path = ['__proto__', 'polluted']; },
      function(file) { file.fields[0].source += 'changed'; },
      function(file) { file.snapshot = 'b'.repeat(64); },
      function(file) { file.sourceLanguage = 'fr'; }
    ].forEach(function(mutate) {
      var file = withTargets(data);
      mutate(file);
      assert.throws(function() { importer.validate(file, data); }, function(error) { return error.statusCode === 422; });
    });
  });

  it('preserves formatting, links and placeholders while allowing attribute translations', function() {
    var data = inventory(), file = withTargets(data);
    file.fields[0].target = '<p title="Salutation">Bonjour {{name}}</p>\r\n<a href="#/id/page">Continuer</a>';
    assert.strictEqual(importer.validate(file, data).length, 2);
    [
      '<p title="Salutation">Bonjour</p>\r\n<a href="#/id/page">Continuer</a>',
      '<p title="Salutation">Bonjour {{name}}</p><a href="#/id/other">Continuer</a>',
      '<p onclick="evil()" title="Salutation">Bonjour {{name}}</p><a href="#/id/page">Continuer</a>',
      '<p title="Salutation">Bonjour {{name}}</p><script>evil()</script><a href="#/id/page">Continuer</a>',
      '<p title="Salutation">Bonjour {{name}}</p><a href="#/id/page">Continuer'
    ].forEach(function(target) {
      file.fields[0].target = target;
      assert.throws(function() { importer.validate(file, data); }, /Formatting|markup/);
    });
    data.fields[0].value = '<img alt="{{name}}">Hello';
    file = withTargets(data);
    file.fields[0].target = '<img alt="Bonjour">{{name}}';
    assert.throws(function() { importer.validate(file, data); }, /Formatting/);
  });

  it('rejects malformed and unsafe files', function() {
    assert.throws(function() { importer.parse('csv', '"unterminated'); }, /unterminated/);
    assert.throws(function() { importer.parse('json', '{'); }, /malformed/);
    assert.throws(function() { importer.parse('xliff', '<!DOCTYPE x [<!ENTITY x "x">]><x/>'); }, /safe XML/);
    var xml = exporter.generate(inventory(), 'xliff').replace('<target state="new"></target>', '<target><b>Text</b></target>');
    assert.throws(function() { importer.parse('xliff', xml); }, /plain text/);
  });

  it('updates trusted copied paths, remaps rich-text page links and leaves source records untouched', async function() {
    var data = inventory(), file = withTargets(data);
    file.fields[0].target = '<p title="Salutation">Bonjour {{name}}</p>\r\n<a href="#/id/page">Continuer</a>';
    var records = {
      course: { _id: 'new-course', body: data.fields[0].value },
      component: { _id: 'new-component', properties: { _items: [{ title: data.fields[1].value }] } }
    };
    var db = {
      retrieve: function(type, query, options, cb) { cb(null, [JSON.parse(JSON.stringify(records[type]))]); },
      update: function(type, query, updates, cb) { Object.assign(records[type], updates); cb(null, records[type]); }
    };
    await importer.apply(db, importer.validate(file, data), [
      { type: 'course', sourceId: 'course', copiedId: 'new-course' },
      { type: 'component', sourceId: 'component', copiedId: 'new-component' }
    ], { page: 'new-page' });
    assert(records.course.body.includes('href="#/id/new-page"'));
    assert.strictEqual(data.fields[0].value.includes('#/id/page'), true);
    assert.strictEqual(records.component.properties._items[0].title, data.fields[1].value);
  });
});
