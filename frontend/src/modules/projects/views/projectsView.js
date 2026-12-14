// LICENCE https://github.com/adaptlearning/adapt_authoring/blob/master/LICENSE
define(function(require){
  var Origin = require('core/origin');
  var OriginView = require('core/views/originView');
  var ProjectView = require('./projectView');

  var ProjectsView = OriginView.extend({
    className: 'projects',
    supportedLayouts: [
      "grid",
      "list"
    ],

    preRender: function(options) {
      OriginView.prototype.preRender.apply(this, arguments);
      this._isShared = options._isShared;
    },

    postRender: function() {
      this.settings.preferencesKey = 'dashboard';
      this.initUserPreferences();
      this.initEventListeners();
      this.loadLanguages();
      this.initPaging();
    },

    initEventListeners: function() {
      this._doLazyScroll = _.throttle(this.doLazyScroll, 250).bind(this);
      this._onResize = _.debounce(this.onResize, 250).bind(this);

      this.listenTo(Origin, {
        'window:resize': this._onResize,
        'dashboard:refresh': function() { this._onResize(); this.loadLanguages(); },
        'dashboard:dashboardSidebarView:filterBySearch': function(text) { this.doFilter(text) },
        'dashboard:dashboardSidebarView:filterByTags': function(tags) { this.doFilter(null, tags) },
        'dashboard:dashboardSidebarView:filterByLanguage': function(language) { this.doFilter(null, null, true, language); },
        'dashboard:sort:asc': function() { this.doSort('asc'); },
        'dashboard:sort:desc': function() { this.doSort('desc'); },
        'dashboard:sort:updated': function() { this.doSort('updated'); }
      });

      this.supportedLayouts.forEach(function(layout) {
        this.listenTo(Origin, 'dashboard:layout:' + layout, function() { this.doLayout(layout); });
      }, this);

      this.listenTo(this.collection, 'add', this.appendProjectItem);

      $('.contentPane').on('scroll', this._doLazyScroll);
    },

    initUserPreferences: function() {
      var prefs = this.getUserPreferences();

      this.doLayout(prefs.layout);
      this.doSort(prefs.sort, false);
      this.doFilter(prefs.search || '', prefs.tags || [], false, prefs.language || '');
      // set relevant filters as selected
      $("a[data-callback='dashboard:layout:" + prefs.layout + "']").addClass('selected');
      $("a[data-callback='dashboard:sort:" + prefs.sort + "']").addClass('selected');
      // need to refresh this to get latest filters
      prefs = this.getUserPreferences();
      Origin.trigger('options:update:ui', prefs);
      Origin.trigger('sidebar:update:ui', prefs);
    },

    // Set some default preferences
    getUserPreferences: function() {
      var prefs = OriginView.prototype.getUserPreferences.apply(this, arguments);

      if(!prefs.layout) prefs.layout = 'grid';
      if(!prefs.sort) prefs.sort = 'asc';

      return prefs;
    },

    initPaging: function() {
      if(this.resizeTimer) {
        clearTimeout(this.resizeTimer);
        this.resizeTimer = -1;
      }
      // we need to load one course first to check page size
      this.initializingPaging = true;
      this.pageSize = 1;
      this.resetCollection(function(collection) {
        var containerHeight = $(window).height()-this.$el.offset().top;
        var containerWidth = this.$('.projects-inner').width();
        var itemHeight = $('.project-list-item').outerHeight(true);
        var itemWidth = $('.project-list-item').outerWidth(true);
        if (!itemWidth || !itemHeight) {
          this.pageSize = 20;
        } else {
          var columns = Math.max(1, Math.floor(containerWidth/itemWidth));
          var rows = Math.max(1, Math.ceil(containerHeight/itemHeight));
          this.pageSize = columns*rows;
        }
        // need another reset to get the actual pageSize number of items
        this.initializingPaging = false;
        this.resetCollection(this.setViewToReady);
      }.bind(this));
    },

    getProjectsContainer: function() {
      return this.$('.projects-list');
    },

    emptyProjectsContainer: function() {
      Origin.trigger('dashboard:dashboardView:removeSubViews');
      this.getProjectsContainer().empty();
    },

    appendProjectItem: function(model) {
      var creator = model.get('createdBy') || { email: Origin.l10n.t('app.unknownuser') };
      var name = creator.firstName ? creator.firstName + ' ' + creator.lastName : creator.email;
      if(this._isShared && name) model.set('creatorName', name);
      this.getProjectsContainer().append(new ProjectView({ model: model }).$el);
    },

    convertFilterTextToPattern: function(filterText) {
      var pattern = '.*' + filterText.toLowerCase() + '.*';
      return { title: pattern };
    },

    resetCollection: function(cb) {
      if (this.collectionRequest) this.collectionRequest.abort();
      this.emptyProjectsContainer();
      this.fetchCount = 0;
      this.shouldStopFetches = false;
      this.collection.reset();
      this.fetchCollection(cb);
    },

    fetchCollection: function(cb) {
      if(this.shouldStopFetches) {
        return;
      }
      this.isCollectionFetching = true;

      this.collectionRequest = this.collection.fetch({
        data: {
          search: _.extend(this.search, { tags: { $all: this.tags } }),
          language: this.filterLanguage,
          operators : {
            skip: this.fetchCount,
            limit: this.pageSize,
            sort: this.sort,
            collation: { locale: navigator.language.substring(0, 2) }
          }
        },
        success: function(collection, response) {
          this.isCollectionFetching = false;
          this.fetchCount += response.length;
          // stop further fetching if this is the last page
          if(response.length < this.pageSize) this.shouldStopFetches = true;

          this.$('.no-projects').toggleClass('display-none', this.fetchCount > 0);
          if(typeof cb === 'function') cb(collection);
        }.bind(this),
        error: function(collection, response) {
          if (response && response.statusText === 'abort') return;
          this.isCollectionFetching = false;
          Origin.Notify.alert({ type: 'error', text: Origin.l10n.t('app.coursefilterloaderror') });
          this.setViewToReady();
        }.bind(this)
      });
    },

    loadLanguages: function() {
      if (this.languageRequest) this.languageRequest.abort();
      this.languageRequest = $.ajax({ url: this.collection.url + '/languages', type: 'GET', cache: false })
        .done(function(result) {
          if (!result || !Array.isArray(result.languages) || result.languages.some(function(language) {
            return typeof language !== 'string' || language.length > 64 ||
              !/^[a-z0-9]{1,8}(?:-[a-z0-9]{1,8})*$/.test(language);
          })) {
            return Origin.Notify.alert({ type: 'error', text: Origin.l10n.t('app.courselanguagesloaderror') });
          }
          Origin.trigger('dashboard:languages:loaded', result.languages);
        })
        .fail(function(response, status) {
          if (status !== 'abort') Origin.Notify.alert({ type: 'error', text: Origin.l10n.t('app.courselanguagesloaderror') });
        });
    },

    doLazyScroll: function(e) {
      if(this.isCollectionFetching) {
        return;
      }
      var $el = $(e.currentTarget);
      var pxRemaining = this.getProjectsContainer().height() - ($el.scrollTop() + $el.height());
      // we're at the bottom, fetch more
      if (pxRemaining <= 0) this.fetchCollection();
    },

    doLayout: function(layout) {
      if(this.supportedLayouts.indexOf(layout) === -1) {
        return;
      }
      this.getProjectsContainer().attr('data-layout', layout);
      this.setUserPreference('layout', layout);
    },

    doSort: function(sort, fetch) {
      switch(sort) {
        case "desc":
          this.sort = { title: -1 };
          break;
        case "updated":
          this.sort = { updatedAt: -1 };
          break;
        case "asc":
        default:
          sort = "asc";
          this.sort = { title: 1 };
      }
      this.setUserPreference('sort', sort);
      if (fetch !== false) {
        if (this.initializingPaging) this.initPaging();
        else this.resetCollection();
      }
    },

    doFilter: function(text, tags, fetch, language) {
      if (text !== null && text !== undefined) {
        this.filterText = text;
        this.search = this.convertFilterTextToPattern(text);
        this.setUserPreference('search', text, true);
      }
      if (tags !== null && tags !== undefined) {
        this.tags = _.pluck(tags, 'id');
        this.setUserPreference('tags', tags, true);
      }
      if (language !== null && language !== undefined) {
        this.filterLanguage = language;
        this.setUserPreference('language', language, true);
      }

      if (fetch !== false) {
        if (this.initializingPaging) this.initPaging();
        else this.resetCollection();
      }
    },

    onResize: function() {
      this.initPaging();
    },

    remove: function() {
      $('.contentPane').off('scroll', this._doLazyScroll);
      if (this.collectionRequest) this.collectionRequest.abort();
      if (this.languageRequest) this.languageRequest.abort();

      OriginView.prototype.remove.apply(this, arguments);
    }

  }, {
    template: 'projects'
  });

  return ProjectsView;
});
