define(function(require) {
  var Origin = require('core/origin');
  var OriginView = require('core/views/originView');

  return OriginView.extend({
    events: {
      'click .ai-translation-start': 'translate',
      'click .ai-translation-open': 'openCopy',
      'click .ai-client-save': 'saveClient',
      'click .ai-glossary-save': 'saveGlossary',
      'click .ai-glossary-reload': 'loadGlossaries',
      'click .ai-job-reload': 'loadJob',
      'click .ai-job-recover': 'recoverJob',
      'change .ai-translation-client': 'loadGlossaries',
      'input .ai-translation-language': 'renderGlossaries'
    },

    postRender: function() {
      this.$('.ai-translation-source-language').text(Origin.editor.data.config.get('_defaultLanguage'));
      this.updateStart();
      this.loadClients();
      this.loadJob();
      this.setViewToReady();
    },

    baseUrl: function() {
      return 'ai-translation/' + encodeURIComponent(Origin.sessionModel.get('tenantId')) + '/';
    },

    status: function(message) {
      this.$('.ai-translation-status').text(message).prop('hidden', !message);
    },

    setBusy: function(busy) {
      this.busy = busy;
      this.$('button, input, select').prop('disabled', busy);
      this.updateStart();
      Origin.trigger(busy ? 'modal:disableCancelButton' : 'modal:enableCancelButton');
    },

    updateStart: function() {
      this.$('.ai-translation-start').prop('disabled', !!this.busy || !this.jobLoaded || this.jobRunning);
    },

    showError: function(response, disconnected) {
      var body = response && response.responseJSON || {};
      this.status(disconnected && (!response || !response.status ||
        [502, 503, 504].includes(response.status) && body.success !== false) ?
        Origin.l10n.t('app.aitranslationdisconnected') : body.message || Origin.l10n.t('app.errorgeneric'));
    },

    loadClients: function(selected) {
      var self = this;
      this.request = $.ajax({ url: this.baseUrl() + 'clients', type: 'GET', cache: false })
        .done(function(result) {
          if (self.disposed) return;
          var select = self.$('.ai-translation-client').empty();
          (result.clients || []).forEach(function(client) {
            $('<option>').val(client).text(client).appendTo(select);
          });
          if (selected) select.val(selected);
          self.$('.ai-translation-admin').prop('hidden', !result.canManage);
          self.status(result.clients && result.clients.length ? '' : Origin.l10n.t('app.aitranslationnoclients'));
          self.loadGlossaries();
        }).fail(function(response) { if (!self.disposed) self.showError(response); });
    },

    loadGlossaries: function() {
      var self = this, client = this.$('.ai-translation-client').val();
      this.glossariesReady = false;
      this.glossaries = [];
      this.renderGlossaries();
      if (this.glossaryRequest) this.glossaryRequest.abort();
      if (!client) return;
      this.status('');
      this.glossaryRequest = $.ajax({
        url: this.baseUrl() + 'clients/' + encodeURIComponent(client) + '/glossaries', type: 'GET', cache: false
      }).done(function(result) {
        if (self.disposed || self.$('.ai-translation-client').val() !== client) return;
        if (!result || !Array.isArray(result.glossaries) || result.glossaries.some(function(item) {
          return !item || typeof item.name !== 'string' || typeof item.sourceLanguage !== 'string' ||
            typeof item.targetLanguage !== 'string';
        })) {
          return self.status(Origin.l10n.t('app.aiglossaryunavailable'));
        }
        self.glossaries = result.glossaries;
        self.glossariesReady = true;
        self.renderGlossaries();
      }).fail(function(response, status) {
        if (!self.disposed && status !== 'abort') self.showError(response);
      });
    },

    renderGlossaries: function() {
      var select = this.$('.ai-translation-glossary'), previous = select.val();
      var source = String(Origin.editor.data.config.get('_defaultLanguage') || '').toLowerCase();
      var target = this.$('.ai-translation-language').val().trim().toLowerCase();
      select.empty().append($('<option>').val('').text(Origin.l10n.t('app.aiglossarynone')));
      (this.glossaries || []).forEach(function(item) {
        if (item.sourceLanguage.toLowerCase() === source && item.targetLanguage.toLowerCase() === target) {
          $('<option>').val(item.name).text(item.name).appendTo(select);
        }
      });
      if (previous) {
        select.val(previous);
        if (select.val() === null) select.val('');
      }
    },

    saveGlossary: function() {
      if (this.busy) return;
      var client = this.$('.ai-translation-client').val();
      var name = this.$('.ai-glossary-name').val().trim();
      var source = this.$('.ai-glossary-source').val().trim();
      var target = this.$('.ai-glossary-target').val().trim();
      var url = this.$('.ai-glossary-url').val().trim();
      var replace = this.$('.ai-glossary-replace').prop('checked');
      if (!client || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(name) || !source || !target || !url) {
        return this.status(Origin.l10n.t('app.aiglossaryinvalid'));
      }
      var self = this;
      this.setBusy(true);
      this.status('');
      this.request = $.ajax({
        url: this.baseUrl() + 'clients/' + encodeURIComponent(client) + '/glossaries/' + encodeURIComponent(name),
        type: 'POST', contentType: 'application/json',
        data: JSON.stringify({ replace: replace, glossary: { url: url, sourceLanguage: source, targetLanguage: target } })
      }).done(function() {
        if (self.disposed) return;
        self.$('.ai-glossary-url').val('');
        self.setBusy(false);
        self.loadGlossaries();
        self.status(Origin.l10n.t('app.aiglossarysaved'));
      }).fail(function(response) {
        if (self.disposed) return;
        self.$('.ai-glossary-url').val('');
        self.setBusy(false);
        self.showError(response);
      });
    },

    saveClient: function() {
      if (this.busy) return;
      var name = this.$('.ai-client-name').val().trim();
      var endpoint = this.$('.ai-client-endpoint').val().trim();
      var region = this.$('.ai-client-region').val().trim();
      var secret = this.$('.ai-client-key').val();
      var replace = this.$('.ai-client-replace').prop('checked');
      if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(name) || !endpoint || !region || !secret) {
        return this.status(Origin.l10n.t('app.aitranslationclientinvalid'));
      }
      var self = this;
      this.setBusy(true);
      this.status('');
      this.request = $.ajax({
        url: this.baseUrl() + 'clients/' + encodeURIComponent(name), type: 'POST',
        contentType: 'application/json', data: JSON.stringify({ replace: replace,
          credentials: { key: secret, endpoint: endpoint, region: region } })
      }).done(function() {
        if (self.disposed) return;
        self.$('.ai-client-key').val('');
        self.setBusy(false);
        self.loadClients(name);
      }).fail(function(response) {
        if (self.disposed) return;
        self.$('.ai-client-key').val('');
        self.setBusy(false);
        self.showError(response);
      });
    },

    translate: function() {
      if (this.busy || !this.jobLoaded || this.jobRunning) return;
      var client = this.$('.ai-translation-client').val();
      var language = this.$('.ai-translation-language').val().trim();
      var direction = this.$('.ai-translation-direction').val();
      var consent = this.$('.ai-translation-consent').prop('checked');
      if (!client || !language || !['ltr', 'rtl'].includes(direction) || !consent) {
        return this.status(Origin.l10n.t('app.aitranslationinvalid'));
      }
      if (!this.glossariesReady) return this.status(Origin.l10n.t('app.aiglossaryunavailable'));
      var body = { client: client, targetLanguage: language, direction: direction, consent: true };
      var glossary = this.$('.ai-translation-glossary').val();
      if (glossary) body.glossary = glossary;
      var self = this;
      this.jobVersion = (this.jobVersion || 0) + 1;
      clearTimeout(this.jobTimer);
      if (this.jobRequest) this.jobRequest.abort();
      this.jobLoaded = false;
      this.setBusy(true);
      this.$('.ai-translation-open').prop('hidden', true);
      this.status(Origin.l10n.t('app.aitranslationworking'));
      this.request = $.ajax({
        url: this.baseUrl() + 'course/' + encodeURIComponent(this.model.get('_id')), type: 'POST',
        contentType: 'application/json',
        data: JSON.stringify(body)
      }).done(function(result) {
        if (self.disposed) return;
        if (!result || !result.jobId) {
          self.setBusy(false);
          return self.status(Origin.l10n.t('app.errorgeneric'));
        }
        self.status('');
        self.jobLoaded = false;
        self.setBusy(false);
        self.loadJob();
      }).fail(function(response) {
        if (self.disposed) return;
        self.showError(response, true);
        self.jobLoaded = false;
        self.setBusy(false);
        self.loadJob();
      });
    },

    loadJob: function() {
      var self = this;
      clearTimeout(this.jobTimer);
      if (this.jobRequest) this.jobRequest.abort();
      var version = this.jobVersion = (this.jobVersion || 0) + 1;
      this.jobRequest = $.ajax({
        url: this.baseUrl() + 'course/' + encodeURIComponent(this.model.get('_id')) + '/job',
        type: 'GET', cache: false
      }).done(function(result) {
        if (self.disposed || version !== self.jobVersion) return;
        if (!result || !Object.prototype.hasOwnProperty.call(result, 'job')) {
          self.jobLoaded = false;
          self.jobStatus(Origin.l10n.t('app.aijobunavailable'));
          self.updateStart();
          return;
        }
        if (!self.job || !result.job || self.job.jobId !== result.job.jobId || !result.job.canRecover) {
          self.$('.ai-job-confirm').prop('checked', false);
        }
        self.job = result.job;
        self.jobLoaded = true;
        self.jobRunning = !!self.job && self.job.status === 'running';
        self.updateStart();
        self.renderJob();
        if (self.jobRunning) self.jobTimer = setTimeout(function() { self.loadJob(); }, 5000);
      }).fail(function(response, status) {
        if (self.disposed || version !== self.jobVersion || status === 'abort') return;
        self.jobLoaded = false;
        self.updateStart();
        self.jobStatus(Origin.l10n.t('app.aijobunavailable'));
        self.jobTimer = setTimeout(function() { self.loadJob(); }, 5000);
      });
    },

    jobStatus: function(message) {
      this.$('.ai-job-status').text(message).prop('hidden', !message);
    },

    renderJob: function() {
      var job = this.job;
      this.$('.ai-job-recovery').prop('hidden', !job || !job.canRecover);
      this.$('.ai-translation-open').prop('hidden', true);
      this.copyId = null;
      if (!job) return this.jobStatus('');
      if (job.status === 'running') {
        var message = Origin.l10n.t(job.stale ? 'app.aijobstale' : 'app.aijob' + job.phase);
        if (job.phase === 'translating' && job.totalBatches) {
          message += ' ' + job.completedBatches + '/' + job.totalBatches;
        }
        if (job.stale && job.owner && job.copyId) {
          message += ' ' + Origin.l10n.t('app.aijobcopy') + ': ' + job.copyId;
        }
        return this.jobStatus(message);
      }
      if (job.status === 'completed' && job.owner && job.copyId) {
        this.copyId = job.copyId;
        this.$('.ai-translation-open').prop('hidden', false);
        return this.jobStatus(Origin.l10n.t('app.aitranslationcomplete'));
      }
      if (job.status === 'failed' && job.owner) {
        return this.jobStatus((job.message || Origin.l10n.t('app.aijobfailed')) +
          (job.copyId ? ' ' + Origin.l10n.t('app.aijobcopy') + ': ' + job.copyId : ''));
      }
      var endMessage = Origin.l10n.t('app.aijob' + job.status);
      if (job.status === 'interrupted' && job.owner && job.copyId) {
        endMessage += ' ' + Origin.l10n.t('app.aijobcopy') + ': ' + job.copyId;
      }
      this.jobStatus(endMessage);
    },

    recoverJob: function() {
      if (this.busy || !this.job || !this.job.canRecover || !this.$('.ai-job-confirm').prop('checked')) {
        return this.jobStatus(Origin.l10n.t('app.aijobconfirmrequired'));
      }
      var self = this;
      this.setBusy(true);
      this.request = $.ajax({
        url: this.baseUrl() + 'course/' + encodeURIComponent(this.model.get('_id')) + '/job/recover',
        type: 'POST', contentType: 'application/json',
        data: JSON.stringify({ jobId: this.job.jobId, confirmed: true })
      }).done(function() {
        if (self.disposed) return;
        self.setBusy(false);
        self.loadJob();
      }).fail(function(response) {
        if (self.disposed) return;
        self.setBusy(false);
        self.showError(response);
        self.loadJob();
      });
    },

    openCopy: function() {
      if (this.busy || !this.copyId) return;
      Origin.trigger('modal:onCancel');
      Origin.router.navigateTo('editor/' + encodeURIComponent(this.copyId) + '/menu');
    },

    remove: function() {
      this.disposed = true;
      clearTimeout(this.jobTimer);
      if (this.request) this.request.abort();
      if (this.glossaryRequest) this.glossaryRequest.abort();
      if (this.jobRequest) this.jobRequest.abort();
      OriginView.prototype.remove.apply(this, arguments);
    }
  }, { template: 'editorAITranslation' });
});
