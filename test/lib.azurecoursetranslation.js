var assert = require('assert');
var azure = require('../lib/azureTranslator');
var translation = require('../lib/azureCourseTranslation');
var importer = require('../lib/fullCourseTranslationImport');
var glossary = require('../lib/translationGlossary');

function inventory() {
  return { version: 1, courseId: 'course', snapshot: 'a'.repeat(64), sourceLanguage: 'en', warnings: [], fields: [
    { id: 'one', recordType: 'course', recordId: 'course', location: [], path: ['body'],
      value: '<p>Hello {{name}} &amp; welcome</p>\r\n<a href="#/id/page" title="Read more">Continue</a>' },
    { id: 'two', recordType: 'component', recordId: 'component', location: [], path: ['properties', 'body'],
      value: '<img alt="Hello" src="course/image.png">' }
  ] };
}

describe('Azure course translation preparation', function() {
  var original, requests;
  beforeEach(function() {
    original = azure.translate;
    requests = [];
    azure.translate = async function(options) {
      requests.push(options);
      return options.texts.map(function(text) {
        return text.replace(/Hello/g, 'Bonjour').replace(/welcome/g, 'bienvenue')
          .replace(/Read more/g, 'Lire plus').replace(/Continue/g, 'Continuer');
      });
    };
  });
  afterEach(function() { azure.translate = original; });

  it('translates text and accessible attributes while preserving tags, entities, links and placeholders', async function() {
    var data = inventory();
    var result = await translation.translate(data, { credentials: {}, targetLanguage: 'fr' });
    assert.strictEqual(requests.length, 1);
    assert.strictEqual(requests[0].textType, 'html');
    assert.strictEqual(requests[0].sourceLanguage, 'en');
    assert(requests[0].texts.every(function(text) { return !text.includes('#/id/page') && !text.includes('{{name}}'); }));
    assert.strictEqual(result.fields[0].target,
      '<p>Bonjour {{name}} &amp; bienvenue</p>\r\n<a href="#/id/page" title="Lire plus">Continuer</a>');
    assert.strictEqual(result.fields[1].target, '<img alt="Bonjour" src="course/image.png">');
    assert.strictEqual(importer.validate(result, data).length, 2);
    assert.strictEqual(data.fields[0].value.includes('Hello'), true);
  });

  it('does not send inactive extension globals for translation', async function() {
    var data = inventory();
    data.fields.push({ id: 'inactive', recordType: 'course', recordId: 'course', location: [],
      path: ['_globals', '_extensions', '_help', 'label'], value: 'Inactive extension text' });
    data.inactiveExtensionFields = ['inactive'];
    var result = await translation.translate(data, { credentials: {}, targetLanguage: 'fr' });
    assert(!result.fields.some(function(field) { return field.id === 'inactive'; }));
    assert(requests.every(function(request) {
      return request.texts.every(function(text) { return !text.includes('Inactive extension text'); });
    }));
    assert.doesNotThrow(function() { importer.validate(result, data); });
  });

  it('escapes translated markup and attribute quotes without changing protected content', async function() {
    var data = inventory();
    azure.translate = async function(options) {
      return options.texts.map(function(text) { return text.replace(/Hello/g, '&lt;Bonjour&gt; &quot;ami&quot;'); });
    };
    var result = await translation.translate(data, { credentials: {}, targetLanguage: 'fr' });
    assert(result.fields[0].target.includes('&lt;Bonjour&gt; "ami"'));
    assert(result.fields[1].target.includes('alt="&lt;Bonjour&gt; &quot;ami&quot;"'));
    importer.validate(result, data);
  });

  it('rejects missing or duplicated markers and injected markup', async function() {
    for (var change of [
      function(text) { return text.replace(/<span class="notranslate">[^<]+<\/span>/, ''); },
      function(text) { return text.replace(/(<span class="notranslate">[^<]+<\/span>)/, '$1$1'); },
      function(text) { return text.replace(/(<span class="notranslate">([^<]+)<\/span>)/, '$1$2'); },
      function(text) { return text.replace('</div>', '<script>bad</script></div>'); }
    ]) {
      azure.translate = async function(options) { return options.texts.map(change); };
      await assert.rejects(translation.translate(inventory(), { credentials: {}, targetLanguage: 'fr' }), /protected/);
    }
  });

  it('does not send markup-only content and rejects bad inventories before Azure is called', async function() {
    var data = inventory();
    data.fields = [{ id: 'x', recordType: 'course', recordId: 'course', location: [], path: ['body'],
      value: '<span>{{name}}</span>' }];
    var result = await translation.translate(data, { credentials: {}, targetLanguage: 'fr' });
    assert.strictEqual(result.fields[0].target, data.fields[0].value);
    assert.strictEqual(requests.length, 0);
    data.warnings = [{ recordType: 'course', recordId: 'course', path: ['unknown'] }];
    await assert.rejects(translation.translate(data, { credentials: {}, targetLanguage: 'fr' }), /unmapped/);
    assert.strictEqual(requests.length, 0);
  });

  it('protects longest whole glossary terms in text and accessible attributes', async function() {
    var data = inventory();
    data.fields = [{ id: 'one', recordType: 'course', recordId: 'course', location: [], path: ['body'],
      value: '<p title="Hello cat">Hello world, hello! cat concatenate écat caté.</p>' }];
    azure.translate = async function(options) { requests.push(options); return options.texts; };
    var result = await translation.translate(data, { credentials: {}, targetLanguage: 'fr', glossary: {
      terms: glossary.parse('source,target\nHello,Bonjour\nHello world,Salut\ncat,"chat & ""ami"""'),
      sourceLanguage: 'en', targetLanguage: 'fr'
    } });
    assert.strictEqual(result.fields[0].target,
      '<p title="Bonjour chat &amp; &quot;ami&quot;">Salut, Bonjour! chat &amp; "ami" concatenate écat caté.</p>');
    assert(requests[0].texts.every(function(text) { return !text.includes('Hello') && !text.includes('Salut'); }));
    importer.validate(result, data);
  });

  it('rejects empty or mismatched glossaries before calling Azure', async function() {
    var config = { terms: [], sourceLanguage: 'en', targetLanguage: 'fr' };
    await assert.rejects(translation.translate(inventory(), { credentials: {}, targetLanguage: 'fr', glossary: config }), /no terms/);
    await assert.rejects(translation.translate(inventory(), { credentials: {}, targetLanguage: 'es', glossary: config }), /does not match/);
    assert.strictEqual(requests.length, 0);
  });

  it('rejects removed glossary markers and avoids Azure for a glossary-only field', async function() {
    var data = inventory();
    data.fields = [{ id: 'one', recordType: 'course', recordId: 'course', location: [], path: ['body'], value: 'Hello' }];
    var options = { credentials: {}, targetLanguage: 'fr', glossary: {
      terms: glossary.parse('source,target\nHello,Bonjour'), sourceLanguage: 'en', targetLanguage: 'fr'
    } };
    var result = await translation.translate(data, options);
    assert.strictEqual(result.fields[0].target, 'Bonjour');
    assert.strictEqual(requests.length, 0);
    data.fields[0].value = 'Hello there';
    azure.translate = async function(options) {
      return options.texts.map(function(text) { return text.replace(/<span class="notranslate">[^<]+<\/span>/, ''); });
    };
    await assert.rejects(translation.translate(data, options), /protected/);
  });

  it('matches source capitalization only for terms configured to do so', async function() {
    var data = inventory();
    data.fields = [{ id: 'one', recordType: 'course', recordId: 'course', location: [], path: ['body'],
      value: '<p title="apple Brand">Apple apple BRAND brand</p>' }];
    azure.translate = async function(options) { return options.texts; };
    var result = await translation.translate(data, { credentials: {}, targetLanguage: 'fr', glossary: {
      sourceLanguage: 'en', targetLanguage: 'fr',
      terms: glossary.parse('source,target,keep_capitalization\napple,Pomme,false\nbrand,MonLogo,true')
    } });
    assert.strictEqual(result.fields[0].target, '<p title="pomme MonLogo">Pomme pomme MonLogo MonLogo</p>');
  });

  it('translates standalone plain text and formatted HTML through the protected markup pipeline', async function() {
    var plain = await translation.translateText('Hello <tag> &amp; {{name}}', {
      credentials: {}, sourceLanguage: 'en', targetLanguage: 'fr', format: 'plain'
    });
    assert.strictEqual(plain, 'Bonjour <tag> &amp; {{name}}');
    assert.strictEqual(requests[0].textType, 'html');
    assert(!requests[0].texts[0].includes('{{name}}'));

    requests = [];
    var html = await translation.translateText('<p title="Read more">Hello <strong>world</strong></p>', {
      credentials: {}, sourceLanguage: 'en', targetLanguage: 'fr', format: 'html'
    });
    assert.strictEqual(html, '<p title="Lire plus">Bonjour <strong>world</strong></p>');
    assert.strictEqual(requests.length, 1);
    assert(!requests[0].texts[0].includes('Read more'));
  });

  it('uses a saved glossary including its name and revision for standalone and course translation', async function() {
    var saved = {
      name: 'french',
      revision: 'a'.repeat(32),
      sourceLanguage: 'en',
      targetLanguage: 'fr',
      terms: glossary.parse('source,target\nHello,Salut')
    };
    var text = await translation.translateText('Hello', {
      credentials: {}, sourceLanguage: 'en', targetLanguage: 'fr', format: 'plain', glossary: saved
    });
    assert.strictEqual(text, 'Salut');
    var data = inventory();
    var result = await translation.translate(data, { credentials: {}, targetLanguage: 'fr', glossary: saved });
    assert(result.fields[0].target.includes('Salut'));
  });

  it('rejects invalid standalone text inputs and mismatched glossary selections', async function() {
    await assert.rejects(translation.translateText(' ', {
      credentials: {}, sourceLanguage: 'en', targetLanguage: 'fr', format: 'plain'
    }), /non-blank/);
    await assert.rejects(translation.translateText('hello', {
      credentials: {}, sourceLanguage: 'en', targetLanguage: 'fr', format: 'plain',
      glossary: { sourceLanguage: 'en', targetLanguage: 'es', terms: glossary.parse('source,target\nhello,hola') }
    }), /does not match/);
    assert.strictEqual(requests.length, 0);
  });
});
