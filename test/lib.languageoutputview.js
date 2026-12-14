var assert = require('assert');
var fs = require('fs');
var path = require('path');
var vm = require('vm');
var Handlebars = require('handlebars');

var ROOT = path.join(__dirname, '..');

function harness() {
  var h = { elements: {}, requests: [], events: [], links: [] };
  function element(selector) {
    if (h.elements[selector]) return h.elements[selector];
    var item = h.elements[selector] = {
      children: [], append: function(value) { this.children.push(value); return this; },
      prop: function(key, value) { this[key] = value; return this; },
      text: function(value) { this.value = value; return this; },
      val: function() { return this.value; },
      map: function(callback) { return { get: function() { return (h.selected || []).map(function(value) {
        return callback.call({ value: value });
      }); } }; }
    };
    Object.defineProperty(item, 'length', { get: function() {
      return selector === '.editor-language-output-version:checked' ? (h.selected || []).length : 0;
    } });
    return item;
  }
  function $(selector, options) {
    if (typeof selector === 'string' && selector.charAt(0) === '<') {
      return { options: options || {}, children: [], append: function(value) { this.children.push(value); return this; },
        prop: function(key, value) { this[key] = value; return this; },
        text: function(value) { this.value = value; return this; } };
    }
    return element(selector);
  }
  var origin = { sessionModel: { get: function() { return 'tenant'; } },
    l10n: { t: function(key) { return key; } },
    trigger: function(event) { h.events.push(event); } };
  var deps = { 'core/origin': origin,
    'core/views/originView': { extend: function(proto) { return proto; }, prototype: { remove: function() {} } } };
  var document = {
    createTextNode: function(value) { return { textContent: value }; },
    createElement: function() { return { click: function() { h.links.push(this); } }; },
    body: { appendChild: function() {}, removeChild: function() {} }
  };
  function XHR() {
    h.requests.push(this);
    this.open = function(method, url) { this.method = method; this.url = url; };
    this.setRequestHeader = function() {};
    this.getResponseHeader = function() { return this.disposition || null; };
    this.send = function(body) { this.body = JSON.parse(body); };
    this.abort = function() { this.aborted = true; };
  }
  var file = path.join(ROOT, 'frontend/src/modules/editor/global/views/editorLanguageOutputView.js'), result;
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), {
    define: function(factory) { result = factory(function(name) { return deps[name]; }); },
    $, document, XMLHttpRequest: XHR, URL: { createObjectURL: function() { return 'blob:test'; }, revokeObjectURL: function() {} },
    setTimeout: function(callback) { callback(); },
    FileReader: function() { this.readAsText = function(response) { this.result = response; this.onload(); }; }
  }, { filename: file });
  h.view = Object.create(result);
  h.view.model = { get: function() { return 'copy'; } };
  h.view.$ = element;
  h.view.setViewToReady = function() {};
  h.element = element;
  return h;
}

describe('language output overlay', function() {
  it('renders localised options, stale warnings and original choice without interpreting titles as HTML', function() {
    var template = fs.readFileSync(path.join(ROOT, 'frontend/src/modules/editor/global/templates/editorLanguageOutput.hbs'), 'utf8');
    ['en', 'es'].forEach(function(language) {
      var hb = Handlebars.create(), strings = JSON.parse(fs.readFileSync(path.join(ROOT, 'routes/lang', language + '.json')));
      hb.registerHelper('t', function(key) { assert(strings[key]); return strings[key]; });
      assert(hb.compile(template)({}).includes(strings['app.languageoutputcombined']));
    });

    var h = harness();
    h.view.preRender({ kind: 'publish', versions: [
      { id: 'source', language: 'en', title: '<script>source</script>', original: true },
      { id: 'copy', language: 'fr', title: 'French', original: false, sourceChanged: true }
    ] });
    h.selected = ['source', 'copy'];
    h.element('input[name="language-output-mode"]:checked').value = 'combined';
    h.view.postRender();
    var labels = h.element('.editor-language-output-versions').children;
    assert.strictEqual(labels[0].children[1].textContent, ' en - <script>source</script>');
    assert.strictEqual(labels[0].children[0].checked, false);
    assert.strictEqual(labels[2].children[0].checked, true);
    assert(labels[2].children[2].value.includes('languageoutputstale'));
    assert.strictEqual(h.element('.editor-language-output-reset').hidden, false);
  });

  it('requires a selection, submits the chosen mode and handles failures and download', function() {
    var h = harness();
    h.view.preRender({ kind: 'export', versions: [] });
    h.element('input[name="language-output-mode"]:checked').value = 'combined';
    h.selected = ['copy'];
    h.view.updateWarnings();
    assert.strictEqual(h.element('.editor-language-output-import').hidden, true);
    h.selected = ['source', 'copy'];
    h.view.updateWarnings();
    assert.strictEqual(h.element('.editor-language-output-import').hidden, false);
    h.selected = [];
    h.view.submit({ preventDefault: function() {} });
    assert.strictEqual(h.requests.length, 0);
    assert.strictEqual(h.element('.editor-language-output-status').value, 'app.languageoutputselect');
    h.selected = ['copy'];
    h.view.submit({ preventDefault: function() {} }); h.view.submit({ preventDefault: function() {} });
    assert.strictEqual(h.requests.length, 1);
    assert.strictEqual(h.element('.editor-language-output-submit').value, 'app.exporting');
    assert.strictEqual(h.requests[0].url, 'translation-management/tenant/copy/output');
    assert.deepStrictEqual(JSON.parse(JSON.stringify(h.requests[0].body)), { kind: 'export', mode: 'combined', ids: ['copy'] });
    assert(h.events.includes('modal:disableCancelButton'));
    h.requests[0].status = 409; h.requests[0].response = JSON.stringify({ message: 'Unavailable' });
    h.requests[0].onload();
    assert.strictEqual(h.element('.editor-language-output-status').value, 'Unavailable');
    assert.strictEqual(h.element('.editor-language-output-submit').value, 'app.export');
    h.view.submit({ preventDefault: function() {} });
    h.requests[1].status = 200; h.requests[1].response = {};
    h.requests[1].disposition = 'attachment; filename="source-export_langs.zip"';
    h.requests[1].onload();
    assert.strictEqual(h.links[0].download, 'source-export_langs.zip');
    assert(h.events.includes('modal:onCancel'));
  });

  it('shows downloading while publishing and restores the label on network failure', function() {
    var h = harness();
    h.view.preRender({ kind: 'publish', versions: [] });
    h.selected = ['copy'];
    h.element('input[name="language-output-mode"]:checked').value = 'combined';
    h.view.submit({ preventDefault: function() {} });
    assert.strictEqual(h.element('.editor-language-output-submit').value, 'app.downloading');
    h.requests[0].onerror();
    assert.strictEqual(h.element('.editor-language-output-submit').value, 'app.download');
  });

  it('reports an invalid download response instead of inventing a filename', function() {
    var h = harness();
    h.view.preRender({ kind: 'publish', versions: [] });
    h.selected = ['copy'];
    h.element('input[name="language-output-mode"]:checked').value = 'combined';
    h.view.submit({ preventDefault: function() {} });
    h.requests[0].status = 200;
    h.requests[0].onload();
    assert.strictEqual(h.links.length, 0);
    assert.strictEqual(h.element('.editor-language-output-status').value, 'app.errorgeneric');
    assert.strictEqual(h.element('.editor-language-output-submit').value, 'app.download');
  });
});

describe('editor output selection', function() {
  it('retains the standard workflow without translations and opens the selector when versions exist', function() {
    var file = path.join(ROOT, 'frontend/src/modules/editor/global/views/editorView.js');
    var requests = [], events = [], original = { publish: 0, export: 0 }, view;
    var origin = { constants: { outputPlugin: 'adapt' }, editor: {}, sessionModel: { get: function() { return 'tenant'; } },
      l10n: { t: function(key) { return key; } }, Notify: { alert: function() { events.push('error'); } },
      trigger: function(name, component, options) { events.push({ name: name, options: options }); } };
    var $ = { ajax: function(options) {
      var request = { options: options,
        done: function(callback) { this.success = callback; return this; },
        fail: function(callback) { this.failure = callback; return this; },
        always: function(callback) { this.complete = callback; return this; } };
      requests.push(request); return request;
    } };
    vm.runInNewContext(fs.readFileSync(file, 'utf8'), {
      define: function(factory) {
        view = factory(function(name) {
          if (name === 'core/origin') return origin;
          if (name === './editorOriginView') return { extend: function(proto) { return proto; } };
          return {};
        });
      }, $
    }, { filename: file });
    view.currentCourseId = 'source'; view.currentCourse = {};
    view.downloadProject = function() { original.publish++; };
    view.exportProject = function() { original.export++; };
    view.chooseOutput('publish'); view.chooseOutput('publish');
    assert.strictEqual(requests.length, 1);
    requests[0].success({ success: true, versions: [] }); requests[0].complete();
    assert.strictEqual(original.publish, 1);
    view.chooseOutput('export');
    requests[1].success({ success: true, versions: [{ id: 'source' }, { id: 'copy' }] }); requests[1].complete();
    assert.strictEqual(original.export, 0);
    assert.strictEqual(events[0].name, 'modal:open');
    assert.strictEqual(events[0].options.kind, 'export');
    view.chooseOutput('publish'); requests[2].failure(); requests[2].complete();
    assert.strictEqual(original.publish, 1);
    assert.strictEqual(events[1], 'error');
  });
});
