define(function(require) {
  var Origin = require('core/origin');
  var OriginView = require('core/views/originView');
  var exportWord = require('modules/lightCourseEditor/wordExport');

  function text(key) { return Origin.l10n.t('app.' + key); }

  function location(field) {
    if (!field) return '';
    return (field.location || []).map(function(item) { return item.type + ' ' + item.id; })
      .concat([field.recordType, (field.path || []).join('.')]).filter(Boolean).join(' / ');
  }

  function protectedDescription(parts) {
    parts = parts || {};
    function values(items) {
      return items && items.length ? items.join('\n') : text('translationprotectednone');
    }
    var attributes = (parts.attributeTokens || []).reduce(function(all, tokens) { return all.concat(tokens); }, []);
    return text('translationprotectedmarkup') + ':\n' + values(parts.tags) + '\n\n' +
      text('translationprotectedtokens') + ':\n' + values(parts.tokens) + '\n\n' +
      text('translationprotectedattributes') + ':\n' + values(attributes);
  }

  return OriginView.extend({
    events: {
      'click .editor-translation-refresh': 'load',
      'click .editor-translation-open': 'openCopy',
      'click .editor-translation-compare': 'compare',
      'click .editor-translation-edit-record': 'openRecord',
      'click .editor-translation-save-field': 'saveField',
      'input .editor-translation-field-value': 'onFieldInput',
      'click .editor-translation-discard': 'discardDrafts',
      'click .editor-document-translation': 'exportTranslation',
      'click .editor-document-translation-import': 'importTranslation',
      'click .editor-document-import-anyway': 'importAnyway',
      'change .editor-document-translation-file': 'clearImportIssues',
      'input .editor-document-translation-language': 'clearImportIssues',
      'change .editor-document-translation-direction': 'clearImportIssues',
      'click .editor-translation-import-report': 'downloadImportReport',
      'click .editor-document-open-translation': 'openTranslation'
    },

    postRender: function() {
      this.setViewToReady();
      this.load();
    },

    baseUrl: function() {
      return 'translation-management/' + encodeURIComponent(Origin.sessionModel.get('tenantId')) + '/' +
        encodeURIComponent(this.model.get('_id'));
    },

    message: function(value) {
      this.$('.editor-translation-message').text(value || '');
    },

    setTransferBusy: function(busy) {
      this.transferBusy = busy;
      this.updateDirty();
    },

    exportTranslation: function() {
      if (this.transferBusy || this.saving || this.dirty) return;
      var self = this;
      var url = 'document-export/' + encodeURIComponent(Origin.sessionModel.get('tenantId')) + '/' +
        encodeURIComponent(this.model.get('_id')) + '/translation?format=' +
        encodeURIComponent(this.$('.editor-document-translation-format').val());
      this.setTransferBusy(true);
      this.$('.editor-document-status').prop('hidden', true);
      this.transferRequest = exportWord(this.model, {
        url: url,
        isDisposed: function() { return self.disposed; },
        success: function() { self.setTransferBusy(false); },
        error: function(response) {
          self.setTransferBusy(false);
          var data = response && response.responseJSON || {};
          self.$('.editor-document-status').text(data.message || text('errorgeneric')).prop('hidden', false);
        }
      });
    },

    importTranslation: function() {
      this.submitTranslation(false);
    },

    clearImportIssues: function() {
      this.importReview = null;
      this.$('.editor-document-import-issues').empty();
      this.$('.editor-document-import-override').prop('hidden', true);
      this.$('.editor-document-import-confirm').prop('checked', false);
    },

    importAnyway: function() {
      if (!this.$('.editor-document-import-confirm').prop('checked')) {
        return this.$('.editor-document-status').text(text('translationimportconfirmrequired')).prop('hidden', false);
      }
      this.submitTranslation(true);
    },

    submitTranslation: function(override) {
      if (this.transferBusy || this.saving || this.dirty) return;
      var fileInput = this.$('.editor-document-translation-file')[0];
      var file = fileInput && fileInput.files[0];
      var language = this.$('.editor-document-translation-language').val().trim();
      var direction = this.$('.editor-document-translation-direction').val();
      if (!file || !/\.(xlf|xliff|json|csv|docx)$/i.test(file.name) || !language || !['ltr', 'rtl'].includes(direction)) {
        return this.$('.editor-document-status').text(text('translationimportinvalid')).prop('hidden', false);
      }
      if (override && (!this.importReview || this.importReview.file !== file ||
          this.importReview.language !== language || this.importReview.direction !== direction)) {
        this.clearImportIssues();
        return this.$('.editor-document-status').text(text('translationimportreviewagain')).prop('hidden', false);
      }
      this.clearImportIssues();
      var self = this, data = new FormData();
      data.append('file', file);
      data.append('targetLanguage', language);
      data.append('direction', direction);
      if (override) data.append('allowMissingProtected', 'true');
      this.setTransferBusy(true);
      this.$('.editor-document-status').prop('hidden', true);
      this.$('.editor-document-open-translation').prop('hidden', true);
      this.transferRequest = $.ajax({
        url: 'document-import/' + encodeURIComponent(Origin.sessionModel.get('tenantId')) + '/' +
          encodeURIComponent(this.model.get('_id')) + '/translation',
        type: 'POST', data: data, processData: false, contentType: false
      }).done(function(result) {
        if (self.disposed) return;
        self.setTransferBusy(false);
        if (!result || !result.newCourseId) {
          return self.$('.editor-document-status').text(text('errorgeneric')).prop('hidden', false);
        }
        self.translatedCourseId = result.newCourseId;
        self.$('.editor-document-open-translation').prop('hidden', false);
        self.$('.editor-document-status').text(text('translationimported')).prop('hidden', false);
        self.load();
      }).fail(function(response) {
        if (self.disposed) return;
        self.setTransferBusy(false);
        var body = response.responseJSON || {};
        var issues = Array.isArray(body.issues) ? body.issues : [];
        var errors = Array.isArray(body.errors) ? body.errors.filter(function(error) {
          return error.indexOf('Formatting, links or placeholders changed for ') !== 0;
        }) : [];
        if (issues.length) {
          self.$('.editor-document-import-issues').html(Handlebars.templates.editorTranslationImportIssues({
            errors: errors, issues: issues.map(function(issue) {
              return { location: location(issue) + ' / ' + issue.recordId, source: issue.source, target: issue.target,
                expected: protectedDescription(issue.expected), actual: protectedDescription(issue.actual),
                overridable: issue.overridable };
            })
          }));
          if (body.canImportAnyway) {
            self.importReview = { file: file, language: language, direction: direction };
            self.$('.editor-document-import-override').prop('hidden', false);
          }
        }
        self.$('.editor-document-status').text(issues.length ? text('translationimportissuesnotice') :
          body.message || text('errorgeneric')).prop('hidden', false);
      });
    },

    downloadImportReport: function(event) {
      var id = $(event.currentTarget).data('copy-id'), self = this;
      if (!id || this.transferBusy || this.saving || this.dirty) return;
      this.setTransferBusy(true);
      this.transferRequest = exportWord(this.model, {
        url: this.baseUrl() + '/' + encodeURIComponent(id) + '/import-issues',
        isDisposed: function() { return self.disposed; },
        success: function() { self.setTransferBusy(false); },
        error: function(response) {
          self.setTransferBusy(false);
          self.message(response && response.responseJSON && response.responseJSON.message || text('errorgeneric'));
        }
      });
    },

    openTranslation: function() {
      if (this.transferBusy || this.saving || this.dirty || !this.translatedCourseId) return;
      Origin.trigger('modal:onCancel');
      Origin.router.navigateTo('editor/' + encodeURIComponent(this.translatedCourseId) + '/menu');
    },

    load: function() {
      if (this.saving || this.dirty || this.transferBusy) return;
      var self = this;
      if (this.request) this.request.abort();
      if (this.comparisonRequest) this.comparisonRequest.abort();
      this.$('.editor-translation-list, .editor-translation-comparison').empty();
      this.message(text('translationloading'));
      this.request = $.ajax({ url: this.baseUrl(), type: 'GET', cache: false })
        .done(function(result) {
          if (self.disposed) return;
          if (!result || !Array.isArray(result.translations)) return self.message(text('errorgeneric'));
          if (result.isTranslation) return self.message(text('translationopenoriginal'));
          if (!result.translations.length) return self.message(text('translationnone'));
          self.message(result.sourceWarnings ? text('translationwarnings') : '');
          var statuses = { creating: 'translationcreating', failed: 'translationfailed' };
          var baselines = { available: 'translationbaselineavailable', missing: 'translationbaselinemissing',
            invalid: 'translationbaselineinvalid' };
          var translations = result.translations.map(function(copy) {
            return { id: copy.id, title: copy.title || text('translationuntitled'),
              language: copy.language || text('translationunknown'),
              status: statuses[copy.status] ? text(statuses[copy.status]) : '',
              freshness: text(copy.sourceChanged === null ? 'translationsourceunknown' :
                copy.sourceChanged ? 'translationsourcechanged' : 'translationsourceunchanged'),
              baseline: text(baselines[copy.baselineStatus] || 'translationbaselineinvalid'),
              importIssueCount: copy.status === 'ready' ? copy.importIssueCount : 0,
              canCompare: copy.baselineStatus === 'available' &&
                copy.status === 'ready' && !result.sourceWarnings };
          });
          self.$('.editor-translation-list').html(Handlebars.templates.editorTranslationManagementList({
            translations: translations, languageLabel: text('translationlanguage')
          }));
          if (self.transferBusy) self.updateDirty();
        }).fail(function(response, status) {
          if (!self.disposed && status !== 'abort') {
            self.message(response.responseJSON && response.responseJSON.message || text('errorgeneric'));
          }
        });
    },

    openCopy: function(event) {
      if (this.saving || this.dirty || this.transferBusy) return;
      var id = $(event.currentTarget).data('copy-id');
      if (!id) return;
      Origin.trigger('modal:onCancel');
      Origin.router.navigateTo('editor/' + encodeURIComponent(id) + '/menu');
    },

    openRecord: function(event) {
      if (this.saving || this.dirty || this.transferBusy) return;
      var button = $(event.currentTarget), copyId = button.data('copy-id'), type = button.data('type');
      var recordId = button.data('record-id'), route;
      if (!/^[a-f0-9]{24}$/i.test(copyId || '')) return;
      if (type === 'settings' || type === 'config') route = type;
      else if (['page', 'menu', 'article', 'block', 'component'].indexOf(type) !== -1 &&
          /^[a-f0-9]{24}$/i.test(recordId || '')) route = type + '/' + encodeURIComponent(recordId) + '/edit';
      else return;
      Origin.trigger('modal:onCancel');
      Origin.router.navigateTo('editor/' + encodeURIComponent(copyId) + '/' + route);
    },

    compare: function(event) {
      var self = this, button = $(event.currentTarget), id = button.data('copy-id'), title = button.data('copy-title');
      if (!id || this.saving || this.dirty || this.transferBusy) return;
      if (this.comparisonRequest) this.comparisonRequest.abort();
      this.$('.editor-translation-comparison').empty();
      this.message(text('translationloading'));
      this.comparisonRequest = $.ajax({ url: this.baseUrl() + '/' + encodeURIComponent(id) + '/changes',
        type: 'GET', cache: false }).done(function(result) {
        if (self.disposed) return;
        if (!result || !result.baselineAvailable) return self.message(text('translationbaselinemissing'));
        if (!Array.isArray(result.changes)) return self.message(text('errorgeneric'));
        self.message('');
        self.selectedCopyId = id;
        self.sourceSnapshot = result.sourceSnapshot;
        self.fieldValues = Object.create(null);
        self.draftValues = Object.create(null);
        var labels = { added: 'translationadded', changed: 'translationchanged', updated: 'translationupdated',
          tracking: 'translationtracking',
          removed: 'translationremoved', moved: 'translationmoved' };
        var changes = result.changes.map(function(change) {
          var currentLocation = location(change.current || change.previous);
          var previousLocation = change.moved && change.previous ? location(change.previous) : '';
          var translation = change.translation || {};
          var messages = { manual: 'translationtargetmanual', unmapped: 'translationtargetunmapped',
            missing: 'translationtargetmissing' };
          var statuses = { pending: 'translationfieldpending', updated: 'translationfieldupdated',
            source_changed: 'translationfieldsourcechanged', target_changed: 'translationfieldtargetchanged',
            unverified: 'translationfieldunverified' };
          var fieldId = change.current && change.current.id;
          var canEdit = result.canUpdate && ['changed', 'updated', 'tracking'].indexOf(change.type) !== -1 && !change.moved &&
            translation.status === 'available' && /^[a-f0-9]{64}$/.test(fieldId || '') &&
            !/#\/id\//i.test(change.current.value) && !/#\/id\//i.test(translation.value);
          if (canEdit) self.fieldValues[fieldId] = self.draftValues[fieldId] = translation.value;
          return { label: text(labels[change.type] || 'translationunknown') +
              (change.type === 'changed' && change.moved ? ' ' + text('translationalsomoved') : ''),
            location: currentLocation, previousLocation: previousLocation !== currentLocation ? previousLocation : '',
            previous: change.previous, current: change.current,
            translationAvailable: translation.status === 'available',
            translationValue: translation.value,
            resolutionMessage: text(statuses[change.resolutionStatus] || 'translationfieldunverified'),
            targetChanged: change.targetChanged && change.resolutionStatus === 'source_changed',
            editorType: translation.editorTarget && translation.editorTarget.type,
            editorId: translation.editorTarget && translation.editorTarget.id,
            fieldId: fieldId, canEdit: canEdit,
            translationMessage: text(messages[translation.status] || 'translationtargetunknown') };
        });
        self.$('.editor-translation-comparison').html(Handlebars.templates.editorTranslationManagementChanges({
          copyId: id, title: title, changes: changes, canUpdate: result.canUpdate,
          languageChanged: result.sourceLanguageChanged,
          summary: text(result.sourceChanged === null ? 'translationsourceunknown' :
            result.sourceChanged ? 'translationsourcechanged' : 'translationsourceunchanged'),
          previousLabel: text('translationprevioussource'), currentLabel: text('translationcurrentsource'),
          previousLocationLabel: text('translationpreviouslocation'), translationLabel: text('translationcurrenttarget')
        }));
        if (self.transferBusy) self.updateDirty();
      }).fail(function(response, status) {
        if (!self.disposed && status !== 'abort') {
          self.message(response.responseJSON && response.responseJSON.message || text('errorgeneric'));
        }
      });
    },

    onFieldInput: function(event) {
      var field = $(event.currentTarget), id = field.data('field-id');
      if (!this.fieldValues || !Object.prototype.hasOwnProperty.call(this.fieldValues, id)) return;
      this.draftValues[id] = field.val();
      this.updateDirty();
    },

    updateDirty: function() {
      var self = this;
      this.dirty = Object.keys(this.fieldValues || {}).some(function(id) {
        return self.draftValues[id] !== self.fieldValues[id];
      });
      this.$('.editor-translation-refresh, .editor-translation-open, .editor-translation-compare, .editor-translation-edit-record, .editor-translation-import-report')
        .prop('disabled', !!this.dirty || !!this.saving || !!this.transferBusy);
      this.$('.translation-management-transfer button').prop('disabled', !!this.dirty || !!this.saving || !!this.transferBusy);
      this.$('.translation-management-transfer input, .translation-management-transfer select, .editor-translation-save-field, .editor-translation-field-value')
        .prop('disabled', !!this.saving || !!this.transferBusy);
      this.$('.editor-translation-discard').prop('disabled', !this.dirty || !!this.saving || !!this.transferBusy);
      Origin.trigger(this.dirty || this.saving || this.transferBusy ? 'modal:disableCancelButton' : 'modal:enableCancelButton');
    },

    discardDrafts: function() {
      if (this.saving || this.transferBusy) return;
      var self = this;
      Object.keys(this.fieldValues || {}).forEach(function(id) {
        self.draftValues[id] = self.fieldValues[id];
        self.$('.editor-translation-field-value[data-field-id="' + id + '"]').val(self.fieldValues[id]);
      });
      this.updateDirty();
    },

    saveField: function(event) {
      var self = this, button = $(event.currentTarget), id = button.data('field-id');
      if (this.saving || this.transferBusy || !this.fieldValues || !Object.prototype.hasOwnProperty.call(this.fieldValues, id)) return;
      var section = button.closest('.translation-management-change');
      var value = section.find('.editor-translation-field-value').val();
      this.saving = true;
      this.$('button, textarea, input, select').prop('disabled', true);
      Origin.trigger('modal:disableCancelButton');
      this.message(text('translationsavingfield'));
      this.saveRequest = $.ajax({
        url: this.baseUrl() + '/' + encodeURIComponent(this.selectedCopyId) + '/field',
        type: 'POST', contentType: 'application/json',
        data: JSON.stringify({ fieldId: id, sourceSnapshot: this.sourceSnapshot,
          expected: this.fieldValues[id], value: value })
      }).done(function(result) {
        if (self.disposed) return;
        if (!result || !result.success) {
          section.find('.translation-resolution-status').text(text('translationfieldunverified'));
          return self.message(text('translationsaveuncertain'));
        }
        self.fieldValues[id] = value;
        self.draftValues[id] = value;
        section.find('.translation-current-value').text(value);
        section.find('.translation-resolution-status').text(text('translationfieldrefresh'));
        self.message(text('translationsavedfield'));
      }).fail(function(response) {
        if (self.disposed) return;
        section.find('.translation-resolution-status').text(text('translationfieldunverified'));
        self.message(response.responseJSON && response.responseJSON.message || text('translationsaveuncertain'));
      }).always(function() {
        if (self.disposed) return;
        self.saving = false;
        self.$('button, textarea, input, select').prop('disabled', false);
        self.updateDirty();
      });
    },

    getData: function() { return {}; },

    remove: function() {
      this.disposed = true;
      if (this.request) this.request.abort();
      if (this.comparisonRequest) this.comparisonRequest.abort();
      if (this.transferRequest) this.transferRequest.abort();
      OriginView.prototype.remove.apply(this, arguments);
    }
  }, { template: 'editorTranslationManagement' });
});
