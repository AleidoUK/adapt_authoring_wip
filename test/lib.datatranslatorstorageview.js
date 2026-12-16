var assert = require('assert');
var fs = require('fs');
var path = require('path');
var vm = require('vm');

function harness() {
  var elements = {}, requests = [], downloads = [], readers = [];
  function element(selector) {
    return elements[selector] || (elements[selector] = {
      val: function(value) { if (arguments.length) { this.value = value; return this; } return this.value; },
      prop: function(key, value) { if (arguments.length === 1) return this[key]; this[key] = value; return this; },
      data: function(key, value) { if (arguments.length === 1) return this[key]; this[key] = value; return this; },
      text: function(value) { this.value = value; return this; },
      toggleClass: function() { return this; }
    });
  }
  var $ = { ajax: function(options) {
    var request = { options: options,
      done: function(callback) { this.success = callback; return this; },
      fail: function(callback) { this.failure = callback; return this; }
    };
    requests.push(request);
    return request;
  } };
  var origin = { sessionModel: { get: function() { return 'tenant'; } },
    l10n: { t: function(key) { return key; } } };
  var dependencies = {
    'core/origin': origin,
    'core/views/originView': { extend: function(proto) { return proto; } },
    'core/helpers': {}
  };
  var filename = path.join(__dirname, '../frontend/src/modules/dataImport/views/dataImportView.js');
  var proto;
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
    define: function(factory) { proto = factory(function(name) { return dependencies[name]; }); }, $: $,
    XMLHttpRequest: function() {
      requests.push(this);
      this.headers = {};
      this.open = function(method, url) { this.method = method; this.url = url; };
      this.setRequestHeader = function(name, value) { this.headers[name] = value; };
      this.getResponseHeader = function(name) { return this.responseHeaders && this.responseHeaders[name]; };
      this.send = function(body) { this.body = body; };
      this.abort = function() { this.aborted = true; };
    },
    FormData: function() {
      this.fields = {};
      this.append = function(name, value) { this.fields[name] = value; };
    },
    FileReader: function() {
      readers.push(this);
      this.readAsText = function(blob) { this.blob = blob; };
    },
    URL: {
      createObjectURL: function(blob) { downloads.push({ blob: blob }); return 'blob:document'; },
      revokeObjectURL: function() {}
    },
    document: {
      createElement: function() {
        return { click: function() { downloads[downloads.length - 1].filename = this.download; }, remove: function() {} };
      },
      body: { appendChild: function() {} }
    },
    setTimeout: function(callback) { callback(); }
  }, { filename: filename });
  var view = Object.create(proto);
  view.$ = element;
  view.updateTranslationControls = function(busy) { this.translationBusy = busy; };
  view.updateDocumentSupport = function() { this.supportUpdated = true; };
  view.loadTranslationGlossaries = function() {};
  return { view: view, element: element, requests: requests, downloads: downloads, readers: readers };
}

describe('Azure translator document storage controls', function() {
  it('only displays storage controls after admin authorization and client selection', function() {
    var h = harness();
    h.element('.data-translation-client').value = 'ludian';
    h.view.loadStorageManagementAccess();
    h.requests[0].failure({ status: 403 }, 'error');
    assert(!h.view.canManageStorage);
    h.view.loadStorageManagementAccess();
    h.requests[1].success();
    assert.strictEqual(h.view.canManageStorage, true);
    assert.strictEqual(h.element('.data-translation-storage-admin').hidden, false);
    h.element('.data-translation-client').value = '';
    h.view.onTranslationClientChange();
    assert.strictEqual(h.element('.data-translation-storage-admin').hidden, true);
  });

  describe('Azure translator document downloads', function() {
    function prepare(h) {
      h.element('.data-translation-client').value = 'ludian';
      h.element('.data-translation-target').value = 'fr';
      h.element('.data-translation-consent').checked = true;
      h.element('.data-translation-document').files = [{ name: 'source.docx' }];
      h.view.sourceLanguage = 'en';
      h.view.glossariesReady = true;
      h.view.courseId = 'course';
    }

    it('uploads with a binary-safe request and downloads the translated document', function() {
      var h = harness();
      prepare(h);
      h.view.translateDocument();
      var request = h.requests[0], blob = {};
      assert.strictEqual(request.method, 'POST');
      assert.strictEqual(request.url, 'ai-translation/tenant/utility/course/document');
      assert.strictEqual(request.responseType, 'blob');
      assert.strictEqual(request.body.fields.client, 'ludian');
      assert.strictEqual(h.view.translationBusy, true);
      request.status = 200;
      request.response = blob;
      request.responseHeaders = {
        'Content-Disposition': "attachment; filename*=UTF-8''translated%20file.docx",
        'X-Translation-Cleanup-Warning': 'true'
      };
      request.onload();
      assert.strictEqual(h.downloads[0].blob, blob);
      assert.strictEqual(h.downloads[0].filename, 'translated file.docx');
      assert.strictEqual(h.view.translationBusy, false);
      assert.strictEqual(h.element('.data-translation-status').value, 'app.datatranslatordocumentcleanupwarning');
    });

    it('shows JSON errors from Blob responses without starting a download', function() {
      var h = harness();
      prepare(h);
      h.view.translateDocument();
      h.requests[0].status = 422;
      h.requests[0].response = {};
      h.requests[0].onload();
      assert.strictEqual(h.view.translationBusy, true);
      h.readers[0].result = JSON.stringify({ message: 'Document storage unavailable.' });
      h.readers[0].onload();
      assert.strictEqual(h.element('.data-translation-status').value, 'Document storage unavailable.');
      assert.strictEqual(h.view.translationBusy, false);
      assert.strictEqual(h.downloads.length, 0);
    });

    it('warns about a possibly running Azure job after a network failure', function() {
      var h = harness();
      prepare(h);
      h.view.translateDocument();
      h.requests[0].onerror();
      assert.strictEqual(h.view.translationBusy, false);
      assert.strictEqual(h.element('.data-translation-status').value, 'app.datatranslatordocumentdisconnected');
    });
  });

  it('updates the selected client and enables document support after saving', function() {
    var h = harness();
    h.view.canManageStorage = true;
    h.element('.data-translation-client').value = 'ludian';
    h.element('.data-translation-source-storage').value = 'source';
    h.element('.data-translation-target-storage').value = 'target';
    h.view.saveDocumentStorage();
    h.view.saveDocumentStorage();
    assert.strictEqual(h.requests.length, 1);
    assert.strictEqual(h.requests[0].options.url, 'ai-translation/tenant/clients/ludian/document-storage');
    assert.deepStrictEqual(JSON.parse(h.requests[0].options.data), {
      sourceContainerSas: 'source', targetContainerSas: 'target'
    });
    h.requests[0].success();
    assert.strictEqual(h.element('.data-translation-client option:selected').documentsEnabled, true);
    assert.strictEqual(h.view.translationBusy, false);
    assert.strictEqual(h.view.supportUpdated, true);
    assert.strictEqual(h.element('.data-translation-storage-status').value, 'app.datatranslatorstoragesaved');
    assert.strictEqual(h.element('.data-translation-source-storage, .data-translation-target-storage').value, '');
  });
});
