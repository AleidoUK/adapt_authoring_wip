define(function(require) {
  var Origin = require('core/origin');
  var OriginView = require('core/views/originView');
  var exportWord = require('../wordExport');

  return OriginView.extend({
    className: 'light-course-read',
    events: {
      'change .light-course-read-images': 'loadContent',
      'change .light-course-read-screenshots': 'loadContent',
      'change .light-course-read-ideas': 'loadContent',
      'click .light-course-read-export': 'exportWord',
      'click .light-course-read-print': 'printContent'
    },

    preRender: function(options) {
      this.prepare = options.prepare;
      this.sourceUrl = options.sourceUrl;
    },

    postRender: function() {
      var self = this;
      if (this.sourceUrl) {
        this.$('.light-course-read-light-only').remove();
        this.$('.light-course-read-images').prop('checked', true);
        this.$('.light-course-read-help').text(Origin.l10n.t('app.fullcoursereadhelp'));
      }
      this.setViewToReady();
      this.setBusy(true);
      this.prepare(function(error) {
        if (self.disposed) return;
        if (error) return self.showError(error);
        self.prepared = true;
        self.revision = self.model.get('revision');
        self.loadContent();
      });
    },

    baseUrl: function() {
      return (this.sourceUrl || 'document-export/' + encodeURIComponent(Origin.sessionModel.get('tenantId')) + '/' +
        encodeURIComponent(this.model.get('_id')) + '/read') + '?images=' + this.images +
        (this.sourceUrl ? '' : '&screenshots=' + this.screenshots + '&ideas=' + this.ideas) +
        (this.revision === undefined ? '' : '&revision=' + encodeURIComponent(this.revision));
    },

    setBusy: function(busy) {
      this.busy = busy;
      this.$('.light-course-read-images, .light-course-read-screenshots, .light-course-read-ideas').prop('disabled', busy || !this.prepared);
      this.$('.light-course-read-export, .light-course-read-print').prop('disabled', busy || !this.content);
      this.$el.attr('aria-busy', String(busy));
    },

    showError: function(response) {
      this.setBusy(false);
      var data = response && response.responseJSON || {};
      this.$('.light-course-read-status').text(data.message || Origin.l10n.t('app.errorgeneric')).prop('hidden', false);
    },

    loadContent: function() {
      if (this.disposed) return;
      var self = this;
      this.images = !!this.$('.light-course-read-images').prop('checked');
      this.screenshots = !!this.$('.light-course-read-screenshots').prop('checked');
      this.ideas = !!this.$('.light-course-read-ideas').prop('checked');
      this.content = null;
      this.$('.light-course-read-output').empty();
      this.$('.light-course-read-status').text(Origin.l10n.t('app.lightcoursereadloading')).prop('hidden', false);
      this.setBusy(true);
      this.request = $.ajax({ url: this.baseUrl() + '&format=json', dataType: 'json', cache: false })
        .done(function(content) {
          if (self.disposed) return;
          self.content = content;
          self.$('.light-course-read-output').html(Handlebars.templates.lightCourseReadContent(content));
          self.$('.light-course-read-status').prop('hidden', true);
          self.setBusy(false);
        }).fail(function(response) {
          if (!self.disposed) self.showError(response);
        });
    },

    exportWord: function(event) {
      event.preventDefault();
      if (this.busy || !this.content) return;
      var self = this;
      this.setBusy(true);
      this.$('.light-course-read-status').prop('hidden', true);
      this.request = exportWord(this.model, {
        url: this.baseUrl() + '&format=docx',
        isDisposed: function() { return self.disposed; },
        success: function() { self.setBusy(false); },
        error: function(response) { self.showError(response); }
      });
    },

    printContent: function(event) {
      event.preventDefault();
      if (this.busy || !this.content) return;
      this.removePrintFrame();
      this.setBusy(true);
      this.$('.light-course-read-status').prop('hidden', true);
      var self = this;
      var frame = this.printFrame = document.createElement('iframe');
      frame.title = Origin.l10n.t('app.lightcoursereadprint');
      frame.style.cssText = 'position:fixed;width:0;height:0;border:0;';
      document.body.appendChild(frame);
      var printDocument = frame.contentDocument;
      printDocument.open();
      printDocument.write('<!doctype html><html><head><meta charset="utf-8"><title></title><style>' +
        'body{font:12pt/1.5 Anuphan,Arial,sans-serif;color:#0E1F33;margin:0;padding:24px;overflow-wrap:break-word}' +
        'h1,h2,h3,h4,h5,h6{font-family:\"Anuphan SemiBold\",Anuphan,Arial,sans-serif;font-weight:normal;line-height:1.3;break-after:avoid}' +
        'h1{font-size:24pt;color:#1C3F66}h2{font-size:18pt;color:#0E1F33}h3{font-size:14pt;color:#006B61;text-transform:uppercase}h4{font-size:12pt;color:#5E6B68}h5{font-size:11pt;color:#0E1F33}h6{font-size:10pt;color:#5E6B68}' +
        'p{white-space:pre-wrap}img{max-width:50%;height:auto;break-inside:avoid}' +
        '.light-course-read-footer{display:grid;grid-template-columns:1fr 1fr 1fr;gap:12px;margin-top:32pt;padding-top:12pt;border-top:2px solid #1C3F66;font-size:8pt;color:#0E1F33}' +
        '.light-course-read-footer>div{display:flex;flex-direction:column;gap:3pt}.light-course-read-footer>div:last-child{text-align:right}' +
        '.light-course-read-footer-logo{display:block;width:120pt;height:auto;margin-bottom:6pt}' +
        '.light-course-read-image-group{display:flex;align-items:flex-start;gap:12px;margin:12px 0;break-inside:avoid}' +
        '.light-course-read-image-group img{max-width:calc(50% - 6px)}' +
        '.light-course-read-idea{display:flex;align-items:flex-start;margin:12px 0;break-inside:avoid}' +
        '.light-course-read-idea-image,.light-course-read-idea-details{width:50%;box-sizing:border-box}' +
        '.light-course-read-idea-image img{max-width:100%}' +
        '.light-course-read-idea-details{border:1px solid #999;padding:8px;font-style:italic}' +
        '.light-course-read-idea-details p{margin:0 0 8px}.light-course-read-idea-details p:last-child{margin-bottom:0}' +
        '.light-course-read-component-type{font-size:9pt;line-height:1.3;margin:18pt 0 0;break-after:avoid}' +
        '.light-course-read-component-type+h3,.light-course-read-component-type+h5{margin-top:3pt}' +
        '.light-course-read-item-separator{border:0;border-top:1px solid #999;margin:12pt 0}' +
        '@media print{body{padding:0}@page{margin:20mm}.light-course-read-page-break{break-before:page;page-break-before:always;height:0;margin:0;border:0}}' +
        '</style></head><body>' + this.$('.light-course-read-output').html() + '</body></html>');
      printDocument.title = this.content.title;
      printDocument.close();
      var pending = Array.prototype.map.call(printDocument.images, function(image) {
        return new Promise(function(resolve, reject) {
          if (image.complete) return image.naturalWidth ? resolve() : reject(new Error('image'));
          image.onload = resolve;
          image.onerror = reject;
        });
      });
      Promise.all(pending).then(function() {
        if (self.disposed || self.printFrame !== frame) return;
        self.setBusy(false);
        frame.contentWindow.onafterprint = function() { self.removePrintFrame(); };
        frame.contentWindow.focus();
        frame.contentWindow.print();
      }).catch(function() {
        if (self.disposed) return;
        self.removePrintFrame();
        self.showError({ responseJSON: { message: Origin.l10n.t('app.lightcoursereadprintfailed') } });
      });
    },

    removePrintFrame: function() {
      if (!this.printFrame) return;
      this.printFrame.remove();
      this.printFrame = null;
    },

    getData: function() { return {}; },

    remove: function() {
      this.disposed = true;
      if (this.request) this.request.abort();
      this.removePrintFrame();
      OriginView.prototype.remove.apply(this, arguments);
    }
  }, { template: 'lightCourseRead' });
});
