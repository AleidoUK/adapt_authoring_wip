define(function(require) {
  var Origin = require('core/origin');
  var OriginView = require('core/views/originView');

  function text(key) { return Origin.l10n.t('app.' + key); }

  return OriginView.extend({
    events: {
      'change input[name="language-output-mode"]': 'updateWarnings',
      'change .editor-language-output-version': 'updateWarnings',
      'click .editor-language-output-submit': 'submit'
    },

    preRender: function(options) {
      this.versions = options.versions;
      this.kind = options.kind;
    },

    postRender: function() {
      var self = this, currentId = String(this.model.get('_id'));
      this.versions.forEach(function(version) {
        var label = $('<label>'), checkbox = $('<input>', {
          type: 'checkbox', value: version.id, 'class': 'editor-language-output-version'
        }).prop('checked', version.id === currentId);
        label.append(checkbox).append(document.createTextNode(' ' + version.language + ' - ' + version.title));
        if (version.original) label.append(document.createTextNode(' (' + text('languageoutputoriginal') + ')'));
        if (!version.original && version.sourceChanged !== false) {
          label.append($('<span>').text(' ' + text(version.sourceChanged ? 'languageoutputstale' : 'languageoutputunknown')));
        }
        self.$('.editor-language-output-versions').append(label).append('<br>');
      });
      this.$('.editor-language-output-submit').text(text(this.kind === 'publish' ? 'download' : 'export'));
      this.updateWarnings();
      this.setViewToReady();
    },

    updateWarnings: function() {
      var combined = this.$('input[name="language-output-mode"]:checked').val() === 'combined' &&
        this.$('.editor-language-output-version:checked').length > 1;
      this.$('.editor-language-output-reset').prop('hidden', !combined);
      this.$('.editor-language-output-import').prop('hidden', !combined || this.kind !== 'export');
    },

    setBusy: function(busy) {
      this.busy = busy;
      this.$('button, input').prop('disabled', busy);
      this.$('.editor-language-output-submit').text(text(this.kind === 'publish' ?
        (busy ? 'downloading' : 'download') : (busy ? 'exporting' : 'export')));
      Origin.trigger(busy ? 'modal:disableCancelButton' : 'modal:enableCancelButton');
    },

    message: function(message) {
      this.$('.editor-language-output-status').text(message || '').prop('hidden', !message);
    },

    submit: function(event) {
      event.preventDefault();
      if (this.busy) return;
      var ids = this.$('.editor-language-output-version:checked').map(function() { return this.value; }).get();
      if (!ids.length) return this.message(text('languageoutputselect'));
      var self = this, request = new XMLHttpRequest();
      this.request = request;
      this.setBusy(true);
      this.message(text('languageoutputbuilding'));
      request.open('POST', 'translation-management/' + encodeURIComponent(Origin.sessionModel.get('tenantId')) + '/' +
        encodeURIComponent(this.model.get('_id')) + '/output');
      request.responseType = 'blob';
      request.setRequestHeader('Content-Type', 'application/json');
      request.onload = function() {
        if (self.disposed) return;
        if (request.status < 200 || request.status >= 300) {
          var reader = new FileReader();
          reader.onload = function() {
            if (self.disposed) return;
            var message;
            try { message = JSON.parse(reader.result).message; } catch (error) { message = text('errorgeneric'); }
            self.setBusy(false);
            self.message(message || text('errorgeneric'));
          };
          reader.onerror = function() {
            if (self.disposed) return;
            self.setBusy(false);
            self.message(text('errorgeneric'));
          };
          reader.readAsText(request.response);
          return;
        }
        var disposition = request.getResponseHeader('Content-Disposition') || '';
        var match = /filename="([^"]+)"/i.exec(disposition) || /filename=([^;\s]+)/i.exec(disposition);
        if (!match) {
          self.setBusy(false);
          return self.message(text('errorgeneric'));
        }
        var url = URL.createObjectURL(request.response), link = document.createElement('a');
        link.href = url;
        link.download = match[1];
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        setTimeout(function() { URL.revokeObjectURL(url); }, 1000);
        self.setBusy(false);
        Origin.trigger('modal:onCancel');
      };
      request.onerror = function() {
        if (self.disposed) return;
        self.setBusy(false);
        self.message(text('errorgeneric'));
      };
      request.send(JSON.stringify({ kind: this.kind, mode: this.$('input[name="language-output-mode"]:checked').val(), ids: ids }));
    },

    getData: function() { return {}; },

    remove: function() {
      this.disposed = true;
      if (this.request) this.request.abort();
      OriginView.prototype.remove.apply(this, arguments);
    }
  }, { template: 'editorLanguageOutput' });
});
