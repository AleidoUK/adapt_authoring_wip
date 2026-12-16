// LICENCE https://github.com/adaptlearning/adapt_authoring/blob/master/LICENSE
define(function(require) {
  var OriginView = require('core/views/originView');
  var Origin = require('core/origin');
  var Helpers = require('core/helpers');

  var EXTENSION_LABELS = {
    glossary: 'Glossary',
    resources: 'Resources'
  };

  var EXTENSION_CSV_COLUMNS = {
    glossary: 'term, description',
    resources: 'title, _type, description, _link, filename, _isGlobal, _forceDownload, _id'
  };

  // schema key used for each extension's fieldset in the course Project Settings form
  var EXTENSION_SETTINGS_KEYS = {
    glossary: '_glossary',
    resources: '_resources'
  };

  var DataImportView = OriginView.extend({

    tagName: 'div',
    className: 'data-import-view',

    events: {
      'change .data-import-file': 'onFileSelected',
      'click .data-import-btn': 'onImportClick',
      'click .data-import-settings-link': 'onSettingsLinkClick',
      'change .data-translation-client': 'onTranslationClientChange',
      'change .data-translation-target': 'loadTranslationGlossaries',
      'change .data-translation-format': 'onTranslationFormatChange',
      'change .data-translation-document': 'onTranslationDocumentSelected',
      'change .data-translation-consent': 'updateTranslationControls',
      'click .data-translation-run': 'translateText',
      'click .data-translation-document-run': 'translateDocument',
      'click .data-translation-storage-save': 'saveDocumentStorage',
      'click .data-translation-copy-text': 'copyTranslatedText',
      'click .data-translation-copy-html': 'copyTranslatedHtml'
    },

    initialize: function(options) {
      this.courseId = this.model ? this.model.get('courseId') : (options && options.courseId);
      this.translatorOnly = !!(options && options.translatorOnly);

      var enabledExtensions = (Origin.editor.data.config && Origin.editor.data.config.get('_enabledExtensions')) || {};
      this.extensions = ['glossary', 'resources'].filter(function(key) {
        return !!enabledExtensions[key];
      });

      OriginView.prototype.initialize.apply(this, arguments);
    },

    preRender: function() {
      this.setViewToReady();
    },

    postRender: function() {
      if (this.translatorOnly) {
        this.$('.data-import-sections').remove();
        if (!Origin.constants || Origin.constants.enableAITranslation !== true) {
          this.$('.data-import-translator').remove();
          return;
        }
        this.$('.data-import-translator').prop('hidden', false);
        this.initializeTranslator();
        return;
      }
      this.$('.data-import-translator').remove();
      this.renderSections();
    },

    translationUrl: function() {
      return 'ai-translation/' + encodeURIComponent(Origin.sessionModel.get('tenantId')) +
        '/utility/' + encodeURIComponent(this.courseId);
    },

    initializeTranslator: function() {
      if (!Origin.constants || Origin.constants.enableAITranslation !== true) return;
      this.$('.data-import-translator').prop('hidden', false);
      this.sourceLanguage = String(Origin.editor.data.config.get('_defaultLanguage') || '');
      this.glossariesReady = false;
      this.$('.data-translation-source-language').text(this.sourceLanguage || '-');
      this.$('.data-translation-glossary').append($('<option>').val('').text(Origin.l10n.t('app.aiglossarynone')));
      this.onTranslationFormatChange();
      this.updateTranslationControls();
      this.setTranslationStatus(Origin.l10n.t('app.datatranslatorselectclient'));
      this.loadTranslationClients();
      this.loadStorageManagementAccess();
    },

    loadTranslationClients: function() {
      var self = this;
      this.translationRequest = $.ajax({ url: this.translationUrl() + '/clients', type: 'GET', cache: false })
        .done(function(result) {
          if (self.disposed) return;
          if (!result || !Array.isArray(result.clients) || result.clients.some(function(client) {
            return !client || typeof client.name !== 'string' || typeof client.documentsEnabled !== 'boolean';
          })) {
            return self.showTranslationError({ responseJSON: { message: Origin.l10n.t('app.errorgeneric') } });
          }
          var select = self.$('.data-translation-client').empty();
          $('<option>').val('').text(Origin.l10n.t('app.aitranslationselectclient')).appendTo(select);
          (result.clients || []).forEach(function(client) {
            $('<option>').val(client.name).text(client.name).data('documentsEnabled', client.documentsEnabled).appendTo(select);
          });
          self.setTranslationStatus(result.clients && result.clients.length ?
            '' : Origin.l10n.t('app.datatranslatornoclients'));
          self.updateTranslationControls();
        }).fail(function(response) {
          if (!self.disposed) self.showTranslationError(response);
        });
    },

    onTranslationClientChange: function() {
      this.$('.data-translation-source-storage, .data-translation-target-storage').val('');
      this.storageStatus('');
      this.$('.data-translation-storage-admin').prop('hidden',
        !this.canManageStorage || !this.$('.data-translation-client').val());
      this.loadTranslationGlossaries();
      this.updateDocumentSupport();
    },

    loadStorageManagementAccess: function() {
      var self = this;
      this.storageAccessRequest = $.ajax({
        url: 'ai-translation/' + encodeURIComponent(Origin.sessionModel.get('tenantId')) + '/availability',
        type: 'GET', cache: false
      }).done(function() {
        if (self.disposed) return;
        self.canManageStorage = true;
        self.$('.data-translation-storage-admin').prop('hidden', !self.$('.data-translation-client').val());
      }).fail(function(response, status) {
        if (!self.disposed && status !== 'abort' && response.status !== 403) self.showTranslationError(response);
      });
    },

    storageStatus: function(message, error) {
      this.$('.data-translation-storage-status').text(message).toggleClass('error', !!error).prop('hidden', !message);
    },

    saveDocumentStorage: function() {
      if (this.translationBusy || !this.canManageStorage) return;
      var client = this.$('.data-translation-client').val();
      var source = this.$('.data-translation-source-storage').val().trim();
      var target = this.$('.data-translation-target-storage').val().trim();
      if (!client || !source || !target) {
        return this.storageStatus(Origin.l10n.t('app.datatranslatorstorageinvalid'), true);
      }
      var self = this;
      this.storageStatus('');
      this.updateTranslationControls(true);
      this.storageRequest = $.ajax({
        url: 'ai-translation/' + encodeURIComponent(Origin.sessionModel.get('tenantId')) +
          '/clients/' + encodeURIComponent(client) + '/document-storage',
        type: 'POST',
        contentType: 'application/json',
        data: JSON.stringify({ sourceContainerSas: source, targetContainerSas: target })
      }).done(function() {
        if (self.disposed) return;
        self.$('.data-translation-source-storage, .data-translation-target-storage').val('');
        self.$('.data-translation-client option:selected').data('documentsEnabled', true);
        self.updateTranslationControls(false);
        self.updateDocumentSupport();
        self.setTranslationStatus('');
        self.storageStatus(Origin.l10n.t('app.datatranslatorstoragesaved'));
      }).fail(function(response, status) {
        if (self.disposed || status === 'abort') return;
        self.$('.data-translation-source-storage, .data-translation-target-storage').val('');
        self.updateTranslationControls(false);
        self.storageStatus(response.responseJSON && response.responseJSON.message || Origin.l10n.t('app.errorgeneric'), true);
      });
    },

    loadTranslationGlossaries: function() {
      var self = this;
      var client = this.$('.data-translation-client').val();
      var target = this.$('.data-translation-target').val().trim();
      var select = this.$('.data-translation-glossary').empty()
        .append($('<option>').val('').text(Origin.l10n.t('app.aiglossarynone')));
      this.glossariesReady = !client || !target;
      if (this.glossaryRequest) this.glossaryRequest.abort();
      if (!client || !target || !this.sourceLanguage) return;
      this.glossariesReady = false;
      this.glossaryRequest = $.ajax({
        url: this.translationUrl() + '/clients/' + encodeURIComponent(client) + '/glossaries',
        type: 'GET',
        cache: false,
        data: { sourceLanguage: this.sourceLanguage, targetLanguage: target }
      }).done(function(result) {
        if (self.disposed || self.$('.data-translation-client').val() !== client ||
            self.$('.data-translation-target').val().trim() !== target) return;
        if (!result || !Array.isArray(result.glossaries)) {
          self.glossariesReady = false;
          return self.setTranslationStatus(Origin.l10n.t('app.aiglossaryunavailable'));
        }
        result.glossaries.forEach(function(item) {
          $('<option>').val(item.name).text(item.name).appendTo(select);
        });
        self.glossariesReady = true;
      }).fail(function(response, status) {
        if (!self.disposed && status !== 'abort') {
          self.glossariesReady = false;
          self.showTranslationError(response);
        }
      });
    },

    onTranslationFormatChange: function() {
      var html = this.$('.data-translation-format').val() === 'html';
      this.$('.data-translation-text-field').prop('hidden', html);
      this.$('.data-translation-html-field').prop('hidden', !html);
      this.$('.data-translation-text-result').prop('hidden', html || !this.hasTextResult);
      this.$('.data-translation-html-result').prop('hidden', !html || !this.hasHtmlResult);
    },

    onTranslationDocumentSelected: function() {
      this.updateTranslationControls();
    },

    updateDocumentSupport: function() {
      var client = this.$('.data-translation-client option:selected');
      var enabled = !!client.data('documentsEnabled');
      this.$('.data-translation-document-run').prop('hidden', !enabled);
      if (!enabled && client.val()) {
        this.setTranslationStatus(Origin.l10n.t('app.datatranslatordocumentunavailable'));
      }
      this.updateTranslationControls();
    },

    updateTranslationControls: function(busy) {
      if (typeof busy === 'boolean') this.translationBusy = busy;
      this.$('.data-translation-client, .data-translation-target, .data-translation-glossary, ' +
        '.data-translation-format, .data-translation-text, .data-translation-html, .data-translation-consent')
        .prop('disabled', !!this.translationBusy);
      var ready = !this.translationBusy &&
        !!this.$('.data-translation-client').val() &&
        !!this.$('.data-translation-target').val().trim() &&
        this.$('.data-translation-consent').prop('checked');
      this.$('.data-translation-run').prop('disabled', !ready || !this.glossariesReady);
      var client = this.$('.data-translation-client option:selected');
      var hasFile = !!this.$('.data-translation-document').prop('files').length;
      this.$('.data-translation-document').prop('disabled', !!this.translationBusy || !client.data('documentsEnabled'));
      this.$('.data-translation-document-run').prop('disabled', !ready || !client.data('documentsEnabled') || !hasFile);
      this.$('.data-translation-copy-text').prop('disabled', !!this.translationBusy || !this.hasTextResult);
      this.$('.data-translation-copy-html').prop('disabled', !!this.translationBusy || !this.hasHtmlResult);
      this.$('.data-translation-source-storage, .data-translation-target-storage, .data-translation-storage-save')
        .prop('disabled', !!this.translationBusy);
    },

    setTranslationStatus: function(message, error) {
      this.$('.data-translation-status').text(message).toggleClass('error', !!error).prop('hidden', !message);
    },

    showTranslationError: function(response) {
      var body = response && response.responseJSON || {};
      this.setTranslationStatus(body.message || Origin.l10n.t('app.errorgeneric'), true);
    },

    sanitizeHtml: function(html) {
      var allowed = ['A', 'B', 'BR', 'EM', 'I', 'LI', 'OL', 'P', 'STRONG', 'TABLE', 'TBODY', 'TD', 'TH', 'THEAD', 'TR', 'U', 'UL'];
      var parsed = new DOMParser().parseFromString(html || '', 'text/html');
      var walker = parsed.createTreeWalker(parsed.body, NodeFilter.SHOW_COMMENT);
      var comments = [];
      while (walker.nextNode()) comments.push(walker.currentNode);
      comments.forEach(function(node) { node.parentNode.removeChild(node); });
      Array.from(parsed.body.querySelectorAll('script,style,iframe,object,embed,svg,math')).forEach(function(node) {
        node.remove();
      });
      Array.from(parsed.body.querySelectorAll('*')).forEach(function(node) {
        Array.from(node.attributes).forEach(function(attribute) {
          var name = attribute.name.toLowerCase();
          var value = attribute.value.trim();
          if (name === 'href' && node.tagName === 'A' &&
              /^(?:https?:|mailto:|\/|#)/i.test(value) && !/^javascript:/i.test(value)) return;
          if (['aria-label', 'title'].includes(name)) return;
          node.removeAttribute(attribute.name);
        });
        if (allowed.includes(node.tagName)) return;
        var parent = node.parentNode;
        if (!parent) return;
        while (node.firstChild) parent.insertBefore(node.firstChild, node);
        parent.removeChild(node);
      });
      return parsed.body.innerHTML;
    },

    translationBody: function(text, format) {
      var client = this.$('.data-translation-client').val();
      var target = this.$('.data-translation-target').val().trim();
      var consent = this.$('.data-translation-consent').prop('checked');
      var glossaryName = this.$('.data-translation-glossary').val();
      if (!client || !this.sourceLanguage || !target || !consent || !this.glossariesReady ||
          !text || !text.trim()) {
        this.setTranslationStatus(Origin.l10n.t('app.datatranslatorinvalid'), true);
        return null;
      }
      var body = {
        client: client,
        sourceLanguage: this.sourceLanguage,
        targetLanguage: target,
        format: format,
        text: text,
        consent: true
      };
      if (glossaryName) body.glossary = glossaryName;
      return body;
    },

    translateText: function() {
      if (this.translationBusy) return;
      var format = this.$('.data-translation-format').val();
      var input = format === 'html' ?
        this.sanitizeHtml(this.$('.data-translation-html').html()) :
        this.$('.data-translation-text').val();
      var body = this.translationBody(input, format);
      if (!body) return;
      var self = this;
      this.updateTranslationControls(true);
      this.setTranslationStatus(Origin.l10n.t('app.datatranslatorworking'));
      this.translationRequest = $.ajax({
        url: this.translationUrl() + '/text',
        type: 'POST',
        contentType: 'application/json',
        data: JSON.stringify(body)
      }).done(function(result) {
        if (self.disposed) return;
        self.updateTranslationControls(false);
        if (!result || typeof result.text !== 'string') {
          return self.setTranslationStatus(Origin.l10n.t('app.errorgeneric'), true);
        }
        if (format === 'html') {
          self.hasHtmlResult = true;
          self.$('.data-translation-html-output').html(self.sanitizeHtml(result.text));
        } else {
          self.hasTextResult = true;
          self.$('.data-translation-output').val(result.text);
        }
        self.onTranslationFormatChange();
        self.setTranslationStatus(Origin.l10n.t('app.datatranslatordone'));
      }).fail(function(response) {
        if (self.disposed) return;
        self.updateTranslationControls(false);
        self.showTranslationError(response);
      });
    },

    copyTranslatedHtml: function() {
      var html = this.sanitizeHtml(this.$('.data-translation-html-output').html());
      if (!html || !Helpers.copyStringToClipboard(html)) {
        return this.setTranslationStatus(Origin.l10n.t('app.datatranslatorcopyerror'), true);
      }
      this.setTranslationStatus(Origin.l10n.t('app.datatranslatordone'));
    },

    copyTranslatedText: function() {
      var text = this.$('.data-translation-output').val();
      if (!text || !Helpers.copyStringToClipboard(text)) {
        return this.setTranslationStatus(Origin.l10n.t('app.datatranslatorcopyerror'), true);
      }
      this.setTranslationStatus(Origin.l10n.t('app.datatranslatordone'));
    },

    translateDocument: function() {
      if (this.translationBusy) return;
      var file = this.$('.data-translation-document').prop('files')[0];
      if (!file) return this.setTranslationStatus(Origin.l10n.t('app.datatranslatorinvalid'), true);
      var body = new FormData();
      body.append('file', file);
      body.append('client', this.$('.data-translation-client').val());
      body.append('sourceLanguage', this.sourceLanguage);
      body.append('targetLanguage', this.$('.data-translation-target').val().trim());
      body.append('consent', this.$('.data-translation-consent').prop('checked') ? 'true' : 'false');
      var glossaryName = this.$('.data-translation-glossary').val();
      if (glossaryName) body.append('glossary', glossaryName);
      if (!this.$('.data-translation-client').val() || !this.sourceLanguage ||
          !this.$('.data-translation-target').val().trim() ||
          !this.$('.data-translation-consent').prop('checked') || !this.glossariesReady) {
        return this.setTranslationStatus(Origin.l10n.t('app.datatranslatorinvalid'), true);
      }
      var self = this;
      this.updateTranslationControls(true);
      this.setTranslationStatus(Origin.l10n.t('app.datatranslatorworking'));
      var xhr = this.translationRequest = new XMLHttpRequest();
      xhr.open('POST', this.translationUrl() + '/document');
      xhr.responseType = 'blob';
      xhr.setRequestHeader('X-Requested-With', 'XMLHttpRequest');
      xhr.onload = function() {
        if (self.disposed) return;
        if (xhr.status < 200 || xhr.status >= 300) {
          var fallback = Origin.l10n.t(!xhr.status || [502, 503, 504].includes(xhr.status) ?
            'app.datatranslatordocumentdisconnected' : 'app.errorgeneric');
          if (!xhr.response) {
            self.updateTranslationControls(false);
            return self.setTranslationStatus(fallback, true);
          }
          var reader = new FileReader();
          reader.onload = function() {
            if (self.disposed) return;
            self.updateTranslationControls(false);
            var message;
            try { message = JSON.parse(reader.result).message; }
            catch (error) { message = ''; }
            self.setTranslationStatus(message || fallback, true);
          };
          reader.onerror = function() {
            if (self.disposed) return;
            self.updateTranslationControls(false);
            self.setTranslationStatus(fallback, true);
          };
          reader.readAsText(xhr.response);
          return;
        }
        var disposition = xhr.getResponseHeader('Content-Disposition') || '';
        var filenameMatch = disposition.match(/filename\*=UTF-8''([^;]+)|filename="?([^";]+)"?/i);
        var filename = file.name;
        if (filenameMatch) {
          try { filename = decodeURIComponent(filenameMatch[1] || filenameMatch[2]); }
          catch (error) { filename = filenameMatch[2] || file.name; }
        }
        var download = document.createElement('a');
        var url = URL.createObjectURL(xhr.response);
        download.href = url;
        download.download = filename;
        document.body.appendChild(download);
        download.click();
        download.remove();
        setTimeout(function() { URL.revokeObjectURL(url); }, 1000);
        self.updateTranslationControls(false);
        self.setTranslationStatus(xhr.getResponseHeader('X-Translation-Cleanup-Warning') === 'true' ?
          Origin.l10n.t('app.datatranslatordocumentcleanupwarning') :
          Origin.l10n.t('app.datatranslatordocumentcomplete'), xhr.getResponseHeader('X-Translation-Cleanup-Warning') === 'true');
      };
      xhr.onerror = xhr.ontimeout = function() {
        if (self.disposed) return;
        self.updateTranslationControls(false);
        self.setTranslationStatus(Origin.l10n.t('app.datatranslatordocumentdisconnected'), true);
      };
      xhr.send(body);
    },

    renderSections: function() {
      var self = this;
      var $container = this.$('.data-import-sections');

      $container.empty();

      if (!this.extensions.length) {
        $container.append('<p class="data-import-none field-help">' + Origin.l10n.t('app.dataimportnoextensions') + '</p>');
        return;
      }

      this.extensions.forEach(function(extensionKey) {
        $container.append(self.renderSection(extensionKey));
      });
    },

    renderSection: function(extensionKey) {
      var label = EXTENSION_LABELS[extensionKey];
      var columns = EXTENSION_CSV_COLUMNS[extensionKey];

      var html = '<fieldset class="fieldset-' + extensionKey + ' data-import-section" data-key="' + extensionKey + '">' +
        '<div class="legend"><legend>' + this.escapeHtml(label) + '</legend></div>' +

        '<div class="field" data-type="">' +
        '<label>' + Origin.l10n.t('app.dataimportrequiredcolumns') + '</label>' +
        '<div class="field-editor"><code>' + this.escapeHtml(columns) + '</code></div>' +
        '</div>' +

        '<div class="field" data-type="">' +
        '<div class="field-editor">' +
        '<a class="data-import-template-link" href="api/extension/' + extensionKey + '/import/template" download="' + extensionKey + '-import-template.csv">' + Origin.l10n.t('app.dataimportdownloadtemplate') + '</a>' +
        ' &middot; ' +
        '<a class="data-import-settings-link" href="#" data-extension="' + extensionKey + '">' + Origin.l10n.t('app.dataimportjumptosettings') + '</a>' +
        '</div>' +
        '</div>' +

        '<form class="data-import-form" data-extension="' + extensionKey + '" enctype="multipart/form-data">' +
        '<div class="field" data-type="">' +
        '<label>' + Origin.l10n.t('app.dataimportfile') + '</label>' +
        '<div class="field-editor"><input type="file" name="file" class="data-import-file" accept=".csv" data-extension="' + extensionKey + '"></div>' +
        '</div>' +
        '<div class="field" data-type="">' +
        '<label>' + Origin.l10n.t('app.dataimportmode') + '</label>' +
        '<div class="field-editor">' +
        '<select class="data-import-mode" name="mode" data-extension="' + extensionKey + '">' +
        '<option value="append">' + Origin.l10n.t('app.dataimportappend') + '</option>' +
        '<option value="replace">' + Origin.l10n.t('app.dataimportreplace') + '</option>' +
        '</select>' +
        '</div>' +
        '</div>' +
        '<div class="field" data-type="">' +
        '<div class="field-editor"><button type="button" class="btn btn-secondary data-import-btn" data-extension="' + extensionKey + '" disabled>' + Origin.l10n.t('app.dataimportbutton') + '</button></div>' +
        '</div>' +
        '</form>' +

        '<div class="field" data-type="">' +
        '<div class="field-editor"><div class="data-import-feedback" data-extension="' + extensionKey + '"></div></div>' +
        '</div>' +
        '</fieldset>';

      return html;
    },

    onSettingsLinkClick: function(e) {
      e.preventDefault();

      var extensionKey = this.$(e.currentTarget).attr('data-extension');
      var settingsKey = EXTENSION_SETTINGS_KEYS[extensionKey];

      if (settingsKey) {
        sessionStorage.setItem('scaffoldScrollToKey', settingsKey);
      }
      Origin.router.navigateTo('editor/' + this.courseId + '/settings');
    },

    onFileSelected: function(e) {
      var $target = this.$(e.currentTarget);
      var extensionKey = $target.attr('data-extension');
      var hasFile = !!(e.target.files && e.target.files.length);

      this.$('.data-import-btn[data-extension="' + extensionKey + '"]').prop('disabled', !hasFile);
    },

    onImportClick: function(e) {
      var $btn = this.$(e.currentTarget);
      var extensionKey = $btn.attr('data-extension');
      var $form = this.$('.data-import-form[data-extension="' + extensionKey + '"]');
      var mode = this.$('.data-import-mode[data-extension="' + extensionKey + '"]').val();
      var label = EXTENSION_LABELS[extensionKey];
      var isReplace = (mode === 'replace');
      var self = this;

      Origin.Notify.confirm({
        type: 'warning',
        title: Origin.l10n.t('app.dataimportconfirmtitle'),
        text: isReplace ?
          Origin.l10n.t('app.dataimportconfirmreplace', { extension: label }) :
          Origin.l10n.t('app.dataimportconfirmappend', { extension: label }),
        destructive: isReplace,
        callback: function(confirmed) {
          if (confirmed) {
            self.performImport(extensionKey, $form);
          }
        }
      });
    },

    performImport: function(extensionKey, $form) {
      var self = this;
      var $feedback = this.$('.data-import-feedback[data-extension="' + extensionKey + '"]');
      var $btn = this.$('.data-import-btn[data-extension="' + extensionKey + '"]');

      $feedback.removeClass('error success').text(Origin.l10n.t('app.dataimportinprogress'));
      $btn.prop('disabled', true);

      $form.ajaxSubmit({
        url: 'api/extension/' + extensionKey + '/import/' + this.courseId,
        type: 'POST',
        dataType: 'json',

        success: function(response) {
          $btn.prop('disabled', false);

          var message = Origin.l10n.t('app.dataimportsuccess', {
            imported: response.imported,
            total: response.total
          });
          if (response.skipped) {
            message += ' ' + Origin.l10n.t('app.dataimportskipped', { skipped: response.skipped });
          }
          $feedback.addClass('success').removeClass('error').text(message);
        },

        error: function(xhr) {
          $btn.prop('disabled', false);
          var message = (xhr.responseJSON && xhr.responseJSON.message) || Origin.l10n.t('app.dataimporterror');
          $feedback.addClass('error').removeClass('success').text(message);
        }
      });
    },

    escapeHtml: function(str) {
      if (str === null || typeof str === 'undefined') {
        return '';
      }
      return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
    },

    remove: function() {
      this.disposed = true;
      if (this.translationRequest) this.translationRequest.abort();
      if (this.glossaryRequest) this.glossaryRequest.abort();
      if (this.storageRequest) this.storageRequest.abort();
      if (this.storageAccessRequest) this.storageAccessRequest.abort();
      OriginView.prototype.remove.apply(this, arguments);
    }

  }, {
    template: 'dataImport'
  });

  return DataImportView;
});
