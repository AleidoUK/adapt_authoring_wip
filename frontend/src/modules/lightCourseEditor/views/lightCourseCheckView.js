// LICENCE https://github.com/adaptlearning/adapt_authoring/blob/master/LICENSE
define(function(require) {
  var Origin = require('core/origin');
  var OriginView = require('core/views/originView');
  var languageSettings = require('../languageSettings');
  var results = require('../courseCheckResults');

  return OriginView.extend({
    events: {
      'click .course-check-run': 'run',
      'click .course-check-download': 'download',
      'click .course-check-toggle': 'toggleDismissal'
    },
    preRender: function(options) {
      this.isFull = !!options.isFull;
      this.prepare = options.prepare;
      this.onFindings = options.onFindings;
    },
    postRender: function() {
      var language = languageSettings.withDefaults(this.model.get('_courseCheck'));
      this.$('.course-check-language').prop('hidden', !this.isFull);
      this.$('.course-check-variant').val(language.variant);
      this.$('.course-check-acronym').prop('checked', language.acronymFirstUseOnly);
      this.$('.course-check-exceptions').val((language.acronymExceptions || []).join(', '));
      this.setViewToReady();
      this.run();
    },
    setBusy: function(busy) {
      this.busy = busy;
      this.$('.course-check-run, .course-check-toggle, .course-check-language input, .course-check-language select, .course-check-language textarea')
        .prop('disabled', busy);
      this.$('.course-check-download').prop('disabled', busy || !this.findings || !this.findings.length);
      this.$el.attr('aria-busy', String(busy));
    },
    error: function(response) {
      this.setBusy(false);
      var data = response && response.responseJSON || {};
      this.$('.course-check-status').text(data.message || response && response.message || Origin.l10n.t('app.errorgeneric'));
    },
    run: function(event) {
      if (event) event.preventDefault();
      if (this.busy) return;
      var self = this;
      this.findings = null;
      this.$('.course-check-results').empty();
      this.$('.course-check-status').text(Origin.l10n.t('app.coursecheckrunning'));
      this.setBusy(true);
      function fetch() {
        if (self.disposed) return;
        var revision = self.model.get('revision');
        var url = 'document-export/' + encodeURIComponent(Origin.sessionModel.get('tenantId')) + '/' +
          encodeURIComponent(self.model.get('_id')) + '/course-check/' + (self.isFull ? 'full' : 'light');
        if (!self.isFull) url += '?revision=' + encodeURIComponent(revision);
        self.request = $.ajax({ url: url, dataType: 'json', cache: false })
          .done(function(response) {
            if (self.disposed) return;
            if (!response || !Array.isArray(response.findings) || response.findings.some(function(finding) {
              return !finding || !/^[a-f0-9]{64}$/.test(finding.id || '') || typeof finding.dismissed !== 'boolean';
            })) return self.error(new Error('Invalid course check response. Restart the server and run the check again.'));
            if (self.onFindings && self.onFindings(response.findings.filter(function(finding) { return !finding.dismissed; }), revision) === false) {
              return self.error(new Error(Origin.l10n.t('app.coursecheckstale')));
            }
            self.findings = response.findings;
            self.checkRevision = revision;
            self.renderResults();
            self.setBusy(false);
          }).fail(function(response) { if (!self.disposed) self.error(response); });
      }
      if (!this.isFull) return this.prepare(function(error) {
        if (self.disposed) return;
        if (error) self.error(error); else fetch();
      });
      var language = {
        variant: this.$('.course-check-variant').val(),
        acronymFirstUseOnly: !!this.$('.course-check-acronym').prop('checked'),
        acronymExceptions: languageSettings.parseExceptions(this.$('.course-check-exceptions').val())
      };
      var existing = languageSettings.withDefaults(this.model.get('_courseCheck'));
      if (language.variant === existing.variant && language.acronymFirstUseOnly === existing.acronymFirstUseOnly &&
          JSON.stringify(language.acronymExceptions) === JSON.stringify(existing.acronymExceptions || [])) return fetch();
      this.request = this.model.save({ _courseCheck: language }, {
        patch: true, wait: true,
        success: fetch,
        error: function(model, response) { if (!self.disposed) self.error(response); }
      });
      if (this.request === false) this.error(new Error(String(this.model.validationError || Origin.l10n.t('app.errorgeneric'))));
    },
    renderResults: function(preserveOpen) {
      var expanded = [];
      if (preserveOpen) {
        this.$('.course-check-category[open]').each(function() {
          expanded.push(JSON.stringify([this.getAttribute('data-section'), this.getAttribute('data-category')]));
        });
      }
      var active = this.findings.filter(function(finding) { return !finding.dismissed; });
      var dismissed = this.findings.filter(function(finding) { return finding.dismissed; });
      var sections = [{ dismissed: false, groups: results.groups(active) }];
      if (dismissed.length) sections.push({ dismissed: true, groups: results.groups(dismissed) });
      this.$('.course-check-results').html(Handlebars.templates.lightCourseCheckResults({ sections: sections }));
      if (preserveOpen) {
        this.$('.course-check-category').each(function() {
          if (expanded.indexOf(JSON.stringify([this.getAttribute('data-section'), this.getAttribute('data-category')])) !== -1) {
            this.open = true;
          }
        });
      }
      this.$('.course-check-status').text(Origin.l10n.t('app.coursecheckactivecount', { count: active.length }));
    },
    toggleDismissal: function(event) {
      event.preventDefault();
      if (this.busy || !this.findings) return;
      var id = $(event.currentTarget).attr('data-finding-id');
      var finding = this.findings.find(function(item) { return item.id === id; });
      if (!finding) return this.error(new Error(Origin.l10n.t('app.coursecheckstale')));
      var self = this, dismissed = !finding.dismissed;
      var data = { findingId: id, dismissed: dismissed };
      if (!this.isFull) data.revision = this.checkRevision;
      var url = 'document-export/' + encodeURIComponent(Origin.sessionModel.get('tenantId')) + '/' +
        encodeURIComponent(this.model.get('_id')) + '/course-check/' + (this.isFull ? 'full' : 'light') + '/dismissals';
      this.setBusy(true);
      this.request = $.ajax({ url: url, type: 'POST', contentType: 'application/json', data: JSON.stringify(data), dataType: 'json' })
        .done(function(response) {
          if (self.disposed) return;
          if (!response || response.success !== true) return self.error(new Error(Origin.l10n.t('app.errorgeneric')));
          finding.dismissed = dismissed;
          self.renderResults(true);
          if (self.onFindings && self.onFindings(self.findings.filter(function(item) { return !item.dismissed; }), self.checkRevision) === false) {
            return self.error(new Error(Origin.l10n.t('app.coursecheckstale')));
          }
          self.setBusy(false);
        }).fail(function(response) { if (!self.disposed) self.error(response); });
    },
    download: function(event) {
      event.preventDefault();
      if (this.busy || !this.findings || !this.findings.length) return;
      var headers = ['category', 'location', 'componentid', 'uniqueid', 'title', 'field', 'message', 'excerpt', 'suggestion', 'status']
        .map(function(key) { return Origin.l10n.t('app.coursecheckcsv' + key); });
      var csv = results.csv(this.findings, headers, {
        active: Origin.l10n.t('app.coursecheckactive'), dismissed: Origin.l10n.t('app.coursecheckdismissed')
      });
      var url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
      var link = document.createElement('a');
      link.href = url;
      link.download = 'course-check-suggestions.csv';
      try {
        document.body.appendChild(link);
        link.click();
      } finally {
        if (link.parentNode) link.parentNode.removeChild(link);
        URL.revokeObjectURL(url);
      }
    },
    getData: function() { return {}; },
    remove: function() {
      this.disposed = true;
      if (this.request && this.request.abort) this.request.abort();
      OriginView.prototype.remove.apply(this, arguments);
    }
  }, { template: 'lightCourseCheck' });
});
