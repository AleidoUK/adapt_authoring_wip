var assert = require('assert');
var fs = require('fs');
var path = require('path');
var vm = require('vm');
var Handlebars = require('handlebars').create();

var ROOT = path.join(__dirname, '..');
Handlebars.registerHelper('t', function(key) { return key; });
['editorTranslationManagementList', 'editorTranslationManagementChanges', 'editorTranslationImportIssues'].forEach(function(name) {
  Handlebars.templates = Handlebars.templates || {};
  Handlebars.templates[name] = Handlebars.compile(fs.readFileSync(
    path.join(ROOT, 'frontend/src/modules/editor/global/templates', name + '.hbs'), 'utf8'));
});

function harness() {
  var h = { requests: [], downloads: [], events: [], elements: {}, navigated: null, removed: false };
  function element(selector) {
    return h.elements[selector] || (h.elements[selector] = {
      text: function(value) { this.value = value; return this; },
      html: function(value) { this.value = value; return this; },
      empty: function() { this.value = ''; return this; },
      prop: function(key, value) { if (arguments.length === 1) return this[key]; this[key] = value; return this; },
      val: function(value) { if (arguments.length) { this.value = value; return this; } return this.value; }
    });
  }
  function $(target) { return { data: function(key) { return target[key]; }, val: function() { return target.value; },
    closest: function() { return target.section; } }; }
  $.ajax = function(options) {
    var pending = { options: options,
      done: function(callback) { this.success = callback; return this; },
      fail: function(callback) { this.failure = callback; return this; },
      always: function(callback) { this.complete = callback; return this; },
      abort: function() { this.aborted = true; if (this.failure) this.failure({}, 'abort'); }
    };
    h.requests.push(pending); return pending;
  };
  var origin = { sessionModel: { get: function() { return 'tenant'; } },
    l10n: { t: function(key) { return key; } }, trigger: function(event) { h.events.push(event); },
    router: { navigateTo: function(route) { h.navigated = route; } } };
  var dependencies = { 'core/origin': origin,
    'core/views/originView': { extend: function(proto) { return proto; },
      prototype: { remove: function() { h.removed = true; } } },
    'modules/lightCourseEditor/wordExport': function(model, options) {
      var download = { model: model, options: options, abort: function() { this.aborted = true; } };
      h.downloads.push(download);
      return download;
    } };
  var filename = path.join(ROOT, 'frontend/src/modules/editor/global/views/editorTranslationManagementView.js');
  var result;
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
    define: function(factory) { result = factory(function(name) { return dependencies[name]; }); },
    Handlebars: Handlebars, $: $,
    FormData: function() { this.values = {}; this.append = function(key, value) { this.values[key] = value; }; }
  }, { filename: filename });
  h.view = Object.create(result);
  h.view.model = { get: function() { return 'source'; } };
  h.view.$ = element;
  h.view.setViewToReady = function() {};
  h.element = element;
  return h;
}

describe('translation management overlay', function() {
  it('renders localised re-import guidance between export and import', function() {
    var template = fs.readFileSync(path.join(ROOT, 'frontend/src/modules/editor/global/templates/editorTranslationManagement.hbs'), 'utf8');
    ['en', 'es'].forEach(function(language) {
      var hb = require('handlebars').create();
      var translations = JSON.parse(fs.readFileSync(path.join(ROOT, 'routes/lang', language + '.json'), 'utf8'));
      hb.registerHelper('t', function(key) { assert(translations[key], key); return translations[key]; });
      var html = hb.compile(template)({});
      assert(html.indexOf(translations['app.translationinstructions']) > html.indexOf('editor-document-translation-format'));
      assert(html.indexOf(translations['app.translationinstructions']) < html.indexOf('editor-document-translation-file'));
      assert(html.includes('&lt;target&gt;'));
      assert(!html.includes('<target>'));
    });
  });

  it('places translation export and import in management, not document export', function() {
    var management = fs.readFileSync(path.join(ROOT, 'frontend/src/modules/editor/global/templates/editorTranslationManagement.hbs'), 'utf8');
    var documents = fs.readFileSync(path.join(ROOT, 'frontend/src/modules/editor/global/templates/editorDocumentExport.hbs'), 'utf8');
    ['editor-document-translation-format', 'editor-document-translation-file', 'editor-document-translation-import']
      .forEach(function(control) { assert(management.includes(control)); assert(!documents.includes(control)); });
  });

  it('exports the chosen format and surfaces errors while guarding against concurrent actions', function() {
    var h = harness();
    h.element('.editor-document-translation-format').value = 'csv';
    h.view.exportTranslation(); h.view.exportTranslation(); h.view.load();
    assert.strictEqual(h.downloads.length, 1);
    assert.strictEqual(h.requests.length, 0);
    assert.strictEqual(h.downloads[0].options.url, 'document-export/tenant/source/translation?format=csv');
    assert(h.events.includes('modal:disableCancelButton'));
    h.downloads[0].options.error({ responseJSON: { message: 'Export failed' } });
    assert.strictEqual(h.element('.editor-document-status').value, 'Export failed');
    assert.strictEqual(h.view.transferBusy, false);
    h.element('.editor-document-translation-format').value = 'xliff';
    h.view.exportTranslation();
    assert(h.downloads[1].options.url.endsWith('format=xliff'));
    h.downloads[1].options.success();
    h.view.dirty = true;
    h.view.exportTranslation();
    assert.strictEqual(h.downloads.length, 2);
    h.view.dirty = false;
    h.view.exportTranslation();
    h.view.remove();
    assert(h.downloads[2].aborted);
  });

  it('imports a translation, refreshes the list and opens the returned copy only on request', function() {
    var h = harness();
    h.element('.editor-document-translation-file')[0] = { files: [] };
    h.element('.editor-document-translation-language').value = 'fr';
    h.element('.editor-document-translation-direction').value = 'ltr';
    h.view.importTranslation();
    assert.strictEqual(h.element('.editor-document-status').value, 'app.translationimportinvalid');
    assert.strictEqual(h.requests.length, 0);
    var file = { name: 'file.json' };
    h.element('.editor-document-translation-file')[0].files = [file];
    h.view.dirty = true; h.view.importTranslation(); assert.strictEqual(h.requests.length, 0);
    h.view.dirty = false; h.view.importTranslation(); h.view.importTranslation();
    assert.strictEqual(h.requests.length, 1);
    assert.strictEqual(h.requests[0].options.url, 'document-import/tenant/source/translation');
    assert.strictEqual(h.requests[0].options.data.values.file, file);
    assert.strictEqual(h.requests[0].options.data.values.targetLanguage, 'fr');
    assert.strictEqual(h.requests[0].options.data.values.direction, 'ltr');
    assert.strictEqual(h.view.transferBusy, true);
    h.requests[0].success({ newCourseId: 'new-course' });
    assert.strictEqual(h.view.transferBusy, false);
    assert.strictEqual(h.element('.editor-document-open-translation').hidden, false);
    assert.strictEqual(h.navigated, null);
    assert.strictEqual(h.requests[1].options.url, 'translation-management/tenant/source');
    h.view.dirty = true; h.view.openTranslation(); assert.strictEqual(h.navigated, null);
    h.view.dirty = false; h.view.openTranslation();
    assert.strictEqual(h.navigated, 'editor/new-course/menu');
    h.view.importTranslation();
    h.requests[2].failure({ responseJSON: { message: 'Import failed' } });
    assert.strictEqual(h.element('.editor-document-status').value, 'Import failed');
    assert(h.events.includes('modal:enableCancelButton'));
  });

  it('exports and uploads Word translation documents', function() {
    var h = harness(), file = { name: 'translation.DOCX' };
    h.element('.editor-document-translation-format').value = 'docx';
    h.view.exportTranslation();
    assert(h.downloads[0].options.url.endsWith('format=docx'));
    h.downloads[0].options.success();
    h.element('.editor-document-translation-file')[0] = { files: [file] };
    h.element('.editor-document-translation-language').value = 'fr';
    h.element('.editor-document-translation-direction').value = 'ltr';
    h.view.importTranslation();
    assert.strictEqual(h.requests[0].options.data.values.file, file);
  });

  it('escapes issue details and requires confirmation for the reviewed file', function() {
    var h = harness(), file = { name: 'file.json' };
    h.element('.editor-document-translation-file')[0] = { files: [file] };
    h.element('.editor-document-translation-language').value = 'fr';
    h.element('.editor-document-translation-direction').value = 'ltr';
    h.view.importTranslation();
    var issue = { location: [], path: ['body'], recordType: 'course', recordId: 'original',
      source: '<script>source</script> {{name}}', target: '<img src=x>', expected: { tokens: ['{{name}}'] },
      actual: { tokens: [] }, overridable: true };
    h.requests[0].failure({ responseJSON: { issues: [issue], canImportAnyway: true, errors: [] } });
    var html = h.element('.editor-document-import-issues').value;
    assert(html.includes('&lt;script&gt;source&lt;/script&gt;'));
    assert(!html.includes('<script>'));
    assert.strictEqual(h.element('.editor-document-import-override').hidden, false);
    h.view.importAnyway();
    assert.strictEqual(h.requests.length, 1);
    h.element('.editor-document-import-confirm').checked = true;
    h.element('.editor-document-translation-language').value = 'es';
    h.view.importAnyway();
    assert.strictEqual(h.requests.length, 1);
    assert.strictEqual(h.element('.editor-document-status').value, 'app.translationimportreviewagain');
    h.element('.editor-document-translation-language').value = 'fr';
    h.view.importTranslation();
    h.requests[1].failure({ responseJSON: { issues: [issue], canImportAnyway: true, errors: [] } });
    h.element('.editor-document-import-confirm').checked = true;
    h.view.importAnyway();
    assert.strictEqual(h.requests[2].options.data.values.allowMissingProtected, 'true');
  });

  it('offers the saved report for accessible completed translations', function() {
    var h = harness(); h.view.load();
    h.requests[0].success({ translations: [{ id: 'copy', status: 'ready',
      baselineStatus: 'available', importIssueCount: 2 }] });
    assert(h.element('.editor-translation-list').value.includes('editor-translation-import-report'));
    h.view.downloadImportReport({ currentTarget: { 'copy-id': 'copy' } });
    assert.strictEqual(h.downloads[0].options.url, 'translation-management/tenant/source/copy/import-issues');
    h.downloads[0].options.success();
  });
  it('renders copy metadata and source changes as escaped text and opens only the selected copy', function() {
    var h = harness(); h.view.postRender();
    assert.strictEqual(h.requests[0].options.url, 'translation-management/tenant/source');
    h.requests[0].success({ translations: [{ id: 'copy', title: '<script>title</script>', language: 'fr',
      status: 'ready', baselineStatus: 'available', sourceChanged: true }] });
    var list = h.element('.editor-translation-list').value;
    assert(list.includes('&lt;script&gt;title&lt;/script&gt;'));
    assert(!list.includes('<script>'));
    assert(list.includes('editor-translation-compare'));
    assert(!list.includes('translationreviewstatus'));
    assert(!list.includes('translationawaitingreview'));
    h.view.compare({ currentTarget: { 'copy-id': 'copy', 'copy-title': '<script>title</script>' } });
    assert.strictEqual(h.requests[1].options.url, 'translation-management/tenant/source/copy/changes');
    h.requests[1].success({ baselineAvailable: true, sourceChanged: true, changes: [{
      type: 'changed', moved: true,
      previous: { recordType: 'course', location: [], path: ['body'], value: '<script>old</script>' },
      current: { recordType: 'course', location: [], path: ['body'], value: '<img src=x onerror=alert(1)>' },
      translation: { status: 'available', value: '<script>translated</script>',
        editorTarget: { type: 'component', id: 'b'.repeat(24) } }
    }] });
    var comparison = h.element('.editor-translation-comparison').value;
    assert(comparison.includes('&lt;script&gt;old&lt;/script&gt;'));
    assert(comparison.includes('&lt;img src&#x3D;x onerror&#x3D;alert(1)&gt;'));
    assert(comparison.includes('&lt;script&gt;translated&lt;/script&gt;'));
    assert(comparison.includes('translationalsomoved'));
    assert(comparison.includes('editor-translation-edit-record'));
    assert(!comparison.includes('<script>'));
    h.view.openCopy({ currentTarget: { 'copy-id': 'copy' } });
    assert.strictEqual(h.navigated, 'editor/copy/menu');
    h.view.openRecord({ currentTarget: { 'copy-id': 'a'.repeat(24), 'type': 'component', 'record-id': 'b'.repeat(24) } });
    assert.strictEqual(h.navigated, 'editor/' + 'a'.repeat(24) + '/component/' + 'b'.repeat(24) + '/edit');
    h.view.openRecord({ currentTarget: { 'copy-id': 'a'.repeat(24), 'type': '../other', 'record-id': 'b'.repeat(24) } });
    assert.strictEqual(h.navigated, 'editor/' + 'a'.repeat(24) + '/component/' + 'b'.repeat(24) + '/edit');
    assert.deepStrictEqual(JSON.parse(JSON.stringify(h.view.getData())), {});
    h.view.remove();
    assert(h.removed);
    assert(h.requests[0].aborted && h.requests[1].aborted);
  });

  it('reports absent baselines and errors without offering a comparison', function() {
    var h = harness(); h.view.load();
    h.requests[0].success({ translations: [{ id: 'copy', status: 'ready',
      baselineStatus: 'missing', sourceChanged: null }] });
    var list = h.element('.editor-translation-list').value;
    assert(list.includes('translationbaselinemissing'));
    assert(list.includes('translationsourceunknown'));
    assert(!list.includes('editor-translation-compare'));
    h.view.load();
    h.requests[1].failure({ responseJSON: { message: 'Comparison unavailable' } }, 'error');
    assert.strictEqual(h.element('.editor-translation-message').value, 'Comparison unavailable');
  });

  it('shows field status without claiming approval and permits editing an updated field', function() {
    var h = harness(), fieldId = 'c'.repeat(64);
    h.view.compare({ currentTarget: { 'copy-id': 'b'.repeat(24), 'copy-title': 'French' } });
    h.requests[0].success({ baselineAvailable: true, sourceChanged: null, canUpdate: true,
      sourceSnapshot: 'd'.repeat(64), changes: [{ type: 'updated', resolutionStatus: 'updated',
        previous: { value: 'Original' }, current: { id: fieldId, value: 'New source', path: ['body'] },
        translation: { status: 'available', value: 'Nouveau' } }] });
    var html = h.element('.editor-translation-comparison').value;
    assert(html.includes('translationfieldupdated'));
    assert(html.includes('translationsourceunknown'));
    assert(html.includes('editor-translation-save-field'));
  });

  it('saves one field with its observed value and source snapshot without losing other drafts', function() {
    var h = harness(), fieldId = 'c'.repeat(64), snapshot = 'd'.repeat(64);
    h.view.compare({ currentTarget: { 'copy-id': 'b'.repeat(24), 'copy-title': 'French' } });
    h.requests[0].success({ baselineAvailable: true, sourceChanged: true, canUpdate: true, sourceSnapshot: snapshot,
      changes: [{ type: 'changed', current: { id: fieldId, value: 'New source', path: ['body'] },
        previous: { value: 'Old source' }, translation: { status: 'available', value: 'Ancien' } }] });
    assert(h.element('.editor-translation-comparison').value.includes('editor-translation-save-field'));
    var shown = '', status = '', section = { find: function(selector) {
      return selector === '.editor-translation-field-value' ? { val: function() { return 'Nouveau'; } } :
        { text: function(value) { if (selector === '.translation-current-value') shown = value; else status = value; } };
    } };
    var event = { currentTarget: { 'field-id': fieldId, section: section } };
    h.view.saveField(event); h.view.saveField(event);
    assert.strictEqual(h.requests.length, 2);
    assert.deepStrictEqual(JSON.parse(h.requests[1].options.data), {
      fieldId: fieldId, sourceSnapshot: snapshot, expected: 'Ancien', value: 'Nouveau'
    });
    h.requests[1].success({ success: true }); h.requests[1].complete();
    assert.strictEqual(shown, 'Nouveau');
    assert.strictEqual(status, 'app.translationfieldrefresh');
    assert.strictEqual(h.view.fieldValues[fieldId], 'Nouveau');
    assert.strictEqual(h.element('.editor-translation-message').value, 'app.translationsavedfield');
  });

  it('prevents closing or switching while field edits are unsaved and allows explicit discard', function() {
    var h = harness(), fieldId = 'c'.repeat(64), snapshot = 'd'.repeat(64);
    h.view.compare({ currentTarget: { 'copy-id': 'b'.repeat(24), 'copy-title': 'French' } });
    h.requests[0].success({ baselineAvailable: true, sourceChanged: true, canUpdate: true, sourceSnapshot: snapshot,
      changes: [{ type: 'changed', current: { id: fieldId, value: 'New source', path: ['body'] },
        previous: { value: 'Old source' }, translation: { status: 'available', value: 'Ancien' } }] });
    h.view.onFieldInput({ currentTarget: { 'field-id': fieldId, value: 'Unsaved' } });
    assert.strictEqual(h.view.dirty, true);
    assert.strictEqual(h.element('.translation-management-transfer button').disabled, true);
    h.view.exportTranslation(); h.view.importTranslation();
    assert.strictEqual(h.downloads.length, 0);
    h.view.load();
    assert.strictEqual(h.requests.length, 1);
    assert.strictEqual(h.element('.editor-translation-discard').disabled, false);
    h.view.discardDrafts();
    assert.strictEqual(h.view.dirty, false);
    assert.strictEqual(h.element('.editor-translation-field-value[data-field-id="' + fieldId + '"]').value, 'Ancien');
    assert.strictEqual(h.element('.editor-translation-discard').disabled, true);
    assert.strictEqual(h.element('.translation-management-transfer button').disabled, false);
  });

  it('keeps late comparison results disabled during a transfer', function() {
    var h = harness();
    h.view.compare({ currentTarget: { 'copy-id': 'b'.repeat(24), 'copy-title': 'French' } });
    h.element('.editor-document-translation-format').value = 'json';
    h.view.exportTranslation();
    h.requests[0].success({ baselineAvailable: true, sourceChanged: true, canUpdate: true,
      sourceSnapshot: 'd'.repeat(64), changes: [{ type: 'changed',
        current: { id: 'c'.repeat(64), value: 'New source', path: ['body'] },
        previous: { value: 'Old source' }, translation: { status: 'available', value: 'Ancien' } }] });
    assert.strictEqual(h.element('.translation-management-transfer input, .translation-management-transfer select, .editor-translation-save-field, .editor-translation-field-value').disabled, true);
    h.downloads[0].options.success();
    assert.strictEqual(h.element('.translation-management-transfer input, .translation-management-transfer select, .editor-translation-save-field, .editor-translation-field-value').disabled, false);
  });

  it('marks a displayed field status unverified if a save fails', function() {
    var h = harness(), fieldId = 'c'.repeat(64), status = '';
    h.view.compare({ currentTarget: { 'copy-id': 'b'.repeat(24), 'copy-title': 'French' } });
    h.requests[0].success({ baselineAvailable: true, canUpdate: true, sourceSnapshot: 'd'.repeat(64),
      changes: [{ type: 'updated', resolutionStatus: 'updated',
        current: { id: fieldId, value: 'New source', path: ['body'] },
        translation: { status: 'available', value: 'Nouveau' } }] });
    var section = { find: function(selector) {
      return selector === '.editor-translation-field-value' ? { val: function() { return 'Revised'; } } :
        { text: function(value) { status = value; } };
    } };
    h.view.saveField({ currentTarget: { 'field-id': fieldId, section: section } });
    h.requests[1].failure({ responseJSON: { message: 'Field saved but status not recorded' } });
    assert.strictEqual(status, 'app.translationfieldunverified');
    assert.strictEqual(h.element('.editor-translation-message').value, 'Field saved but status not recorded');
  });
});
