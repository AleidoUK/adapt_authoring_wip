define(function(require) {
  var Origin = require('core/origin');
  var OriginView = require('core/views/originView');

  return OriginView.extend({
    events: {
      'click .ai-translation-start': 'translate',
      'click .ai-translation-open': 'openCopy',
      'click .ai-client-save': 'saveClient',
      'click .ai-glossary-save': 'saveGlossary',
      'click .ai-glossary-load': 'loadGlossary',
      'click .ai-glossary-new': 'newGlossary',
      'click .ai-glossary-discard': 'discardGlossary',
      'click .ai-glossary-delete': 'deleteGlossary',
      'click .ai-glossary-import': 'importGlossary',
      'click .ai-glossary-add-term': 'addGlossaryTerm',
      'click .ai-glossary-term-remove': 'removeGlossaryTerm',
      'input .ai-glossary-name': 'markGlossaryDirty',
      'input .ai-glossary-source': 'markGlossaryDirty',
      'input .ai-glossary-target': 'markGlossaryDirty',
      'input .ai-glossary-term-input': 'markGlossaryDirty',
      'change .ai-glossary-term-keep': 'markGlossaryDirty',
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

    glossaryStatus: function(message) {
      this.$('.ai-glossary-status').text(message).prop('hidden', !message);
    },

    glossaryMessage: function(message) {
      this.status(message);
      this.glossaryStatus(message);
    },

    showGlossaryError: function(response) {
      this.showError(response);
      this.glossaryStatus(response && response.responseJSON && response.responseJSON.message || Origin.l10n.t('app.errorgeneric'));
    },

    confirmGlossaryAction: function(message, callback) {
      var self = this;
      this.setBusy(true);
      Origin.Notify.confirm({ type: 'warning', text: message, callback: function(confirmed) {
        if (self.disposed) return;
        self.setBusy(false);
        callback(confirmed === true);
      } });
    },

    setBusy: function(busy) {
      this.busy = busy;
      this.$('button, input, select').prop('disabled', busy);
      this.updateStart();
      Origin.trigger(busy || this.glossaryDirty ? 'modal:disableCancelButton' : 'modal:enableCancelButton');
    },

    updateStart: function() {
      this.$('.ai-translation-start').prop('disabled', !!this.busy || !!this.glossaryDirty || !this.jobLoaded || this.jobRunning);
      this.$('.ai-client-save, .ai-translation-open').prop('disabled', !!this.busy || !!this.glossaryDirty);
    },

    showError: function(response, disconnected) {
      var body = response && response.responseJSON || {};
      this.status(disconnected && (!response || !response.status ||
        [502, 503, 504].includes(response.status) && body.success !== false) ?
        Origin.l10n.t('app.aitranslationdisconnected') : body.message || Origin.l10n.t('app.errorgeneric'));
    },

    loadClients: function() {
      var self = this;
      this.request = $.ajax({ url: this.baseUrl() + 'clients', type: 'GET', cache: false })
        .done(function(result) {
          if (self.disposed) return;
          var select = self.$('.ai-translation-client').empty();
          $('<option>').val('').text(Origin.l10n.t('app.aitranslationselectclient')).appendTo(select);
          (result.clients || []).forEach(function(client) {
            $('<option>').val(client).text(client).appendTo(select);
          });
          select.val('');
          self.$('.ai-translation-admin').prop('hidden', !result.canManage);
          self.status(result.clients && result.clients.length ? '' : Origin.l10n.t('app.aitranslationnoclients'));
          self.loadGlossaries();
        }).fail(function(response) { if (!self.disposed) self.showError(response); });
    },

    loadGlossaries: function(notice, confirmed) {
      var self = this, client = this.$('.ai-translation-client').val();
      if (this.glossaryClient && this.glossaryClient !== client && this.glossaryDirty && !confirmed) {
        var previousClient = this.glossaryClient;
        return this.confirmGlossaryAction(Origin.l10n.t('app.aiglossarydiscardconfirm'), function(accepted) {
          if (!accepted) return self.$('.ai-translation-client').val(previousClient);
          self.loadGlossaries(notice, true);
        });
      }
      if (this.glossaryClient && this.glossaryClient !== client) this.resetGlossary();
      this.glossaryClient = client;
      var selectedGlossary = this.$('.ai-glossary-manage-list').val();
      this.glossariesReady = false;
      this.glossaries = [];
      this.renderGlossaries();
      this.renderGlossaryManagement();
      if (this.glossaryRequest) this.glossaryRequest.abort();
      if (!client) return this.glossaryStatus(Origin.l10n.t('app.aiglossaryselectclient'));
      this.status('');
      this.glossaryRequest = $.ajax({
        url: this.baseUrl() + 'clients/' + encodeURIComponent(client) + '/glossaries', type: 'GET', cache: false
      }).done(function(result) {
        if (self.disposed || self.$('.ai-translation-client').val() !== client) return;
        if (!result || !Array.isArray(result.glossaries) || result.glossaries.some(function(item) {
          return !item || typeof item.name !== 'string' || typeof item.sourceLanguage !== 'string' ||
            typeof item.targetLanguage !== 'string';
        })) {
          self.glossaryStatus(Origin.l10n.t('app.aiglossaryunavailable'));
          return self.status(Origin.l10n.t('app.aiglossaryunavailable'));
        }
        self.glossaries = result.glossaries;
        self.glossariesReady = true;
        self.renderGlossaries();
        self.renderGlossaryManagement(selectedGlossary);
        if (typeof notice === 'string' && notice) self.glossaryStatus(notice);
        else if (!self.glossaries.length) self.glossaryStatus(Origin.l10n.t('app.aiglossaryempty'));
        else if (!self.glossaryName && !self.glossaryDirty) self.glossaryStatus('');
      }).fail(function(response, status) {
        if (!self.disposed && status !== 'abort') {
          self.showGlossaryError(response);
        }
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

    renderGlossaryManagement: function(selected) {
      var select = this.$('.ai-glossary-manage-list'), previous = this.glossaryName || selected || select.val();
      select.empty().append($('<option>').val('').text(Origin.l10n.t('app.aiglossarychooseexisting')));
      (this.glossaries || []).forEach(function(item) {
        $('<option>').val(item.name).text(item.name + ' (' + item.sourceLanguage + ' - ' + item.targetLanguage + ')').appendTo(select);
      });
      if (previous) select.val(previous);
    },

    markGlossaryDirty: function() {
      if (!this.glossaryDirty) this.glossaryMessage(Origin.l10n.t('app.aiglossaryunsaved'));
      this.glossaryDirty = true;
      this.updateStart();
      Origin.trigger('modal:disableCancelButton');
    },

    resetGlossary: function() {
      this.glossaryName = null;
      this.glossaryRevision = null;
      this.glossaryDirty = false;
      this.$('.ai-glossary-name').val('').prop('readonly', false);
      this.$('.ai-glossary-source, .ai-glossary-target, .ai-glossary-file').val('');
      this.$('.ai-glossary-terms').empty();
      this.$('.ai-glossary-manage-list').val('');
      this.updateStart();
      if (!this.busy) Origin.trigger('modal:enableCancelButton');
    },

    newGlossary: function(event, confirmed) {
      if (this.busy) return;
      if (this.glossaryDirty && !confirmed) {
        var self = this;
        return this.confirmGlossaryAction(Origin.l10n.t('app.aiglossarydiscardconfirm'), function(accepted) {
          if (accepted) self.newGlossary(null, true);
        });
      }
      if (!this.$('.ai-translation-client').val()) {
        return this.glossaryStatus(Origin.l10n.t('app.aiglossaryselectclient'));
      }
      this.resetGlossary();
      this.$('.ai-glossary-source').val(Origin.editor.data.config.get('_defaultLanguage') || '');
      this.$('.ai-glossary-target').val(this.$('.ai-translation-language').val() || '');
      this.status('');
      this.glossaryStatus(Origin.l10n.t('app.aiglossarynewinstructions'));
      this.$('.ai-glossary-name').trigger('focus');
    },

    renderGlossaryTerms: function(terms) {
      var container = this.$('.ai-glossary-terms').empty();
      terms.forEach(function(term) {
        var row = $('<div>').addClass('ai-glossary-term');
        $('<input>').attr({ type: 'text', 'aria-label': Origin.l10n.t('app.aiglossarytermsource'),
          placeholder: Origin.l10n.t('app.aiglossarytermsource') }).addClass('ai-glossary-term-input ai-glossary-term-source')
          .val(term.source).appendTo(row);
        $('<input>').attr({ type: 'text', 'aria-label': Origin.l10n.t('app.aiglossarytermtarget'),
          placeholder: Origin.l10n.t('app.aiglossarytermtarget') }).addClass('ai-glossary-term-input ai-glossary-term-target')
          .val(term.target).appendTo(row);
        var label = $('<label>');
        $('<input>').attr('type', 'checkbox').addClass('ai-glossary-term-keep').prop('checked', term.keepCapitalization).appendTo(label);
        label.append(document.createTextNode(' ' + Origin.l10n.t('app.aiglossarykeepcase'))).appendTo(row);
        $('<button>').attr('type', 'button').addClass('btn alert ai-glossary-term-remove')
          .text(Origin.l10n.t('app.aiglossaryremoveterm')).appendTo(row);
        container.append(row);
      });
    },

    glossaryTerms: function() {
      var terms = [];
      this.$('.ai-glossary-term').each(function() {
        var row = $(this);
        terms.push({ source: row.find('.ai-glossary-term-source').val(),
          target: row.find('.ai-glossary-term-target').val(),
          keepCapitalization: row.find('.ai-glossary-term-keep').prop('checked') });
      });
      return terms;
    },

    addGlossaryTerm: function() {
      if (!this.$('.ai-translation-client').val()) {
        return this.glossaryStatus(Origin.l10n.t('app.aiglossaryselectclient'));
      }
      var terms = this.glossaryTerms();
      terms.push({ source: '', target: '', keepCapitalization: true });
      this.renderGlossaryTerms(terms);
      this.markGlossaryDirty();
    },

    removeGlossaryTerm: function(event) {
      $(event.currentTarget).closest('.ai-glossary-term').remove();
      this.markGlossaryDirty();
    },

    glossaryUrl: function(name) {
      return this.baseUrl() + 'clients/' + encodeURIComponent(this.$('.ai-translation-client').val()) +
        '/glossaries/' + encodeURIComponent(name);
    },

    loadGlossary: function(event, confirmed, savedName) {
      var name = savedName || this.$('.ai-glossary-manage-list').val();
      if (this.busy) return;
      if (!this.$('.ai-translation-client').val()) {
        return this.glossaryStatus(Origin.l10n.t('app.aiglossaryselectclient'));
      }
      if (!name) {
        return this.glossaryStatus(Origin.l10n.t(!this.glossariesReady ? 'app.aiglossaryunavailable' :
          this.glossaries && this.glossaries.length ? 'app.aiglossarychooseload' : 'app.aiglossaryempty'));
      }
      var self = this;
      if (this.glossaryDirty && !confirmed) {
        return this.confirmGlossaryAction(Origin.l10n.t('app.aiglossarydiscardconfirm'), function(accepted) {
          if (accepted) self.loadGlossary(null, true, name);
        });
      }
      this.setBusy(true);
      this.glossaryStatus(Origin.l10n.t('app.aiglossaryloading'));
      this.request = $.ajax({ url: this.glossaryUrl(name), type: 'GET', cache: false })
        .done(function(result) {
          if (self.disposed) return;
          var data = result && result.glossary;
          if (!data || !Array.isArray(data.terms) || !data.revision) {
            self.setBusy(false);
            self.glossaryStatus(Origin.l10n.t('app.aiglossaryunavailable'));
            return self.status(Origin.l10n.t('app.aiglossaryunavailable'));
          }
          self.glossaryName = data.name;
          self.glossaryRevision = data.revision;
          self.glossaryDirty = false;
          self.$('.ai-glossary-manage-list').val(data.name);
          self.$('.ai-glossary-name').val(data.name).prop('readonly', true);
          self.$('.ai-glossary-source').val(data.sourceLanguage);
          self.$('.ai-glossary-target').val(data.targetLanguage);
          self.renderGlossaryTerms(data.terms);
          self.setBusy(false);
          if (savedName && confirmed) self.glossaryMessage(Origin.l10n.t('app.aiglossarydiscarded'));
          else {
            self.status('');
            self.glossaryStatus(Origin.l10n.t('app.aiglossaryloaded'));
          }
        }).fail(function(response) {
          if (self.disposed) return;
          self.setBusy(false);
          self.showGlossaryError(response);
        });
    },

    discardGlossary: function() {
      if (this.busy) return;
      if (!this.glossaryDirty) return this.glossaryMessage(Origin.l10n.t('app.aiglossarynothingtodiscard'));
      var self = this, name = this.glossaryName;
      this.confirmGlossaryAction(Origin.l10n.t('app.aiglossarydiscardconfirm'), function(accepted) {
        if (!accepted) return;
        if (name) return self.loadGlossary(null, true, name);
        self.resetGlossary();
        self.glossaryMessage(Origin.l10n.t('app.aiglossarydiscarded'));
      });
    },

    importGlossary: function(event, confirmed) {
      if (this.busy) return;
      if (!this.$('.ai-translation-client').val()) {
        return this.glossaryMessage(Origin.l10n.t('app.aiglossaryselectclient'));
      }
      var file = this.$('.ai-glossary-file').prop('files')[0], self = this;
      if (!file || file.size > 2 * 1024 * 1024) {
        return this.glossaryMessage(Origin.l10n.t('app.aiglossaryimportinvalid'));
      }
      if (this.glossaryTerms().length && !confirmed) {
        return this.confirmGlossaryAction(Origin.l10n.t('app.aiglossaryreplaceconfirm'), function(accepted) {
          if (accepted) self.importGlossary(null, true);
        });
      }
      this.setBusy(true);
      var reader = new FileReader();
      reader.onerror = function() {
        if (self.disposed) return;
        self.setBusy(false);
        self.glossaryMessage(Origin.l10n.t('app.aiglossaryimportinvalid'));
      };
      reader.onload = function() {
        if (self.disposed) return;
        var data = reader.result, separator = typeof data === 'string' ? data.indexOf(',') : -1;
        if (separator < 0 || !/;base64$/i.test(data.slice(0, separator))) {
          self.setBusy(false);
          return self.glossaryMessage(Origin.l10n.t('app.aiglossaryimportinvalid'));
        }
        self.request = $.ajax({ url: self.baseUrl() + 'clients/' +
          encodeURIComponent(self.$('.ai-translation-client').val()) + '/glossary-import',
          type: 'POST', contentType: 'application/json',
          data: JSON.stringify({ csvBase64: data.slice(separator + 1) }) }).done(function(result) {
          if (self.disposed) return;
          if (!result || !Array.isArray(result.terms)) {
            self.setBusy(false);
            return self.glossaryMessage(Origin.l10n.t('app.aiglossaryimportinvalid'));
          }
          self.renderGlossaryTerms(result.terms);
          self.markGlossaryDirty();
          self.setBusy(false);
          self.glossaryMessage(Origin.l10n.t('app.aiglossaryimported'));
        }).fail(function(response) {
          if (self.disposed) return;
          self.setBusy(false);
          self.showGlossaryError(response);
        });
      };
      reader.readAsDataURL(file);
    },

    saveGlossary: function() {
      if (this.busy) return;
      var client = this.$('.ai-translation-client').val();
      if (!client) return this.glossaryMessage(Origin.l10n.t('app.aiglossaryselectclient'));
      var name = this.$('.ai-glossary-name').val().trim();
      var source = this.$('.ai-glossary-source').val().trim();
      var target = this.$('.ai-glossary-target').val().trim();
      if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(name) || !source || !target) {
        return this.glossaryMessage(Origin.l10n.t('app.aiglossaryinvalid'));
      }
      var self = this;
      this.setBusy(true);
      this.glossaryMessage(Origin.l10n.t('app.aiglossarysaving'));
      this.request = $.ajax({ url: this.glossaryUrl(name), type: 'POST', contentType: 'application/json',
        data: JSON.stringify({ revision: this.glossaryRevision || null,
          glossary: { sourceLanguage: source, targetLanguage: target, terms: this.glossaryTerms() } })
      }).done(function(result) {
        if (self.disposed) return;
        if (!result || !result.glossary || !result.glossary.revision) {
          self.setBusy(false);
          return self.glossaryMessage(Origin.l10n.t('app.aiglossaryunavailable'));
        }
        self.glossaryName = name;
        self.glossaryRevision = result.glossary.revision;
        self.glossaryDirty = false;
        self.$('.ai-glossary-name').prop('readonly', true);
        self.setBusy(false);
        self.loadGlossaries();
        self.glossaryMessage(Origin.l10n.t('app.aiglossarysaved'));
      }).fail(function(response) {
        if (self.disposed) return;
        self.setBusy(false);
        self.showGlossaryError(response);
      });
    },

    deleteGlossary: function() {
      if (this.busy) return;
      var client = this.$('.ai-translation-client').val();
      var name = this.$('.ai-glossary-manage-list').val();
      if (!client) {
        return this.glossaryMessage(Origin.l10n.t('app.aiglossaryselectclient'));
      }
      if (!name) return this.glossaryMessage(Origin.l10n.t('app.aiglossarychoosedelete'));
      if (this.glossaryDirty) return this.glossaryMessage(Origin.l10n.t('app.aiglossarydeleteunsaved'));
      if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(client) ||
          !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(name)) {
        return this.glossaryMessage(Origin.l10n.t('app.aiglossarychoosedelete'));
      }
      var self = this;
      this.confirmGlossaryAction(Origin.l10n.t('app.aiglossarydeleteconfirm', { name: name, client: client }),
        function(accepted) {
          if (!accepted) return;
          if (self.$('.ai-translation-client').val() !== client ||
              self.$('.ai-glossary-manage-list').val() !== name || self.glossaryDirty) {
            return self.glossaryMessage(Origin.l10n.t('app.aiglossaryselectionchanged'));
          }
          self.deleteSelectedGlossary(name);
        });
    },

    deleteSelectedGlossary: function(name) {
      var self = this, url = this.glossaryUrl(name);
      this.setBusy(true);
      this.glossaryMessage(Origin.l10n.t('app.aiglossarydeleting'));
      function fail(response) {
        if (self.disposed) return;
        self.setBusy(false);
        self.showGlossaryError(response);
      }
      function remove(revision) {
        self.request = $.ajax({ url: url, type: 'DELETE', contentType: 'application/json',
          data: JSON.stringify({ revision: revision, confirmed: true })
        }).done(function(result) {
          if (self.disposed) return;
          self.setBusy(false);
          if (!result || result.success !== true) {
            self.loadGlossaries();
            return self.glossaryMessage(Origin.l10n.t('app.aiglossarydeleteuncertain'));
          }
          var message = Origin.l10n.t('app.aiglossarydeleted');
          self.resetGlossary();
          self.loadGlossaries(message);
          self.glossaryMessage(message);
        }).fail(fail);
      }
      if (this.glossaryName === name && this.glossaryRevision) return remove(this.glossaryRevision);
      this.request = $.ajax({ url: url, type: 'GET', cache: false })
        .done(function(result) {
          if (self.disposed) return;
          var data = result && result.glossary;
          if (!data || data.name !== name || !/^[a-f0-9]{32}$/.test(data.revision || '')) {
            self.setBusy(false);
            return self.glossaryMessage(Origin.l10n.t('app.aiglossaryunavailable'));
          }
          remove(data.revision);
        }).fail(fail);
    },

    saveClient: function() {
      if (this.busy || this.glossaryDirty) return;
      var name = this.$('.ai-client-name').val().trim();
      var endpoint = this.$('.ai-client-endpoint').val().trim();
      var region = this.$('.ai-client-region').val().trim();
      var secret = this.$('.ai-client-key').val();
      var sourceStorage = this.$('.ai-client-source-storage').val().trim();
      var targetStorage = this.$('.ai-client-target-storage').val().trim();
      var replace = this.$('.ai-client-replace').prop('checked');
      if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(name) || !endpoint || !region || !secret ||
          !!sourceStorage !== !!targetStorage) {
        return this.status(Origin.l10n.t('app.aitranslationclientinvalid'));
      }
      var credentials = { key: secret, endpoint: endpoint, region: region };
      if (sourceStorage) {
        credentials.documentStorage = {
          sourceContainerSas: sourceStorage,
          targetContainerSas: targetStorage
        };
      }
      var self = this;
      this.setBusy(true);
      this.status('');
      this.request = $.ajax({
        url: this.baseUrl() + 'clients/' + encodeURIComponent(name), type: 'POST',
        contentType: 'application/json', data: JSON.stringify({ replace: replace,
          credentials: credentials })
      }).done(function() {
        if (self.disposed) return;
        self.$('.ai-client-key, .ai-client-source-storage, .ai-client-target-storage').val('');
        self.setBusy(false);
        self.loadClients();
      }).fail(function(response) {
        if (self.disposed) return;
        self.$('.ai-client-key, .ai-client-source-storage, .ai-client-target-storage').val('');
        self.setBusy(false);
        self.showError(response);
      });
    },

    translate: function() {
      if (this.busy || this.glossaryDirty || !this.jobLoaded || this.jobRunning) return;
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
      if (this.busy || this.glossaryDirty || !this.copyId) return;
      Origin.trigger('modal:onCancel');
      Origin.router.navigateTo('editor/' + encodeURIComponent(this.copyId) + '/menu');
    },

    getData: function() { return {}; },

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
