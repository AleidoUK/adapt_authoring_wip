var assert = require('assert');
var archiver = require('archiver');
var unzipper = require('unzipper');
var word = require('../lib/fullCourseTranslationWord');
var importer = require('../lib/fullCourseTranslationImport');

function inventory() {
  var values = ['Hello {{name}}\r\nNext', '<p>Hello <strong>world</strong>.</p>',
    '<p title="Greeting">Hello <a href="https://example.test">link</a></p>'];
  return { version: 1, courseId: 'course', snapshot: 'a'.repeat(64), sourceLanguage: 'en', warnings: [],
    fields: values.map(function(value, index) {
      return { id: String(index), recordType: 'course', recordId: 'course', location: [],
        path: ['field', index], value: value };
    }) };
}

async function edit(buffer, change) {
  var zip = await unzipper.Open.buffer(buffer);
  var archive = archiver('zip'), chunks = [];
  var result = new Promise(function(resolve, reject) {
    archive.on('data', function(chunk) { chunks.push(chunk); });
    archive.on('end', function() { resolve(Buffer.concat(chunks)); });
    archive.on('error', reject);
  });
  for (var file of zip.files) {
    var content = await file.buffer();
    if (file.path === 'word/document.xml') content = change(content.toString('utf8'));
    archive.append(content, { name: file.path });
  }
  await archive.finalize();
  return result;
}

function box(xml, name, change) {
  var tag = xml.indexOf('w:val="' + name + '"');
  assert(tag !== -1, 'Missing test box ' + name);
  var start = xml.lastIndexOf('<w:sdt>', tag), end = xml.indexOf('</w:sdt>', tag) + '</w:sdt>'.length;
  assert(start !== -1 && end >= tag);
  return xml.slice(0, start) + change(xml.slice(start, end)) + xml.slice(end);
}

describe('full-course Word translation', function() {
  it('round-trips prefilled plain, visually formatted and HTML-text fields with CRLF', async function() {
    var data = inventory(), parsed = await word.parse(await word.generate(data));
    assert.deepStrictEqual(parsed.fields.map(function(field) { return field.target; }),
      data.fields.map(function(field) { return field.value; }));
    assert.strictEqual(importer.validate(parsed, data).length, 3);
  });

  it('imports edits in each box and applies the existing protected-content checks', async function() {
    var data = inventory(), buffer = await word.generate(data);
    buffer = await edit(buffer, function(xml) {
      xml = box(xml, 'lcfield_1', function(value) { return value.replace('Hello {{name}}', 'Bonjour {{name}}'); });
      xml = box(xml, 'lcfield_3', function(value) { return value.replace('Hello ', 'Bonjour ').replace('world', 'monde'); });
      return box(xml, 'lcfield_5', function(value) { return value.replace('Hello', 'Bonjour').replace('link', 'lien'); });
    });
    var parsed = await word.parse(buffer), translated = importer.validate(parsed, data);
    assert.strictEqual(translated[0].value, 'Bonjour {{name}}\nNext');
    assert.strictEqual(translated[1].value, '<p>Bonjour <strong>monde</strong>.</p>');
    assert.strictEqual(translated[2].value, '<p title="Greeting">Bonjour <a href="https://example.test">lien</a></p>');
    parsed.fields[0].target = 'Bonjour';
    assert.throws(function() { importer.validate(parsed, data); }, function(error) {
      return error.statusCode === 422 && error.canImportAnyway;
    });
    assert.strictEqual(importer.validate(parsed, data, { allowMissingProtected: true }).length, 3);
  });

  it('preserves editable visual links and rejects blank translations', async function() {
    var data = inventory();
    data.fields = [Object.assign({}, data.fields[0], {
      value: '<p>Hello <a href="https://example.test">link</a></p>'
    })];
    var buffer = await edit(await word.generate(data), function(xml) {
      return box(xml, 'lcfield_1', function(value) { return value.replace('Hello ', 'Bonjour ').replace('link</w:t>', 'lien</w:t>'); });
    });
    var parsed = await word.parse(buffer);
    assert.strictEqual(importer.validate(parsed, data)[0].value,
      '<p>Bonjour <a href="https://example.test">lien</a></p>');
    parsed.fields[0].target = '';
    assert.throws(function() { importer.validate(parsed, data); }, /blank/);
  });

  it('rejects source edits, missing or duplicated boxes and text outside a target box', async function() {
    var original = await word.generate(inventory());
    var changes = [
      function(xml) { return box(xml, 'lcfield_0', function(value) { return value.replace('Hello', 'Changed'); }); },
      function(xml) { return box(xml, 'lcfield_1', function() { return ''; }); },
      function(xml) { return box(xml, 'lcfield_1', function(value) { return value + value; }); },
      function(xml) { return box(xml, 'lcfield_1', function(value) {
        return value + '<w:p><w:r><w:t>Outside</w:t></w:r></w:p>';
      }); }
    ];
    for (var change of changes) {
      await assert.rejects(word.parse(await edit(original, change)), function(error) { return error.statusCode === 422; });
    }
    await assert.rejects(word.parse(Buffer.from('not a document')), function(error) { return error.statusCode === 422; });
    var malformed = await edit(original, function(xml) { return xml.replace('</w:document>', ''); });
    await assert.rejects(word.parse(malformed), /invalid XML/);
    var invalid = inventory();
    invalid.fields[0].value = 'Invalid \u0001 character';
    await assert.rejects(word.generate(invalid), /character that Word cannot represent/);
  });

  it('accepts tracked insertions and ignores tracked deletions in target boxes', async function() {
    var data = inventory(), buffer = await edit(await word.generate(data), function(xml) {
      return box(xml, 'lcfield_1', function(value) {
        return value.replace('Hello {{name}}', 'Bonjour {{name}}').replace(
          /(<w:r><w:rPr>[\s\S]*?Bonjour \{\{name\}\}[\s\S]*?<\/w:r>)/,
          '<w:del><w:r><w:delText>Deleted</w:delText></w:r></w:del><w:ins>$1</w:ins>'
        );
      });
    });
    var parsed = await word.parse(buffer);
    assert.strictEqual(importer.validate(parsed, data)[0].value, 'Bonjour {{name}}\nNext');
  });
});
