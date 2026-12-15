// LICENCE https://github.com/adaptlearning/adapt_authoring/blob/master/LICENSE
define(function(require) {
  var Origin = require('core/origin');
  var OriginView = require('core/views/originView');

  var LightCourseClientsView = OriginView.extend({
    className: 'light-course-clients',
    events: {
      'click .light-course-clients-new': 'onNew',
      'click .light-course-clients-open': 'onOpen',
      'click .light-course-clients-save': 'onSave',
      'click .light-course-clients-delete': 'onDelete',
      'click .light-course-clients-upload': 'onUpload',
      'click .light-course-clients-document-delete': 'onDeleteDocument'
    },

    preRender: function() {
      this.clients = [];
      this.current = null;
    },

    postRender: function() {
      this.showEditor(null);
      this.loadClients();
      this.setViewToReady();
    },

    fail: function(response) {
      var message = response && response.responseJSON && response.responseJSON.message || Origin.l10n.t('app.errorgeneric');
      Origin.Notify.alert({ type: 'error', text: message });
    },

    loadClients: function(afterLoad) {
      var self = this;
      if (this.listRequest) this.listRequest.abort();
      this.listRequest = $.get('api/content/lightcourseclient').done(function(clients) {
        if (self.disposed) return;
        if (!Array.isArray(clients)) return self.fail();
        self.clients = clients.sort(function(a, b) { return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }); });
        if (self.current) self.current = self.clients.find(function(client) { return client._id === self.current._id; }) || null;
        self.renderList();
        self.renderDocuments();
        if (afterLoad) afterLoad();
      }).fail(function(response, status) {
        if (!self.disposed && status !== 'abort') self.fail(response);
      });
      return this.listRequest;
    },

    renderList: function() {
      var $rows = this.$('.light-course-clients-rows').empty();
      this.clients.forEach(function(client) {
        $rows.append($('<div></div>').append($('<button type="button" class="btn secondary-hollow light-course-clients-open"></button>')
          .attr('data-id', client._id).text(client.name)));
      });
    },

    showEditor: function(client) {
      if (this.notesForm) this.notesForm.remove();
      this.current = client;
      this.$('.light-course-clients-editor-heading').text(client ? client.name : Origin.l10n.t('app.lightcourseclientnew'));
      this.$('.light-course-clients-name').val(client ? client.name : '');
      this.notesForm = new Backbone.Form({
        schema: { notes: { type: 'TextArea', title: Origin.l10n.t('app.lightcourseclientnotes') } },
        data: { notes: client && client.notes || '' }
      }).render();
      this.$('.light-course-clients-notes').empty().append(this.notesForm.el);
      this.initial = { name: client ? client.name : '', notes: client && client.notes || '' };
      this.$('.light-course-clients-delete, .light-course-clients-documents').toggle(Boolean(client));
      this.renderDocuments();
    },

    hasChanges: function() {
      return this.$('.light-course-clients-name').val() !== this.initial.name ||
        this.notesForm.getValue().notes !== this.initial.notes;
    },

    openEditor: function(client) {
      if (this.pending) return;
      var self = this;
      if (!this.hasChanges()) return this.showEditor(client);
      Origin.Notify.confirm({
        type: 'warning', title: Origin.l10n.t('app.lightcourseclientdiscardtitle'),
        text: Origin.l10n.t('app.lightcourseclientdiscard'),
        callback: function(confirmed) { if (confirmed && !self.disposed) self.showEditor(client); }
      });
    },

    onNew: function() { this.openEditor(null); },

    onOpen: function(event) {
      var id = $(event.currentTarget).attr('data-id');
      var client = this.clients.find(function(item) { return String(item._id) === id; });
      if (client) this.openEditor(client);
    },

    onSave: function() {
      if (this.pending) return;
      var self = this;
      var name = this.$('.light-course-clients-name').val().trim();
      if (!name) return this.fail({ responseJSON: { message: Origin.l10n.t('app.lightcourseclientnamerequired') } });
      var data = { name: name, notes: this.notesForm.getValue().notes || '' };
      var id = this.current && this.current._id;
      var refreshing = false;
      this.setPending(true);
      $.ajax({
        url: 'api/content/lightcourseclient' + (id ? '/' + encodeURIComponent(id) : ''),
        type: id ? 'PUT' : 'POST',
        contentType: 'application/json',
        data: JSON.stringify(data)
      }).done(function(result) {
        if (self.disposed) return;
        self.current = { _id: id || result._id };
        self.initial = { name: data.name, notes: data.notes };
        self.$('.light-course-clients-delete, .light-course-clients-documents').show();
        refreshing = true;
        self.loadClients(function() {
          if (!self.current) return self.fail({ responseJSON: { message: Origin.l10n.t('app.lightcourseclientunavailable') } });
          self.$('.light-course-clients-editor-heading').text(self.current.name);
          Origin.Notify.alert({ type: 'success', text: Origin.l10n.t('app.lightcourseclientsaved') });
        }).always(function() { if (!self.disposed) self.setPending(false); });
      }).fail(function(response) { if (!self.disposed) self.fail(response); })
        .always(function() { if (!self.disposed && !refreshing) self.setPending(false); });
    },

    setPending: function(pending) {
      this.pending = pending;
      this.$('.light-course-clients-save, .light-course-clients-delete, .light-course-clients-upload, ' +
        '.light-course-clients-document-delete, .light-course-clients-new, .light-course-clients-open')
        .prop('disabled', pending);
    },

    onDelete: function() {
      if (this.pending || !this.current) return;
      var self = this;
      Origin.Notify.confirm({
        type: 'warning', destructive: true,
        title: Origin.l10n.t('app.lightcourseclientdelete'),
        text: Origin.l10n.t('app.lightcourseclientdeleteconfirm', { name: this.current.name }),
        callback: function(confirmed) {
          if (!confirmed || self.disposed || self.pending) return;
          self.setPending(true);
          $.ajax({ url: 'api/content/lightcourseclient/' + encodeURIComponent(self.current._id), type: 'DELETE' })
            .done(function() { if (!self.disposed) { self.showEditor(null); self.loadClients(); } })
            .fail(function(response) { if (!self.disposed) self.fail(response); })
            .always(function() { if (!self.disposed) self.setPending(false); });
        }
      });
    },

    renderDocuments: function() {
      var self = this;
      var $list = this.$('.light-course-clients-document-list').empty();
      if (!this.current) return;
      (this.current.documents || []).forEach(function(document) {
        var url = 'api/content/lightcourseclient/' + encodeURIComponent(self.current._id) +
          '/documents/' + encodeURIComponent(document.id);
        $list.append($('<li></li>').append($('<a></a>').attr('href', url).attr('download', '').text(document.name))
          .append(' ').append($('<button type="button" class="btn secondary-hollow light-course-clients-document-delete"></button>')
            .attr('data-id', document.id).text(Origin.l10n.t('app.remove'))));
      });
    },

    onUpload: function() {
      if (this.pending || !this.current) return;
      var file = this.$('.light-course-clients-file')[0].files[0];
      if (!file) return this.fail({ responseJSON: { message: Origin.l10n.t('app.lightcourseclientfilerequired') } });
      var data = new FormData();
      data.append('file', file);
      var self = this;
      this.setPending(true);
      $.ajax({
        url: 'api/content/lightcourseclient/' + encodeURIComponent(this.current._id) + '/documents/upload',
        type: 'POST', data: data, processData: false, contentType: false
      }).done(function() {
        if (self.disposed) return;
        self.$('.light-course-clients-file').val('');
        self.loadClients();
      }).fail(function(response) { if (!self.disposed) self.fail(response); })
        .always(function() { if (!self.disposed) self.setPending(false); });
    },

    onDeleteDocument: function(event) {
      if (this.pending || !this.current) return;
      var self = this, id = $(event.currentTarget).attr('data-id');
      Origin.Notify.confirm({
        type: 'warning', destructive: true, title: Origin.l10n.t('app.lightcourseclientdocumentdelete'),
        text: Origin.l10n.t('app.lightcourseclientdocumentdeleteconfirm'),
        callback: function(confirmed) {
          if (!confirmed || self.disposed || self.pending) return;
          self.setPending(true);
          $.ajax({ url: 'api/content/lightcourseclient/' + encodeURIComponent(self.current._id) +
            '/documents/' + encodeURIComponent(id), type: 'DELETE' })
            .done(function() { if (!self.disposed) self.loadClients(); })
            .fail(function(response) { if (!self.disposed) self.fail(response); })
            .always(function() { if (!self.disposed) self.setPending(false); });
        }
      });
    },

    remove: function() {
      this.disposed = true;
      if (this.listRequest) this.listRequest.abort();
      if (this.notesForm) this.notesForm.remove();
      return OriginView.prototype.remove.apply(this, arguments);
    }
  }, { template: 'lightCourseClients' });

  return LightCourseClientsView;
});
