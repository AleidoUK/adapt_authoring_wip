define(function(require) {
  var Origin = require('core/origin');
  var OriginView = require('core/views/originView');
  var ContentPreviewView = require('modules/lightCourseEditor/views/lightCourseReadView');
  var exportWord = require('modules/lightCourseEditor/wordExport');

  return OriginView.extend({
    events: {
      'click .editor-document-storyboard': 'exportStoryboard',
      'click .editor-document-preview': 'showContentPreview',
      'click .editor-document-audio': 'exportAudio'
    },

    postRender: function() {
      var extensions = Origin.editor.data.config.get('_enabledExtensions') || {};
      var audioEnabled = Object.keys(extensions).some(function(key) {
        var extension = extensions[key];
        return (typeof extension === 'string' ? extension : extension && extension.targetAttribute) === '_audio';
      });
      this.$('.editor-document-audio-section').prop('hidden', !audioEnabled);
      this.setViewToReady();
    },

    baseUrl: function() {
      return 'document-export/' + encodeURIComponent(Origin.sessionModel.get('tenantId')) + '/' +
        encodeURIComponent(this.model.get('_id')) + '/';
    },

    exportStoryboard: function() {
      this.exportDocument('storyboard.docx');
    },

    exportAudio: function() {
      this.exportDocument('audio-script.docx');
    },

    exportDocument: function(path) {
      if (this.busy) return;
      var self = this;
      this.busy = true;
      this.$('button').prop('disabled', true);
      this.$('select').prop('disabled', true);
      this.$('.editor-document-status').prop('hidden', true);
      this.request = exportWord(this.model, {
        url: this.baseUrl() + path,
        isDisposed: function() { return self.disposed; },
        success: function() { self.setBusy(false); },
        error: function(response) {
          self.setBusy(false);
          var data = response && response.responseJSON || {};
          self.$('.editor-document-status').text(data.message || Origin.l10n.t('app.errorgeneric')).prop('hidden', false);
        }
      });
    },

    setBusy: function(busy) {
      this.busy = busy;
      this.$('button').prop('disabled', busy);
      this.$('select').prop('disabled', busy);
      this.$('input').prop('disabled', busy);
    },

    showContentPreview: function() {
      if (this.busy) return;
      var course = this.model, url = this.baseUrl() + 'content-preview';
      Origin.trigger('modal:onCancel');
      Origin.trigger('modal:open', ContentPreviewView, {
        title: Origin.l10n.t('app.contentpreview'),
        model: course,
        _shouldShowDoneButton: false,
        sourceUrl: url,
        prepare: function(callback) { callback(); }
      });
    },

    getData: function() { return {}; },

    remove: function() {
      this.disposed = true;
      if (this.request) this.request.abort();
      OriginView.prototype.remove.apply(this, arguments);
    }
  }, { template: 'editorDocumentExport' });
});
