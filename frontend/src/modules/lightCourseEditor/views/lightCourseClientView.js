// LICENCE https://github.com/adaptlearning/adapt_authoring/blob/master/LICENSE
define(function(require) {
  var Origin = require('core/origin');
  var OriginView = require('core/views/originView');

  var LightCourseClientView = OriginView.extend({
    className: 'light-course-client',

    events: {
      'change .light-course-client-select': 'onClientChanged',
      'click .light-course-client-refresh': 'loadClients'
    },

    preRender: function(options) {
      this.onChange = options.onChange;
      this.listenTo(this.model, 'change:conversionStatus', this.updateLock);
    },

    postRender: function() {
      this.loadClients();
      this.setViewToReady();
    },

    loadClients: function(event) {
      if (event) event.preventDefault();
      var self = this;
      if (this.request) this.request.abort();
      this.$('.light-course-client-select').prop('disabled', true);
      this.request = $.get('api/content/lightcourseclient').done(function(clients) {
        if (self.disposed) return;
        if (!Array.isArray(clients)) return self.showError(Origin.l10n.t('app.lightcourseclientsloaderror'));
        self.clients = clients.slice().sort(function(a, b) { return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }); });
        self.renderClients();
      }).fail(function(response, status) {
        if (!self.disposed && status !== 'abort') self.showError(Origin.l10n.t('app.lightcourseclientsloaderror'));
      });
    },

    showError: function(message) {
      this.$('.light-course-client-status').text(message);
      Origin.Notify.alert({ type: 'error', text: message });
    },

    renderClients: function() {
      var selected = this.model.get('clientId') || '';
      var $select = this.$('.light-course-client-select').empty();
      $select.append($('<option></option>').val('').text(Origin.l10n.t('app.lightcoursenoclient')));
      this.clients.forEach(function(client) {
        $select.append($('<option></option>').val(client._id).text(client.name));
      });
      if (selected && !this.clients.some(function(client) { return String(client._id) === String(selected); })) {
        $select.append($('<option></option>').val(selected).text(Origin.l10n.t('app.lightcourseclientunavailable')));
        this.$('.light-course-client-status').text(Origin.l10n.t('app.lightcourseclientunavailable'));
      } else {
        this.$('.light-course-client-status').empty();
      }
      $select.val(selected).prop('disabled', Boolean(this.model.isLocked && this.model.isLocked()));
      this.renderDetails();
    },

    updateLock: function() {
      this.$('.light-course-client-select').prop('disabled', !this.clients || Boolean(this.model.isLocked && this.model.isLocked()));
    },

    renderDetails: function() {
      var id = this.model.get('clientId');
      var client = (this.clients || []).find(function(item) { return String(item._id) === String(id); });
      var $details = this.$('.light-course-client-details').empty();
      if (!client) return;
      if (client.notes) {
        var $frame = $('<iframe class="light-course-client-notes" sandbox=""></iframe>');
        $frame.attr('title', Origin.l10n.t('app.lightcourseclientnotes'));
        $frame.attr('srcdoc', '<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'">' +
          '<style>body{font-family:sans-serif;overflow-wrap:anywhere}p{font-size: 13px;}</style>' + client.notes);
        $details.append($('<h3></h3>').text(Origin.l10n.t('app.lightcourseclientnotes'))).append($frame);
      }
      if (client.documents && client.documents.length) {
        var $list = $('<ul></ul>');
        client.documents.forEach(function(document) {
          var url = 'api/content/lightcourseclient/' + encodeURIComponent(client._id) +
            '/documents/' + encodeURIComponent(document.id);
          $list.append($('<li></li>').append($('<a></a>').attr('href', url).attr('download', '').text(document.name)));
        });
        $details.append($('<h3></h3>').text(Origin.l10n.t('app.lightcourseclientdocuments'))).append($list);
      }
    },

    onClientChanged: function(event) {
      if (this.model.isLocked && this.model.isLocked()) {
        this.$('.light-course-client-select').val(this.model.get('clientId') || '');
        return;
      }
      this.model.set('clientId', $(event.currentTarget).val());
      this.renderDetails();
      if (this.onChange) this.onChange();
    },

    remove: function() {
      this.disposed = true;
      if (this.request) this.request.abort();
      return OriginView.prototype.remove.apply(this, arguments);
    }
  }, { template: 'lightCourseClient' });

  return LightCourseClientView;
});
