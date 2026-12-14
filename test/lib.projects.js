var assert = require('assert');
var fs = require('fs');
var path = require('path');
var vm = require('vm');
var _ = require('underscore');

function load(file, dependencies, globals) {
  var result;
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', file), 'utf8'), Object.assign({
    _: _,
    define: function(factory) { result = factory(function(name) { return dependencies[name]; }); }
  }, globals));
  return result;
}

describe('course dashboard language filter', function() {
  it('combines language, title and tag filters in paginated requests', function() {
    var requests = [], aborted = 0, preferences = {};
    var origin = { trigger: function() {}, l10n: { t: function(key) { return key; } } };
    var proto = load('frontend/src/modules/projects/views/projectsView.js', {
      'core/origin': origin,
      'core/views/originView': { extend: function(value) { return value; } },
      './projectView': function() {}
    }, { navigator: { language: 'en-GB' } });
    var view = Object.create(proto);
    view.setUserPreference = function(key, value) { preferences[key] = value; };
    view.emptyProjectsContainer = function() {};
    view.collection = {
      reset: function() {},
      fetch: function(options) {
        requests.push(options);
        return { abort: function() { aborted++; } };
      }
    };
    view.pageSize = 10;
    view.sort = { title: 1 };
    view.doFilter('example', [{ id: 'tag' }], false, 'fr');
    view.resetCollection();
    assert.strictEqual(requests[0].data.language, 'fr');
    assert.strictEqual(requests[0].data.search.title, '.*example.*');
    assert.strictEqual(requests[0].data.search.tags.$all[0], 'tag');
    view.doFilter(null, null, true, 'es');
    assert.strictEqual(aborted, 1);
    assert.strictEqual(requests[1].data.language, 'es');
    assert.strictEqual(requests[1].data.search.title, '.*example.*');
    assert.strictEqual(requests[1].data.search.tags.$all[0], 'tag');
    view.doFilter('other');
    assert.strictEqual(requests[2].data.language, 'es');
    assert.strictEqual(requests[2].data.search.tags.$all[0], 'tag');
    view.doFilter(null, []);
    assert.strictEqual(requests[3].data.language, 'es');
    assert.strictEqual(requests[3].data.search.title, '.*other.*');
    assert.strictEqual(requests[3].data.search.tags.$all.length, 0);
    assert.strictEqual(preferences.language, 'es');
  });

  it('updates the language selector and clears a saved language no longer available', function() {
    var events = [], select = {
      options: [], value: '',
      empty: function() { this.options = []; return this; },
      val: function(value) { this.value = value; return this; },
      prop: function(key, value) { this[key] = value; return this; }
    };
    function jquery() {
      return {
        val: function(value) { this.value = value; return this; },
        text: function(value) { this.label = value; return this; },
        appendTo: function(element) { element.options.push(this); return this; }
      };
    }
    var proto = load('frontend/src/modules/projects/views/projectsSidebarView.js', {
      'core/origin': { l10n: { t: function(key) { return key; } },
        trigger: function(name, value) { events.push([name, value]); } },
      'modules/sidebar/views/sidebarItemView': { extend: function(value) { return value; } }
    }, { $: jquery });
    var view = Object.create(proto);
    view.$ = function() { return select; };
    view.language = 'fr';
    view.updateLanguages(['en', 'fr']);
    assert.strictEqual(select.value, 'fr');
    assert.strictEqual(select.disabled, false);
    assert.deepStrictEqual(select.options.map(function(item) { return item.value; }), ['', 'en', 'fr']);
    view.updateLanguages(['en']);
    assert.strictEqual(select.value, '');
    assert.strictEqual(events[0][0], 'dashboard:dashboardSidebarView:filterByLanguage');
    assert.strictEqual(events[0][1], '');
  });
});
