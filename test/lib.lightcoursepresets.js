var assert = require('assert');
var fs = require('fs');
var path = require('path');
var vm = require('vm');
var createRequire = require('module').createRequire;
var _ = require('underscore');
var ROOT = path.join(__dirname, '..');

function load(relativePath, mocks, globals) {
  var filename = path.join(ROOT, relativePath);
  var module = { exports: {} };
  var nativeRequire = createRequire(filename);
  function resolve(name) {
    return Object.prototype.hasOwnProperty.call(mocks, name) ? mocks[name] : nativeRequire(name);
  }
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), Object.assign({
    module: module, exports: module.exports, require: resolve, _: _,
    console: console, setTimeout: setTimeout,
    define: function(deps, factory) {
      module.exports = factory ? factory.apply(null, deps.map(resolve)) : deps(resolve);
    }
  }, globals), { filename: filename });
  return module.exports;
}

function copy(value) { return JSON.parse(JSON.stringify(value)); }
var Backbone = load('frontend/src/libraries/backbone.js', { underscore: _ });
var courseCheckHighlights = require('../frontend/src/modules/lightCourseEditor/courseCheckHighlights');

function Element() { this.children = []; this.value = ''; this.handlers = {}; this.attributes = {}; }
Element.prototype.empty = function() { this.children = []; return this; };
Element.prototype.append = function(child) { this.children.push(child); return this; };
Element.prototype.attr = function(key, value) {
  if (value === undefined) return this.attributes[key];
  this.attributes[key] = value;
  if (key === 'value') this.value = value;
  return this;
};
Element.prototype.prop = function() { return this; };
Element.prototype.text = function(value) { this.label = value; return this; };
Element.prototype.html = function(value) { this.content = value; return this; };
Element.prototype.toggleClass = function(name, enabled) { this.hidden = enabled; return this; };
Element.prototype.remove = function() { this.removed = true; return this; };
Element.prototype.val = function(value) { if (value === undefined) return this.value; this.value = value; return this; };
Element.prototype.on = function(event, handler) { this.handlers[event] = handler; return this; };
Element.prototype.addClass = Element.prototype.removeClass = Element.prototype.trigger =
  Element.prototype.filter = Element.prototype.first = function() { return this; };

function treeHarness() {
  var requests = [];
  var alerts = [];
  var containers = {};
  var events = [];
  var confirmations = [];
  var renderedContexts = [];
  function $(selector) { return selector instanceof Element ? selector : new Element(); }
  $.get = function() {
    var request = {};
    requests.push(request);
    return {
      done: function(callback) { request.done = callback; return this; },
      fail: function(callback) { request.fail = callback; return this; }
    };
  };
  var origin = {
    trigger: function(name) { events.push(name); }, l10n: { t: function(key) { return key; } },
    Notify: { alert: function(alert) { alerts.push(alert); }, confirm: function(options) { confirmations.push(options); } }
  };
  var proto = load('frontend/src/modules/lightCourseEditor/views/lightCourseTreeView.js', {
    'core/origin': origin,
    'core/views/originView': { extend: function(proto) { return proto; } },
    './lightCourseComponentFormView': {},
    './lightCourseCommentsView': {},
    '../courseCheckHighlights': courseCheckHighlights,
    '../wordCount': { countComponentWords: function() { return 0; } },
    '../fieldPreview': function() { return []; }
  }, { $: $, Backbone: Backbone, Handlebars: { templates: {
    lightCourseTreeRootNodes: function(context) { renderedContexts.push(copy(context)); return '<tree>'; }
  } } });
  var node = { _id: 'component', type: 'component', _component: 'text', body: 'Original' };
  var tree = Object.assign(Object.create(proto), {
    openComponentNodeId: node._id, componentTypes: [{ component: 'text' }, { component: 'graphic' }],
    tree: { children: [node] },
    $: function(selector) { return containers[selector] || (containers[selector] = new Element()); },
    renderTree: function() {},
    renderComponentForm: function(node) { this.rendered = copy(node); }
  });
  return { tree: tree, node: node, containers: containers, requests: requests, alerts: alerts,
    events: events, renderedContexts: renderedContexts, confirmations: confirmations, origin: origin };
}

var PRESET = { _id: 'text-default', name: 'Text default', isDefault: true, values: { body: 'Default body', items: [{ title: 'Item' }] } };

describe('Light Editor alphabetical ordering', function() {
  var alphabetical = require('../frontend/src/modules/lightCourseEditor/alphabetical');
  it('sorts named values naturally, ignores case/markup and keeps blank new entries last', function() {
    var values = [{ title: '' }, { title: '<p>zebra</p>' }, { title: 'alpha 10' }, { title: 'Alpha 2' }];
    assert.deepStrictEqual(values.sort(alphabetical.compare).map(function(item) { return item.title; }),
      ['Alpha 2', 'alpha 10', '<p>zebra</p>', '']);
    assert.strictEqual(alphabetical.compare({ term: 'a' }, { term: 'B' }) < 0, true);
    assert.strictEqual(alphabetical.compare(new Backbone.Model({ name: 'a' }), new Backbone.Model({ name: 'B' })) < 0, true);
    assert.strictEqual(alphabetical.compare({ title: 'Same' }, { title: 'same' }), 0);
  });
  it('preserves authored tree and nested component item order', function() {
    var tree = { children: [
      { _id: 'z', title: 'Zebra', children: [] },
      { _id: 'a', title: 'Alpha', children: [
        { title: 'Z article', children: [] },
        { title: 'A article', children: [{ title: 'Block', children: [
          { _id: 'left', title: 'Z component', _layout: 'left' },
          { _id: 'right', title: 'A component', _layout: 'right', _items: [
            { title: 'Z item' }, { title: 'A item' }
          ] }
        ] }] }
      ] }
    ] };
    assert.deepStrictEqual(tree.children.map(function(node) { return node._id; }), ['z', 'a']);
    assert.strictEqual(tree.children[1].children[0].title, 'Z article');
    assert.deepStrictEqual(tree.children[1].children[1].children[0].children.map(function(node) {
      return [node._id, node._layout];
    }), [['left', 'left'], ['right', 'right']]);
    assert.deepStrictEqual(tree.children[1].children[1].children[0].children[1]._items.map(function(item) {
      return item.title;
    }), ['Z item', 'A item']);
    var h = treeHarness();
    h.tree.tree = tree;
    assert.strictEqual(h.tree.getContentTree(), tree);
    assert.strictEqual(h.tree.findNode('right').node.title, 'A component');
  });
});

describe('Light Course tree sibling reordering', function() {
  it('keeps moved page, article and block siblings in the chosen order', function() {
    var h = treeHarness();
    h.tree.tree = { children: [
      { _id: 'page-z', type: 'page', title: 'Z page', children: [
        { _id: 'article-z', type: 'article', title: 'Z article', children: [
          { _id: 'block-z', type: 'block', title: 'Z block', children: [] },
          { _id: 'block-a', type: 'block', title: 'A block', children: [] }
        ] },
        { _id: 'article-a', type: 'article', title: 'A article', children: [] }
      ] },
      { _id: 'page-a', type: 'page', title: 'A page', children: [] }
    ] };

    h.tree.moveNode('page-a', -1);
    h.tree.moveNode('article-a', -1);
    h.tree.moveNode('block-a', -1);

    var tree = h.tree.getContentTree();
    assert.deepStrictEqual(tree.children.map(function(node) { return node._id; }), ['page-a', 'page-z']);
    assert.deepStrictEqual(tree.children[1].children.map(function(node) { return node._id; }), ['article-a', 'article-z']);
    assert.deepStrictEqual(tree.children[1].children[1].children.map(function(node) { return node._id; }), ['block-a', 'block-z']);
    assert.deepStrictEqual(h.events, [
      'lightCourseEditor:autosave',
      'lightCourseEditor:autosave',
      'lightCourseEditor:autosave'
    ]);
  });

  it('moves a page within its submenu without changing its parent', function() {
    var h = treeHarness();
    h.tree.tree = { children: [
      { _id: 'submenu', type: 'submenu', title: 'Module', children: [
        { _id: 'page-z', type: 'page', title: 'Z page', children: [] },
        { _id: 'page-a', type: 'page', title: 'A page', children: [] }
      ] }
    ] };

    h.tree.moveNode('page-a', -1);

    var submenu = h.tree.getContentTree().children[0];
    assert.deepStrictEqual(submenu.children.map(function(node) { return node._id; }), ['page-a', 'page-z']);
    assert.strictEqual(submenu._id, 'submenu');
    assert.deepStrictEqual(h.events, ['lightCourseEditor:autosave']);
  });
});

describe('Light Course component inline list schemas', function() {
  it('converts real scaffold item schemas, including nested objects and lists, into editor types', function() {
    function List() {}
    List.Item = function Item() {};
    function ObjectEditor() {}
    function TextEditor() {}
    function TextAreaEditor() {}
    function AssetEditor() {}
    var editors = { Object: ObjectEditor, Text: TextEditor, TextArea: TextAreaEditor,
      'LightCourseAsset:image': AssetEditor, List: { Modal: {} } };
    var origin = { on: function() {}, l10n: { t: function(key) { return key; } } };
    var mocks = {
      'core/origin': origin, 'core/helpers': {}, './schemas': {},
      'backbone-forms': {}, 'backbone-forms-lists': {}, './backboneFormsOverrides': {},
      './views/scaffoldAssetView': {}, './views/scaffoldAssetItemView': {},
      './views/scaffoldCodeEditorView': {}, './views/scaffoldColourPickerView': {},
      './views/scaffoldDisplayTitleView': {}, './views/scaffoldItemsModalView': {},
      './views/scaffoldListView': {}, './views/scaffoldTagsView': {}, './views/scaffoldUsersView': {}
    };
    editors.Checkbox = function Checkbox() {};
    load('frontend/src/modules/scaffold/index.js', mocks, {
      Backbone: { Form: { editors: editors, validators: { required: function() {} }, Field: { prototype: {
        createTitle: function() { return this.key; }
      } } } }
    });
    var prepare = load('frontend/src/modules/lightCourseEditor/inlineListSchema.js', {
      'core/origin': origin,
      './inlineListEditor': function() { return List; }
    }, { Backbone: { Form: { editors: editors } } });
    var refs = { resources: [] };
    var raw = { _items: { type: 'array', items: { type: 'object', properties: {
      title: { type: 'string', validators: ['required'] },
      graphic: { type: 'object', properties: { src: { type: 'string', inputType: 'LightCourseAsset:image' } } },
      children: { type: 'array', items: { type: 'object', properties: {
        body: { type: 'string', inputType: 'TextArea', lightCourseRefs: refs }
      } } },
      _lightCourseIdeaAssets: { type: 'array', items: { type: 'object', properties: {
        src: { type: 'string', inputType: 'LightCourseAsset:image' }
      } } }
    } } } };
    var fields = prepare(origin.scaffold.buildSchema(raw));
    var items = fields._items;
    assert.strictEqual(items.type, List);
    assert.strictEqual(items.itemType, ObjectEditor);
    assert.strictEqual(items.itemClass, List.Item);
    assert.strictEqual(items.itemSchema.type, ObjectEditor);
    assert.strictEqual(items.itemSchema.subSchema, items.subSchema);
    assert.strictEqual(items.preserveOrder, true);
    assert.strictEqual(items.subSchema.children.type, List);
    assert.strictEqual(items.subSchema.children.itemSchema.type, ObjectEditor);
    assert.strictEqual(items.subSchema.title.type, 'Text');
    assert.strictEqual(items.subSchema.title.validators[0], 'required');
    assert.strictEqual(items.subSchema.graphic.subSchema.src.type, 'LightCourseAsset:image');
    assert.strictEqual(items.subSchema.children.subSchema.body.type, 'TextArea');
    assert.strictEqual(items.subSchema.children.subSchema.body.lightCourseRefs, refs);
    assert.strictEqual(items.subSchema._lightCourseIdeaAssets.type, List);
    assert.strictEqual(items.subSchema._lightCourseIdeaAssets.itemSchema.type, ObjectEditor);
    assert.strictEqual(items.subSchema._lightCourseIdeaAssets.subSchema.src.type, 'LightCourseAsset:image');
    assert.strictEqual(items.confirmDelete, false);

    var isolatedBackbone = load('frontend/src/libraries/backbone.js', { underscore: _ });
    var Form = load('frontend/src/libraries/backbone-forms.js', {
      jquery: {}, underscore: _, backbone: isolatedBackbone
    });
    Object.assign(Form.editors, editors);
    [items.subSchema.title, items.subSchema.graphic.subSchema.src,
      items.subSchema.children.subSchema.body].forEach(function(field) {
      var context = { createTitle: function() { return ''; }, createEditorId: function() { return 'item'; } };
      context.schema = Form.Field.prototype.createSchema.call(context, field);
      assert.doesNotThrow(function() { Form.Field.prototype.createEditor.call(context); });
    });
  });
  it('uses a text editor for list items without an explicit type', function() {
    function List() {}
    List.Item = function Item() {};
    function Text() {}
    var prepare = load('frontend/src/modules/lightCourseEditor/inlineListSchema.js', {
      'core/origin': {}, './inlineListEditor': function() { return List; }
    }, { Backbone: { Form: { editors: { Text: Text } } } });
    var field = prepare({ tags: { type: 'List', subSchema: { type: 'string' } } }).tags;
    assert.strictEqual(field.itemType, Text);
    assert.strictEqual(field.itemSchema.type, Text);
  });
});

describe('Light Course idea asset editor focus', function() {
  it('renders saved ideas and focuses newly added ideas without throwing', function() {
    var isolatedBackbone = load('frontend/src/libraries/backbone.js', { underscore: _ });
    var Form = load('frontend/src/libraries/backbone-forms.js', {
      jquery: {}, underscore: _, backbone: isolatedBackbone
    });
    load('frontend/src/libraries/backbone-forms-lists.js', {
      jquery: {}, underscore: _, backbone: isolatedBackbone, 'backbone-forms': Form
    });
    var Asset = load('frontend/src/modules/lightCourseEditor/views/lightCourseBankAssetFieldView.js', {
      'core/origin': { on: function() {} }, '../lightCourseAssetContext': {},
      '../alphabetical': {}, 'backbone-forms': Form
    }, { Backbone: isolatedBackbone });
    var makeList = load('frontend/src/modules/lightCourseEditor/inlineListEditor.js', {
      'core/origin': {}, './alphabetical': {}, './ideaLinks': {}
    }, { Backbone: isolatedBackbone, Handlebars: { templates: {} } });
    var asset = Object.create(Asset.prototype);
    var focusCount = 0, blurCount = 0;
    asset.el = { contains: function(target) { return target === 'inside'; } };
    asset.$ = function(selector) {
      return {
        focus: function() {
          assert.strictEqual(selector, '.light-course-bank-asset-browse');
          focusCount++;
          asset.events.focusin.call(asset);
        },
        blur: function() {
          assert.strictEqual(selector, ':focus');
          blurCount++;
          asset.events.focusout.call(asset, { relatedTarget: null });
        }
      };
    };
    var nestedForm = {
      focus: Form.prototype.focus,
      fieldsets: [{ getFieldAt: function() { return { editor: asset }; } }]
    };
    var objectEditor = Object.assign({
      focus: Form.editors.Object.prototype.focus, nestedForm: nestedForm
    }, isolatedBackbone.Events);
    function ListItem() { this.editor = objectEditor; }
    ListItem.prototype.render = function() { return this; };
    var list = Object.assign(Object.create(makeList().prototype), {
      ListItem: ListItem, Editor: Form.editors.Object, schema: {}, items: [],
      $list: { append: function() {} }, sortItems: function() {}
    });

    list.rendering = true;
    assert.doesNotThrow(function() { list.addItem({ src: 'saved-image', notes: 'Existing idea' }); });
    assert.strictEqual(list.items.length, 1);
    assert.strictEqual(focusCount, 1);
    assert.strictEqual(asset.hasFocus, true);
    asset.events.focusout.call(asset, { relatedTarget: 'inside' });
    assert.strictEqual(asset.hasFocus, true);
    asset.blur();
    assert.strictEqual(blurCount, 1);
    assert.strictEqual(asset.hasFocus, false);

    list.rendering = false;
    assert.doesNotThrow(function() { list.addItem(undefined, true); });
    assert.strictEqual(list.items.length, 2);
    assert.strictEqual(focusCount, 2);
  });
});
var PRESET_PICKER = '.light-course-tree-component-editor-preset-picker';

describe('Course check field highlights', function() {
  function element() {
    return { classes: [], addClass: function(name) { this.classes.push(name); } };
  }
  function field(editor) { return { $el: element(), editor: editor || {} }; }

  it('groups unique paths by component and ignores non-component findings', function() {
    var result = courseCheckHighlights.byComponent([
      { componentId: 'one', field: 'body' }, { componentId: 'one', field: 'body' },
      { componentId: 'two', field: 'title' }, { nodeId: 'page', field: 'body' }
    ]);
    assert.deepStrictEqual(copy(result), { one: ['body'], two: ['title'] });
  });

  it('highlights exact fields in objects and inline or modal list items', function() {
    var body = field(), nested = field(), wrong = field(), modalBody = field();
    var inlineItem = { $el: element(), editor: { nestedForm: { fields: { title: nested } } } };
    var otherItem = { $el: element(), editor: { nestedForm: { fields: { title: wrong } } } };
    var modalEditor = Object.assign({}, Backbone.Events);
    var modalItem = { $el: element(), editor: modalEditor };
    var form = { fields: {
      body: body,
      properties: field({ nestedForm: { fields: {
        _items: field({ items: [otherItem, inlineItem] }),
        _popup: field({ nestedForm: { fields: { body: field() } } }),
        _modal: field({ items: [modalItem] })
      } } })
    } };
    var owner = Object.assign({}, Backbone.Events);
    courseCheckHighlights.mark(form, ['body', '_items[1].title', '_modal[0].body', '_items[1]..title'], owner);
    assert.deepStrictEqual(body.$el.classes, ['course-check-field']);
    assert.deepStrictEqual(inlineItem.$el.classes, ['course-check-list-item']);
    assert.deepStrictEqual(nested.$el.classes, ['course-check-field']);
    assert.deepStrictEqual(wrong.$el.classes, []);
    assert.deepStrictEqual(modalItem.$el.classes, ['course-check-list-item']);
    modalEditor.modalForm = { fields: { body: modalBody } };
    modalEditor.trigger('open');
    assert.deepStrictEqual(modalBody.$el.classes, ['course-check-field']);
    var reopened = field();
    modalEditor.modalForm = { fields: { body: reopened } };
    modalEditor.trigger('open');
    assert.deepStrictEqual(reopened.$el.classes, ['course-check-field']);
    owner.stopListening();
  });
});

describe('component comment status indicators (isolated)', function() {
  it('ignores deleted comments and hides indicators outside course comment-enabled trees', function() {
    var h = treeHarness();
    h.tree.enableComments = true;
    assert.strictEqual(h.tree.buildNodeMeta([h.node]).component.hasComments, false);
    h.node._comments = [{ _id: 'deleted', parentId: null, deleted: true, resolved: false }];
    assert.strictEqual(h.tree.buildNodeMeta([h.node]).component.hasComments, false);
    h.node._comments.push({ _id: 'active', parentId: null, resolved: false });
    assert.strictEqual(h.tree.buildNodeMeta([h.node]).component.hasComments, true);
    h.tree.enableComments = false;
    assert.strictEqual(h.tree.buildNodeMeta([h.node]).component.hasComments, false);
  });
  it('tracks root thread status rather than counting unresolved reply flags', function() {
    var h = treeHarness();
    h.tree.enableComments = true;
    h.node._comments = [
      { _id: 'root', parentId: null, resolved: true },
      { _id: 'reply', parentId: 'root', resolved: false }
    ];
    assert.strictEqual(h.tree.buildNodeMeta([h.node]).component.allCommentsResolved, true);
    h.node._comments.push({ _id: 'open-root', parentId: null, resolved: false });
    assert.strictEqual(h.tree.buildNodeMeta([h.node]).component.allCommentsResolved, false);
    h.node._comments[2].deleted = true;
    assert.strictEqual(h.tree.buildNodeMeta([h.node]).component.allCommentsResolved, true);
    h.node._comments[0].resolved = false;
    assert.strictEqual(h.tree.buildNodeMeta([h.node]).component.allCommentsResolved, false);
  });
});

describe('Light Course tree expand/collapse', function() {
  function setup() {
    var h = treeHarness();
    h.tree.tree = { children: [
      { _id: 'page', type: 'page', children: [
        { _id: 'article', type: 'article', children: [
          { _id: 'block', type: 'block', children: [
            { _id: 'component', type: 'component', _component: 'text' }
          ] }
        ] }
      ] },
      { _id: 'submenu', type: 'submenu', children: [] }
    ] };
    h.tree.renderTree = Object.getPrototypeOf(h.tree).renderTree;
    return h;
  }

  it('marks only affected components, without aggregating findings to ancestors', function() {
    var h = setup();
    h.tree.setCheckFindings([
      { nodeId: 'component', componentId: 'component', field: 'body' },
      { nodeId: 'component', componentId: 'component', field: 'title' },
      { nodeId: 'article', field: 'body' }
    ]);
    var meta = h.tree.buildNodeMeta(h.tree.tree.children);
    assert.strictEqual(meta.component.hasCheckFindings, true);
    ['block', 'article', 'page', 'submenu'].forEach(function(id) {
      assert.strictEqual(meta[id].hasCheckFindings, false);
    });
    assert.deepStrictEqual(copy(h.tree.checkFields.component), ['body', 'title']);
  });

  it('toggles only the selected row without rerendering, saving content or losing nested state', function() {
    var h = setup();
    var original = JSON.stringify(h.tree.getContentTree());
    function toggle(id) {
      var $node = new Element();
      var $icon = new Element();
      var $button = new Element();
      $button.closest = function() { return $node; };
      $button.find = function() { return $icon; };
      h.tree.getNodeIdFromEvent = function() { return id; };
      h.tree.onToggleNodeClicked({ currentTarget: $button, preventDefault: function() {} });
      assert.strictEqual($button.attr('aria-expanded'), String(!h.tree.collapsedNodes[id]));
      assert.strictEqual($node.hidden, !!h.tree.collapsedNodes[id]);
    }
    toggle('block');
    toggle('page');
    toggle('page');
    h.tree.renderTree();
    var meta = h.renderedContexts[0].nodeMeta;
    assert.strictEqual(meta.page.collapsed, false);
    assert.strictEqual(meta.block.collapsed, true);
    assert.strictEqual(meta.block.toggleLabel, 'app.lightcourseexpand app.lightcourseblock');
    assert.strictEqual(JSON.stringify(h.tree.getContentTree()), original);
    assert.deepStrictEqual(h.events, []);
  });

  it('reveals new descendants while preserving unrelated collapsed branches', function() {
    var h = setup();
    h.tree.collapsedNodes = { page: true, article: true, block: true, submenu: true };
    h.tree.scrollToNode = function(id) {
      var meta = h.renderedContexts[h.renderedContexts.length - 1].nodeMeta;
      assert.strictEqual(meta.page.collapsed, false);
      assert.strictEqual(meta.article.collapsed, false);
      assert.strictEqual(meta[id].collapsed, false);
      assert.strictEqual(meta.submenu.collapsed, true);
    };
    h.tree.getNodeIdFromEvent = function() { return 'article'; };
    h.tree.onAddChildClicked();
    assert.strictEqual(h.tree.buildNodeMeta(h.tree.tree.children).block.collapsed, true);
    h.tree.getNodeIdFromEvent = function() { return 'block'; };
    h.tree.onAddChildClicked();
    h.confirmations[0].callback(true);
    assert.strictEqual(h.tree.buildNodeMeta(h.tree.tree.children).block.collapsed, false);
  });

  it('renders accessible disclosure buttons only for pages, articles and blocks', function() {
    var h = setup();
    h.tree.collapsedNodes = { article: true };
    var handlebars = require('handlebars').create();
    handlebars.registerHelper('ifValueEquals', function(value, expected, options) {
      return value === expected ? options.fn(this) : options.inverse(this);
    });
    handlebars.registerHelper('t', function(key) { return key; });
    var templatePath = path.join(ROOT, 'frontend/src/modules/lightCourseEditor/templates');
    handlebars.registerPartial('part_lightCourseTreeNode',
      fs.readFileSync(path.join(templatePath, 'partials/part_lightCourseTreeNode.hbs'), 'utf8'));
    var render = handlebars.compile(fs.readFileSync(path.join(templatePath, 'lightCourseTreeRootNodes.hbs'), 'utf8'));
    var html = render({ children: h.tree.tree.children, nodeMeta: h.tree.buildNodeMeta(h.tree.tree.children) });
    var dom = require('htmlparser2').parseDOM(html);
    var rows = {};
    function visit(nodes) {
      nodes.forEach(function(node) {
        if (node.attribs && node.attribs['data-node-id']) rows[node.attribs['data-node-id']] = node;
        visit(node.children || []);
      });
    }
    visit(dom);
    ['page', 'article', 'block', 'component', 'submenu'].forEach(function(id) {
      var row = rows[id].children.find(function(node) { return node.name === 'div'; });
      var toggle = row.children.find(function(node) {
        return node.attribs && (node.attribs.class || '').includes('light-course-tree-toggle');
      });
      if (id === 'component' || id === 'submenu') return assert.strictEqual(toggle, undefined);
      assert.strictEqual(toggle.attribs.type, 'button');
      assert.strictEqual(toggle.attribs['aria-expanded'], id === 'article' ? 'false' : 'true');
      assert(toggle.attribs['aria-label'].includes('app.lightcourse' + id));
      assert.strictEqual(rows[id].attribs.class.includes('is-collapsed'), id === 'article');
    });
  });
});

describe('Light Course block component labels', function() {
  it('renders component names in child order on collapsed blocks, without empty parentheses', function() {
    var h = treeHarness();
    h.tree.componentTypes = [
      { component: 'text', displayName: 'Text' }, { component: 'graphic', displayName: 'Graphic' }
    ];
    var block = { _id: 'block', type: 'block', children: [
      { _id: 'text', type: 'component', _component: 'text' },
      { _id: 'graphic', type: 'component', _component: 'graphic' }
    ] };
    h.tree.tree = { children: [block] };
    h.tree.collapsedNodes = { block: true };
    var handlebars = require('handlebars').create();
    handlebars.registerHelper('ifValueEquals', function(value, expected, options) {
      return value === expected ? options.fn(this) : options.inverse(this);
    });
    handlebars.registerHelper('t', function(key) { return key; });
    var templatePath = path.join(ROOT, 'frontend/src/modules/lightCourseEditor/templates');
    handlebars.registerPartial('part_lightCourseTreeNode',
      fs.readFileSync(path.join(templatePath, 'partials/part_lightCourseTreeNode.hbs'), 'utf8'));
    var render = handlebars.compile(fs.readFileSync(path.join(templatePath, 'lightCourseTreeRootNodes.hbs'), 'utf8'));
    function html() {
      return render({ children: [block], nodeMeta: h.tree.buildNodeMeta([block]) });
    }
    assert(html().includes('app.lightcourseblock (Text, Graphic)</span>'));
    block.children.reverse();
    assert(html().includes('app.lightcourseblock (Graphic, Text)</span>'));
    block.children = [{ _id: 'missing', type: 'component', _component: 'uninstalled' },
      { _id: 'blank', type: 'component', _component: '' }];
    assert(html().includes('app.lightcourseblock (uninstalled)</span>'));
    block.children = [];
    assert(html().includes('app.lightcourseblock</span>'));
  });

  it('refreshes labels after adding, changing and removing components', function() {
    var h = treeHarness();
    var block = { _id: 'block', type: 'block', children: [] };
    h.tree.tree = { children: [block] };
    h.tree.componentTypes = [
      { component: 'text', displayName: 'Text' }, { component: 'graphic', displayName: 'Graphic' },
      { component: 'tabs', displayName: 'Tabs' }
    ];
    h.tree.renderTree = Object.getPrototypeOf(h.tree).renderTree;
    h.tree.scrollToNode = function() {};
    function summary() {
      return h.renderedContexts[h.renderedContexts.length - 1].nodeMeta.block.componentTypeSummary;
    }
    h.tree.getNodeIdFromEvent = function() { return 'block'; };
    h.tree.onAddChildClicked();
    assert.strictEqual(summary(), '');
    var text = block.children[0];
    h.tree.openComponentNodeId = text._id;
    h.tree.openComponentDraft = Object.assign({}, text, { _component: 'text' });
    h.tree.flushOpenComponentForm = function() {};
    h.tree.closeComponentEditor();
    assert.strictEqual(summary(), 'Text');

    h.tree.insertComponent(block.children, { _id: 'graphic', type: 'component', _component: 'graphic' });
    h.confirmations.pop().callback(true);
    assert.strictEqual(summary(), 'Text, Graphic');
    h.tree.openComponentNodeId = 'graphic';
    h.tree.openComponentDraft = Object.assign({}, block.children[1], { _component: 'tabs' });
    h.tree.closeComponentEditor();
    assert.strictEqual(summary(), 'Text, Tabs');

    h.tree.collapsedNodes = { block: true };
    h.tree.getNodeIdFromEvent = function() { return text._id; };
    h.tree.onRemoveClicked();
    h.confirmations.pop().callback(true);
    assert.strictEqual(summary(), 'Tabs');
    assert.strictEqual(h.renderedContexts[h.renderedContexts.length - 1].nodeMeta.block.collapsed, true);
    h.tree.getNodeIdFromEvent = function() { return 'graphic'; };
    h.tree.onRemoveClicked();
    h.confirmations.pop().callback(true);
    assert.strictEqual(summary(), '');
  });
});

describe('new light course pages (isolated)', function() {
  it('scrolls to newly rendered pages, submenus, articles and blocks without scrolling ordinary rerenders', function() {
    var h = treeHarness();
    h.tree.tree = { children: [] };
    h.tree.renderTree = Object.getPrototypeOf(h.tree).renderTree;
    var scrolled = [];
    h.tree.scrollToNode = function(id) {
      assert.strictEqual(h.containers['.light-course-tree-root'].content, '<tree>');
      assert.strictEqual(h.tree.findNode(id).node._id, id);
      scrolled.push(id);
    };
    h.tree.onAddPageClicked();
    var page = h.tree.tree.children[0];
    h.tree.onAddSubmenuClicked();
    var submenu = h.tree.tree.children[1];
    h.tree.getNodeIdFromEvent = function() { return submenu._id; };
    h.tree.onAddSubmenuPageClicked({ preventDefault: function() {} });
    var submenuPage = submenu.children[0];
    h.tree.getNodeIdFromEvent = function() { return page._id; };
    h.tree.onAddChildClicked();
    var article = page.children[1];
    h.tree.getNodeIdFromEvent = function() { return article._id; };
    h.tree.onAddChildClicked();
    var block = article.children[0];
    h.tree.renderTree();
    assert.deepStrictEqual(scrolled, [page._id, submenu._id, submenuPage._id, article._id, block._id]);
    assert.strictEqual(h.events.filter(function(name) { return name === 'lightCourseEditor:autosave'; }).length, 5);
  });

  it('keeps the new node below the sticky toolbar when scrolling', function() {
    var h = treeHarness();
    var options;
    var margin;
    var target = {
      0: { scrollIntoView: function(value) { options = copy(value); } },
      css: function(name, value) { assert.strictEqual(name, 'scroll-margin-top'); margin = value; }
    };
    h.tree.$ = function(selector) {
      assert.strictEqual(selector, '.light-course-tree-node[data-node-id="new-block"]');
      return target;
    };
    h.tree.$el = { closest: function(selector) {
      assert.strictEqual(selector, '.light-course-editor');
      return { find: function(selector) {
        assert.strictEqual(selector, '.light-course-editor-toolbar');
        return { outerHeight: function() { return 80; } };
      } };
    } };
    h.tree.scrollToNode('new-block');
    assert.strictEqual(margin, '92px');
    assert.deepStrictEqual(options, { behavior: 'smooth', block: 'start', inline: 'nearest' });
  });

  it('duplicates only Add Block below the last block and keeps both buttons on their article', function() {
    var handlebars = require('handlebars').create();
    handlebars.registerHelper('ifValueEquals', function(value, expected, options) {
      return value === expected ? options.fn(this) : options.inverse(this);
    });
    handlebars.registerHelper('t', function(key) { return key; });
    var templatePath = path.join(ROOT, 'frontend/src/modules/lightCourseEditor/templates');
    handlebars.registerPartial('part_lightCourseTreeNode',
      fs.readFileSync(path.join(templatePath, 'partials/part_lightCourseTreeNode.hbs'), 'utf8'));
    var render = handlebars.compile(fs.readFileSync(path.join(templatePath, 'lightCourseTreeRootNodes.hbs'), 'utf8'));
    var h = treeHarness();
    h.tree.tree = { children: [] };
    h.tree.onAddPageClicked();
    var page = h.tree.tree.children[0];
    var article = page.children[0];
    var block = article.children[0];
    var html = render({ children: [page], nodeMeta: h.tree.buildNodeMeta([page]) });
    assert.strictEqual((html.match(/app.lightcourseaddblock<\/button>/g) || []).length, 2);
    assert.strictEqual((html.match(/app.lightcourseaddarticle<\/button>/g) || []).length, 1);
    assert.strictEqual((html.match(/app.lightcourseaddcomponent<\/button>/g) || []).length, 1);
    var dom = require('htmlparser2').parseDOM(html);
    function find(nodes, className) {
      for (var i = 0; i < nodes.length; i++) {
        if (nodes[i].attribs && (nodes[i].attribs.class || '').split(' ').includes(className)) return nodes[i];
        var found = find(nodes[i].children || [], className);
        if (found) return found;
      }
    }
    var bottom = find(dom, 'light-course-tree-add-block-bottom');
    assert.strictEqual(bottom.parent.attribs['data-node-id'], article._id);
    var previous = bottom.prev;
    while (previous && previous.type === 'text') previous = previous.prev;
    assert.strictEqual(previous.name, 'ul');
    assert(previous.children.some(function(node) { return node.attribs && node.attribs['data-node-id'] === block._id; }));
    article.children = [];
    html = render({ children: [page], nodeMeta: h.tree.buildNodeMeta([page]) });
    assert.strictEqual((html.match(/app.lightcourseaddblock<\/button>/g) || []).length, 1);
    assert(!html.includes('light-course-tree-add-block-bottom'));
  });

  it('creates exactly one article containing one empty block and saves the full structure once', function() {
    var h = treeHarness();
    h.tree.tree = { children: [] };
    var renders = 0;
    h.tree.renderTree = function() { renders++; };
    h.tree.onAddPageClicked();
    var pages = h.tree.getContentTree().children;
    assert.strictEqual(pages.length, 1);
    assert.strictEqual(pages[0].type, 'page');
    assert.strictEqual(pages[0].children.length, 1);
    var article = pages[0].children[0];
    assert.strictEqual(article.type, 'article');
    assert.strictEqual(article.children.length, 1);
    var block = article.children[0];
    assert.strictEqual(block.type, 'block');
    assert.strictEqual(block.children.length, 0);
    var ids = [pages[0]._id, article._id, block._id];
    assert(ids.every(function(id) { return typeof id === 'string' && id.length > 0; }));
    assert.strictEqual(new Set(ids).size, 3);
    assert.strictEqual(renders, 1);
    assert.deepStrictEqual(h.events, ['lightCourseEditor:autosave']);
  });

  describe('light course submenus', function() {
    it('creates a submenu, moves pages without changing their content, and prevents deleting a populated submenu', function() {
      var h = treeHarness();
      var page = { _id: 'page', type: 'page', title: 'Page', children: [{ _id: 'article', type: 'article', children: [] }] };
      h.tree.tree = { children: [page] };
      h.tree.onAddSubmenuClicked();
      var submenu = h.tree.tree.children[1];
      assert.strictEqual(submenu.type, 'submenu');
      var input = new Element();
      h.tree.getNodeIdFromEvent = function() { return page._id; };
      input.val(submenu._id);
      h.tree.onPageParentChanged({ currentTarget: input });
      assert.strictEqual(submenu.children[0], page);
      assert.strictEqual(page.children[0]._id, 'article');
      var meta = h.tree.buildNodeMeta(h.tree.tree.children);
      assert.strictEqual(meta.page.submenus[0].selected, true);
      h.tree.getNodeIdFromEvent = function() { return submenu._id; };
      h.tree.onRemoveClicked({ preventDefault: function() {} });
      assert.strictEqual(h.alerts[0].text, 'app.lightcoursesubmenunotempty');
      assert.strictEqual(h.confirmations.length, 0);
      h.tree.getNodeIdFromEvent = function() { return page._id; };
      input.val('');
      h.tree.onPageParentChanged({ currentTarget: input });
      assert.strictEqual(submenu.children.length, 0);
      assert(h.tree.tree.children.includes(page));
      h.tree.getNodeIdFromEvent = function() { return submenu._id; };
      h.tree.onRemoveClicked({ preventDefault: function() {} });
      h.confirmations[0].callback(true);
      assert(!h.tree.tree.children.includes(submenu));
    });

    it('adds a normal editable page inside a submenu', function() {
      var h = treeHarness();
      var submenu = { _id: 'menu', type: 'submenu', children: [] };
      h.tree.tree = { children: [submenu] };
      h.tree.getNodeIdFromEvent = function() { return 'menu'; };
      h.tree.onAddSubmenuPageClicked({ preventDefault: function() {} });
      assert.strictEqual(submenu.children[0].type, 'page');
      assert.strictEqual(submenu.children[0].children[0].children[0].type, 'block');
    });

    it('renders the current submenu selection and submenu controls in the tree', function() {
      var h = treeHarness();
      h.tree.tree = { children: [
        { _id: 'menu', type: 'submenu', title: 'Module A', children: [
          { _id: 'page', type: 'page', title: 'Child', children: [] }
        ] }
      ] };
      var handlebars = require('handlebars').create();
      handlebars.registerHelper('ifValueEquals', function(value, expected, options) {
        return value === expected ? options.fn(this) : options.inverse(this);
      });
      handlebars.registerHelper('t', function(key) { return key; });
      var templatePath = path.join(ROOT, 'frontend/src/modules/lightCourseEditor/templates');
      handlebars.registerPartial('part_lightCourseTreeNode',
        fs.readFileSync(path.join(templatePath, 'partials/part_lightCourseTreeNode.hbs'), 'utf8'));
      var render = handlebars.compile(fs.readFileSync(path.join(templatePath, 'lightCourseTreeRootNodes.hbs'), 'utf8'));
      var html = render({ children: h.tree.tree.children, nodeMeta: h.tree.buildNodeMeta(h.tree.tree.children) });
      assert(html.includes('light-course-tree-add-submenu-page'));
      assert(html.includes('light-course-tree-page-parent'));
      assert(html.includes('light-course-tree-move-up'));
      assert(html.includes('light-course-tree-move-down'));
      assert(/<option value="menu" selected>Module A<\/option>/.test(html));
      assert(html.indexOf('data-node-id="page"') > html.indexOf('data-node-id="menu"'));
    });
  });

  it('appends independent page structures without changing existing pages', function() {
    var h = treeHarness();
    var existing = { _id: 'existing-page', type: 'page', children: [] };
    h.tree.tree = { children: [existing] };
    h.tree.onAddPageClicked();
    h.tree.onAddPageClicked();
    var pages = h.tree.getContentTree().children;
    assert.strictEqual(pages.length, 3);
    assert.strictEqual(pages[0], existing);
    assert.strictEqual(existing.children.length, 0);
    var ids = pages.slice(1).reduce(function(out, page) {
      return out.concat(page._id, page.children[0]._id, page.children[0].children[0]._id);
    }, []);
    assert.strictEqual(new Set(ids).size, 6);
    pages[1].children[0].children[0].title = 'Changed';
    assert.strictEqual(pages[2].children[0].children[0].title, undefined);
    var Model = load('frontend/src/modules/lightCourseAdmin/models/lightCourseTemplateModel.js', { backbone: Backbone });
    var serialized = new Model({ contentTree: h.tree.getContentTree() }).toJSON();
    var restored = new Model(serialized, { parse: true });
    assert.deepStrictEqual(copy(restored.get('contentTree')), copy(h.tree.getContentTree()));
  });
});

describe('editing light course page titles (isolated)', function() {
  function setup(title) {
    var h = treeHarness();
    h.page = { _id: 'page', type: 'page', title: title, children: [] };
    h.tree.tree = { children: [h.page] };
    h.tree.getNodeIdFromEvent = function() { return h.page._id; };
    h.input = new Element();
    h.input.closest = function() { assert.fail('Do not replace the heading containing the title input'); };
    return h;
  }

  it('saves page titles and refreshes the tree without changing sibling order', function() {
    var h = setup();
    var renders = 0;
    h.tree.renderTree = function() { renders++; };
    h.tree.clipboardNode = { type: 'page' };
    h.input.val('  My page <title>  ');
    h.tree.onPageTitleChanged({ currentTarget: h.input });
    assert.strictEqual(h.page.title, 'My page <title>');
    assert.strictEqual(h.input.val(), 'My page <title>');
    assert.strictEqual(h.tree.clipboardNode, null);
    assert.strictEqual(renders, 1);
    assert.deepStrictEqual(h.events, ['lightCourseEditor:autosave']);
    var Model = load('frontend/src/modules/lightCourseAdmin/models/lightCourseTemplateModel.js', { backbone: Backbone });
    var serialized = new Model({ contentTree: h.tree.getContentTree() }).toJSON();
    assert.strictEqual(new Model(serialized, { parse: true }).get('contentTree').children[0].title, h.page.title);
  });

  it('clears a title, allowing its default placeholder to show', function() {
    var h = setup('Old title');
    h.input.val(' ');
    h.tree.onPageTitleChanged({ currentTarget: h.input });
    assert.strictEqual(h.page.title, '');
    assert.strictEqual(h.input.val(), '');
    assert.strictEqual(h.events.length, 1);
  });

  it('does not autosave an unchanged title', function() {
    var h = setup('My page');
    h.input.val('My page');
    h.tree.onPageTitleChanged({ currentTarget: h.input });
    assert.strictEqual(h.events.length, 0);
  });
});

describe('copying and pasting light course pages, blocks and components (isolated)', function() {
  function setup() {
    var h = treeHarness();
    h.node._componentPresetId = PRESET._id;
    h.node.uniqueId = 'c-01';
    h.node.instruction = '<p>Instructions</p>';
    h.node.items = [{ title: 'Item', graphic: { src: 'asset.png' } }];
    h.node._componentSchemaSnapshot = { title: { type: 'string' } };
    h.block = { _id: 'block', type: 'block', title: 'Block', children: [h.node] };
    h.article = { _id: 'article', type: 'article', children: [h.block,
      { _id: 'next-block', type: 'block', children: [] }] };
    h.destination = { _id: 'destination-article', type: 'article', children: [
      { _id: 'destination-block', type: 'block', children: [] }
    ] };
    h.tree.tree = { children: [{ _id: 'page', type: 'page', children: [h.article, h.destination] }] };
    h.tree.getNodeIdFromEvent = function(event) { return event.nodeId; };
    return h;
  }

  function copyNode(h, id) {
    h.tree.onCopyClicked({ nodeId: id, preventDefault: function() {} });
  }

  function pasteNode(h, id) {
    h.tree.onPasteClicked({ nodeId: id, preventDefault: function() {} });
  }

  it('copies without saving, then pastes a block into another article with all values and fresh descendant IDs', function() {
    var h = setup();
    h.block.children.push({ _id: 'second-component', type: 'component', _component: 'graphic', body: 'Second' });
    var original = copy(h.block);
    copyNode(h, h.block._id);
    assert.strictEqual(h.events.length, 0);
    assert.strictEqual(h.article.children.length, 2);
    pasteNode(h, h.destination._id);
    var cloned = h.destination.children[1];
    assert.strictEqual(h.article.children[0], h.block);
    assert.strictEqual(h.article.children[1]._id, 'next-block');
    assert.strictEqual(h.destination.children[0]._id, 'destination-block');
    assert.notStrictEqual(cloned._id, h.block._id);
    cloned.children.forEach(function(node, index) {
      assert.notStrictEqual(node._id, h.block.children[index]._id);
    });
    var values = copy(cloned);
    values._id = original._id;
    values.children.forEach(function(node, index) { node._id = original.children[index]._id; });
    original.children[0]._layout = 'left';
    original.children[1]._layout = 'right';
    assert.deepStrictEqual(values, original);
    cloned.children[0].items[0].graphic.src = 'changed.png';
    cloned.children[0]._componentSchemaSnapshot.title.type = 'number';
    assert.strictEqual(h.node.items[0].graphic.src, 'asset.png');
    assert.strictEqual(h.node._componentSchemaSnapshot.title.type, 'string');
    assert.deepStrictEqual(h.events, ['lightCourseEditor:autosave']);
    assert.strictEqual(h.tree.clipboardNode, null);
  });

  it('pastes a component into another block without sharing nested values', function() {
    var h = setup();
    copyNode(h, h.node._id);
    pasteNode(h, 'destination-block');
    var target = h.destination.children[0];
    var cloned = target.children[0];
    assert.strictEqual(h.block.children[0], h.node);
    assert.strictEqual(h.block.children.length, 1);
    assert.notStrictEqual(cloned._id, h.node._id);
    assert.strictEqual(cloned._componentPresetId, PRESET._id);
    assert.strictEqual(cloned.uniqueId, 'c-01');
    cloned.items[0].title = 'Changed';
    assert.strictEqual(h.node.items[0].title, 'Item');
    assert.strictEqual(h.tree.getContentTree().children[0].children[1].children[0].children.length, 1);
    assert.strictEqual(h.events.length, 1);
    assert.strictEqual(h.tree.clipboardNode, null);
  });

  it('does not duplicate component discussions on copy and paste', function() {
    var h = setup();
    h.node._comments = [{ _id: 'discussion', text: 'Keep only on source' }];
    copyNode(h, h.node._id);
    pasteNode(h, 'destination-block');
    assert.strictEqual(h.destination.children[0].children[0]._comments, undefined);
    assert.strictEqual(h.node._comments[0].text, 'Keep only on source');
  });

  it('warns and makes no change when pasting into a full block', function() {
    var h = setup();
    h.block.children.push(Object.assign({}, copy(h.node), { _id: 'second-component' }));
    copyNode(h, h.node._id);
    var treeBefore = copy(h.tree.getContentTree());
    pasteNode(h, h.block._id);
    assert.deepStrictEqual(copy(h.tree.getContentTree()), treeBefore);
    assert.strictEqual(h.alerts.length, 1);
    assert.strictEqual(h.alerts[0].type, 'warning');
    assert.strictEqual(h.alerts[0].text, 'app.lightcoursemaxcomponents');
    assert.strictEqual(h.events.length, 0);
    assert.strictEqual(h.tree.clipboardNode._id, h.node._id);
  });

  it('consumes the copy after a paste and generates fresh IDs when copied again', function() {
    var h = setup();
    copyNode(h, h.block._id);
    pasteNode(h, h.destination._id);
    pasteNode(h, h.destination._id);
    assert.strictEqual(h.destination.children.length, 2);
    copyNode(h, h.block._id);
    pasteNode(h, h.destination._id);
    var nodes = [h.block].concat(h.destination.children.slice(1));
    assert.strictEqual(new Set(nodes.map(function(node) { return node._id; })).size, 3);
    assert.strictEqual(new Set(nodes.map(function(node) { return node.children[0]._id; })).size, 3);
    var Model = load('frontend/src/modules/lightCourseAdmin/models/lightCourseTemplateModel.js', { backbone: Backbone });
    var saved = new Model({ contentTree: h.tree.getContentTree() }).toJSON();
    var restored = new Model(saved, { parse: true });
    assert.deepStrictEqual(copy(restored.get('contentTree')), copy(h.tree.getContentTree()));
  });

  it('does not copy articles or paste into the wrong node type', function() {
    var h = setup();
    pasteNode(h, h.destination._id);
    copyNode(h, 'article');
    assert.strictEqual(h.tree.clipboardNode, undefined);
    copyNode(h, 'page');
    pasteNode(h, 'destination-block');
    copyNode(h, h.node._id);
    pasteNode(h, h.destination._id);
    pasteNode(h, 'page');
    copyNode(h, h.block._id);
    pasteNode(h, 'destination-block');
    assert.strictEqual(h.tree.tree.children.length, 1);
    assert.strictEqual(h.article.children.length, 2);
    assert.strictEqual(h.destination.children.length, 1);
    assert.strictEqual(h.destination.children[0].children.length, 0);
    assert.strictEqual(h.events.length, 0);
  });

  it('uses the snapshot from Copy even after the original changes or is removed', function() {
    var h = setup();
    copyNode(h, h.node._id);
    h.node.body = 'Later edits';
    h.node.items[0].title = 'Later item';
    h.block.children = [];
    pasteNode(h, 'destination-block');
    var pasted = h.destination.children[0].children[0];
    assert.strictEqual(pasted.body, 'Original');
    assert.strictEqual(pasted.items[0].title, 'Item');
    assert.strictEqual(h.tree.clipboardNode, null);
  });

  ['', 'page', 'second-page'].forEach(function(afterNodeId, insertionIndex) {
    it('pastes a complete page into gap ' + insertionIndex + ' with fresh IDs and consumes the copy', function() {
      var h = setup();
      h.tree.tree.children.push({ _id: 'second-page', type: 'page', children: [] });
      h.tree.tree.children[0].title = 'Original page title';
      var original = copy(h.tree.tree.children[0]);
      copyNode(h, 'page');
      var target = new Element().attr('data-after-node-id', afterNodeId);
      h.tree.onPastePageClicked({ currentTarget: target, preventDefault: function() {} });
      assert.strictEqual(h.tree.tree.children.length, 3);
      var pasted = h.tree.tree.children[insertionIndex];
      assert.strictEqual(pasted.title, 'Original page title');
      function collectIds(node) {
        return [node._id].concat((node.children || []).reduce(function(ids, child) {
          return ids.concat(collectIds(child));
        }, []));
      }
      var originalIds = collectIds(original);
      var pastedIds = collectIds(pasted);
      assert.strictEqual(pastedIds.length, originalIds.length);
      assert.strictEqual(new Set(pastedIds).size, pastedIds.length);
      assert(pastedIds.every(function(id) { return originalIds.indexOf(id) === -1; }));
      assert.deepStrictEqual(h.tree.tree.children.filter(function(node) { return node !== pasted; })
        .map(function(node) { return node._id; }), ['page', 'second-page']);
      pasted.children[0].children[0].children[0].items[0].title = 'Edited copy';
      assert.strictEqual(h.node.items[0].title, 'Item');
      assert.strictEqual(h.tree.clipboardNode, null);
      assert.deepStrictEqual(h.events, ['lightCourseEditor:autosave']);
    });
  });

  it('does not insert a page after an invalid or nested page anchor', function() {
    var h = setup();
    copyNode(h, 'page');
    ['missing', 'block'].forEach(function(id) {
      h.tree.onPastePageClicked({
        currentTarget: new Element().attr('data-after-node-id', id), preventDefault: function() {}
      });
    });
    assert.strictEqual(h.tree.tree.children.length, 1);
    assert.strictEqual(h.events.length, 0);
    assert.strictEqual(h.tree.clipboardNode.type, 'page');
  });

  it('clears copying when adding, moving, or opening a component editor', function() {
    var h = setup();
    copyNode(h, h.node._id);
    h.tree.onAddPageClicked();
    assert.strictEqual(h.tree.clipboardNode, null);
    copyNode(h, h.node._id);
    h.tree.onAddChildClicked({ nodeId: 'article', preventDefault: function() {} });
    assert.strictEqual(h.tree.clipboardNode, null);
    copyNode(h, h.node._id);
    h.tree.moveNode('next-block', -1);
    assert.strictEqual(h.tree.clipboardNode, null);
    copyNode(h, h.node._id);
    h.tree.openComponentEditor(h.node._id);
    assert.strictEqual(h.tree.clipboardNode, null);
  });

  it('clears copying for other UI actions but not Copy, Paste, or plain content clicks', function() {
    var h = setup();
    copyNode(h, 'page');
    function action(isControl, isCopyAction) {
      var target = new Element();
      target.closest = function(selector) {
        return { length: selector.indexOf('button, a') === 0 ? Number(isControl) : Number(isCopyAction) };
      };
      h.tree.onOtherActionSelected({ target: target });
    }
    action(false, false);
    assert.strictEqual(h.tree.clipboardNode.type, 'page');
    action(true, true);
    assert.strictEqual(h.tree.clipboardNode.type, 'page');
    action(true, false);
    assert.strictEqual(h.tree.clipboardNode, null);
    assert.strictEqual(h.events.length, 0);
  });

  it('cancels copying without saving or allowing another paste', function() {
    var h = setup();
    copyNode(h, h.node._id);
    h.tree.onCancelCopyClicked();
    assert.strictEqual(h.tree.clipboardNode, null);
    pasteNode(h, 'destination-block');
    assert.strictEqual(h.destination.children[0].children.length, 0);
    assert.strictEqual(h.events.length, 0);
  });

  it('shows the copied type and cancel control, then hides them when copying is cancelled', function() {
    var h = setup();
    delete h.tree.renderTree;
    copyNode(h, h.node._id);
    assert.strictEqual(h.renderedContexts[0].clipboardType, 'component');
    assert.strictEqual(h.containers['.light-course-tree-copy-status'].hidden, false);
    assert.strictEqual(h.containers['.light-course-tree-copy-status-label'].label, 'app.lightcoursecomponentcopied');
    copyNode(h, h.block._id);
    assert.strictEqual(h.renderedContexts[1].clipboardType, 'block');
    assert.strictEqual(h.containers['.light-course-tree-copy-status-label'].label, 'app.lightcourseblockcopied');
    h.tree.onCancelCopyClicked();
    assert.strictEqual(h.tree.clipboardNode, null);
    assert.strictEqual(h.renderedContexts.length, 2);
    assert.strictEqual(h.containers['.light-course-tree-paste'].removed, true);
    assert.strictEqual(h.containers['.light-course-tree-page-paste-zone'].removed, true);
    assert.strictEqual(h.containers['.light-course-tree-copy-status'].hidden, true);
    assert.strictEqual(h.containers['.light-course-tree-copy-status-label'].label, '');
  });
});

describe('component editor overlay drafts (isolated)', function() {
  function open(h) {
    h.tree.openComponentNodeId = null;
    h.tree.openComponentEditor(h.node._id);
    return h.tree.openComponentDraft;
  }

  it('saves discussions with the component and discards them on Cancel', function() {
    var h = treeHarness(), draft = open(h);
    h.tree.checkFields = { component: ['body'], other: ['title'] };
    draft._comments = [{ _id: 'comment', text: 'New discussion' }];
    assert.strictEqual(h.tree.getContentTree().children[0]._comments, undefined);
    h.tree.closeComponentEditor();
    assert.strictEqual(h.tree.getContentTree().children[0]._comments[0].text, 'New discussion');
    assert.deepStrictEqual(h.tree.checkFields, { other: ['title'] });
    h.tree.checkFields.component = ['body'];
    draft = open(h);
    draft._comments[0].text = 'Discarded edit';
    h.tree.closeComponentEditor(false);
    assert.strictEqual(h.tree.getContentTree().children[0]._comments[0].text, 'New discussion');
    assert.deepStrictEqual(h.tree.checkFields.component, ['body']);
  });

  it('keeps an unfinished discussion composer open instead of discarding it on Save', function() {
    var h = treeHarness(), draft = open(h);
    h.tree.commentsView = { composerText: 'Not added yet', remove: function() { assert.fail('Composer should remain open'); } };
    assert.strictEqual(h.tree.closeComponentEditor(), false);
    assert.strictEqual(h.tree.openComponentDraft, draft);
    assert.strictEqual(h.alerts[0].text, 'app.lightcoursecommentunfinished');
    assert.strictEqual(h.events.length, 0);
  });

  it('keeps the component discussion when applying preset values', function() {
    var h = treeHarness(), draft = open(h);
    draft._comments = [{ _id: 'source', text: 'Original discussion' }];
    h.tree.applyPresetValues(draft, { _id: 'preset', values: {
      body: 'Preset body', _comments: [{ _id: 'copied', text: 'Not part of preset values' }]
    } });
    assert.strictEqual(draft._comments[0]._id, 'source');
    assert.strictEqual(draft.body, 'Preset body');
  });

  it('does not include open field or preset edits in background saves', function() {
    var h = treeHarness();
    var draft = open(h);
    h.tree.applyPresetValues(draft, PRESET);
    h.tree.componentFormView = { getFormData: function() { return { body: 'Edited field' }; } };
    h.tree.flushOpenComponentForm();
    assert.strictEqual(draft.body, 'Edited field');
    assert.strictEqual(h.tree.getContentTree().children[0].body, 'Original');
    assert.strictEqual(h.node._componentPresetId, undefined);
    assert.strictEqual(h.events.length, 0);
  });

  it('saves field values and preset selection together and autosaves once', function() {
    var h = treeHarness();
    var draft = open(h);
    h.tree.applyPresetValues(draft, PRESET);
    var removed = false;
    h.tree.componentFormView = {
      getFormData: function() { return { body: 'Author edits' }; },
      remove: function() { removed = true; }
    };
    h.tree.onCloseEditorClicked();
    var saved = h.tree.getContentTree().children[0];
    assert.strictEqual(saved.body, 'Author edits');
    assert.strictEqual(saved._componentPresetId, PRESET._id);
    assert.strictEqual(saved._id, h.node._id);
    assert.strictEqual(h.tree.openComponentDraft, null);
    assert.strictEqual(h.tree.openComponentNodeId, null);
    assert(removed);
    assert.deepStrictEqual(h.events, ['lightCourseEditor:autosave']);
  });

  it('cancels type, preset and nested edits without reading or saving the form', function() {
    var h = treeHarness();
    h.node.items = [{ title: 'Original item' }];
    h.node._componentPresetId = 'original-preset';
    var original = copy(h.node);
    var draft = open(h);
    draft._component = 'graphic';
    delete draft._componentPresetId;
    draft.items[0].title = 'Changed';
    var removed = false;
    h.tree.componentFormView = {
      getFormData: function() { throw new Error('Cancelled fields should not be read'); },
      remove: function() { removed = true; }
    };
    h.tree.onCancelEditorClicked();
    assert.deepStrictEqual(h.tree.getContentTree().children[0], original);
    assert.strictEqual(h.tree.openComponentDraft, null);
    assert(removed);
    assert.strictEqual(h.events.length, 0);
    h.requests[0].done([PRESET]);
    assert.strictEqual(h.containers[PRESET_PICKER].children.length, 0);
  });

  it('commits clearing a component type and preset even without a field form', function() {
    var h = treeHarness();
    h.node._componentPresetId = PRESET._id;
    var draft = open(h);
    draft._component = '';
    delete draft._componentPresetId;
    h.tree.closeComponentEditor();
    assert.strictEqual(h.tree.getContentTree().children[0]._component, '');
    assert.strictEqual(h.tree.getContentTree().children[0]._componentPresetId, undefined);
    assert.strictEqual(h.events.length, 1);
  });

  it('renders an accessible overlay with adjacent Cancel and Save and no visible component heading', function() {
    var Handlebars = require('handlebars').create();
    Handlebars.registerHelper('t', function(key) { return key; });
    var html = Handlebars.compile(fs.readFileSync(path.join(ROOT,
      'frontend/src/modules/lightCourseEditor/templates/lightCourseTree.hbs'), 'utf8'))({});
    assert(html.includes('role="dialog" aria-modal="true"'));
    assert(html.includes('aria-label="app.lightcoursecomponenteditor"'));
    assert(html.includes('light-course-tree-component-editor-cancel'));
    assert(html.includes('light-course-tree-component-editor-close'));
    assert(!html.includes('<h3>'));
  });
});

describe('light-course full and paired layouts (isolated)', function() {
  function setup(layouts) {
    var h = treeHarness();
    h.block = { _id: 'layout-block', type: 'block', children: layouts.map(function(layout, index) {
      return { _id: 'layout-' + index, type: 'component', _component: 'text', _layout: layout, body: 'Body ' + index };
    }) };
    h.tree.tree = { children: [h.block] };
    h.tree.getNodeIdFromEvent = function() { return h.block._id; };
    return h;
  }
  it('adds a full component to an empty block and confirms before splitting it into left and right', function() {
    var h = setup([]);
    h.tree.onAddChildClicked();
    assert.strictEqual(h.block.children[0]._layout, 'full');
    assert.strictEqual(h.events.length, 1);
    h.tree.onAddChildClicked();
    assert.strictEqual(h.block.children.length, 1);
    assert.strictEqual(h.confirmations.length, 1);
    h.confirmations[0].callback(false);
    assert.strictEqual(h.block.children[0]._layout, 'full');
    h.tree.onAddChildClicked();
    h.confirmations[1].callback(true);
    assert.deepStrictEqual(Array.from(h.block.children, function(node) { return node._layout; }), ['left', 'right']);
    assert.strictEqual(h.events.length, 2);
    h.tree.onAddChildClicked();
    assert.strictEqual(h.block.children.length, 2);
    assert.strictEqual(h.alerts[0].text, 'app.lightcoursemaxcomponents');
  });
  it('adds or pastes into the vacant half without changing the existing slot or sharing values', function() {
    var h = setup(['right']);
    h.tree.clipboardNode = { _id: 'source', type: 'component', _component: 'text', _layout: 'full', items: [{ body: 'Copied' }] };
    h.tree.onPasteClicked();
    assert.deepStrictEqual(Array.from(h.block.children, function(node) { return node._layout; }), ['left', 'right']);
    assert.notStrictEqual(h.block.children[0]._id, 'source');
    assert.strictEqual(h.tree.clipboardNode, null);
    assert.strictEqual(h.confirmations.length, 0);
    assert.strictEqual(h.events.length, 1);
  });
  it('rejects pairing full-width-only component types without altering the block', function() {
    var h = setup(['full']);
    h.origin.schemas = { get: function() { return { _supportedLayout: { enum: ['full-width'] } }; } };
    h.tree.onAddChildClicked();
    assert.strictEqual(h.block.children.length, 1);
    assert.strictEqual(h.block.children[0]._layout, 'full');
    assert.strictEqual(h.confirmations.length, 0);
    assert.strictEqual(h.events.length, 0);
    assert.strictEqual(h.alerts[0].text, 'app.lightcourselayoutunsupported');
  });
  it('saves side changes atomically by swapping the other half and ordering left before right', function() {
    var h = setup(['left', 'right']);
    h.tree.openComponentNodeId = h.block.children[0]._id;
    h.tree.openComponentDraft = copy(h.block.children[0]);
    h.tree.componentFormView = { getFormData: function() { return { _layout: 'right', body: 'Reviewed' }; }, remove: function() {} };
    h.tree.closeComponentEditor();
    assert.strictEqual(h.block.children[0]._id, 'layout-1');
    assert.strictEqual(h.block.children[0]._layout, 'left');
    assert.strictEqual(h.block.children[0].body, 'Body 1');
    assert.strictEqual(h.block.children[1]._id, 'layout-0');
    assert.strictEqual(h.block.children[1]._layout, 'right');
    assert.strictEqual(h.block.children[1].body, 'Reviewed');
    assert.strictEqual(h.events.length, 1);
  });
  it('rejects a full-width edit in a pair without closing the editor or partially saving', function() {
    var h = setup(['left', 'right']), before = copy(h.block);
    h.tree.openComponentNodeId = h.block.children[0]._id;
    h.tree.openComponentDraft = copy(h.block.children[0]);
    h.tree.componentFormView = { getFormData: function() { return { _layout: 'full', body: 'Do not save' }; } };
    assert.strictEqual(h.tree.closeComponentEditor(), false);
    assert.deepStrictEqual(h.block, before);
    assert.strictEqual(h.tree.openComponentNodeId, 'layout-0');
    assert.strictEqual(h.events.length, 0);
  });
  it('moves a pair between left and right slots without changing the component content', function() {
    var h = setup(['left', 'right']);
    h.tree.moveNode('layout-1', -1);
    assert.strictEqual(h.block.children[0]._id, 'layout-1');
    assert.strictEqual(h.block.children[0]._layout, 'left');
    assert.strictEqual(h.block.children[0].body, 'Body 1');
    assert.strictEqual(h.block.children[1]._layout, 'right');
  });
  it('applies preset content but explicitly warns when its full layout cannot replace a paired slot', function() {
    var h = setup(['left', 'right']);
    var draft = copy(h.block.children[0]);
    h.tree.applyPresetValues(draft, { _id: 'preset', values: { body: 'Preset body', _layout: 'full' } });
    assert.strictEqual(draft._layout, 'left');
    assert.strictEqual(draft.body, 'Preset body');
    assert.strictEqual(h.block.children[0].body, 'Body 0');
    assert.strictEqual(h.alerts[0].text, 'app.lightcoursepresetlayoutkept');
  });
});

describe('component default layout validation (isolated)', function() {
  function harness() {
    var writes = [];
    function ContentPlugin() {}
    ContentPlugin.prototype.create = function(data, next) { writes.push(data); next(null, data); };
    ContentPlugin.prototype.update = function(search, data, next) { writes.push(data); next(null, data); };
    var Plugin = load('plugins/content/lightcomponentdefault/index.js', {
      '../../../lib/contentmanager': { ContentPlugin: ContentPlugin },
      '../../../': {},
      '../../../lib/permissions': {},
      '../../../lib/lightcourse/permissionAction': {},
      '../../../lib/usermanager': {}
    });
    return { plugin: new Plugin(), writes: writes };
  }
  it('rejects invalid layout values on create/update before writing a preset', function() {
    var h = harness();
    ['wide', '', null].forEach(function(layout) {
      var callbacks = 0;
      function rejected(error) { assert(error); assert.match(error.message, /layout must be/); callbacks++; }
      h.plugin.create({ values: { _layout: layout } }, rejected);
      h.plugin.update({ _id: 'preset' }, { values: { _layout: layout } }, rejected);
      assert.strictEqual(callbacks, 2);
    });
    assert.strictEqual(h.writes.length, 0);
  });
  it('allows full, left, right and legacy presets without a stored layout', function() {
    var h = harness();
    ['full', 'left', 'right', undefined].forEach(function(layout) {
      var callbacks = 0;
      function saved(error) { assert.ifError(error); callbacks++; }
      h.plugin.create({ values: { _layout: layout } }, saved);
      h.plugin.update({ _id: 'preset' }, { values: { _layout: layout } }, saved);
      assert.strictEqual(callbacks, 2);
    });
    assert.strictEqual(h.writes.length, 8);
  });
});

describe('component popup field order (isolated)', function() {
  var rawSchema = {
    title: { type: 'string', title: 'Title', translatable: true },
    body: { type: 'string', title: 'Body', translatable: true },
    _extensions: { properties: { _uniqueId: { properties: {
      _id: { type: 'string', title: 'Unique ID' }
    } } } }
  };

  function render(schema, useSnapshot, allowedLayouts) {
    var options;
    function Form(formOptions) { options = formOptions; }
    Form.prototype.render = function() { return this; };
    Form.prototype.$ = function() { return new Element(); };
    Form.prototype.getValue = function() { return options.model.pick(options.fields); };
    var filter = load('frontend/src/modules/lightCourseEditor/schemaFilter.js', {});
    var ideaLinks = load('frontend/src/modules/lightCourseEditor/ideaLinks.js', {},
      { crypto: require('crypto').webcrypto, Uint8Array: Uint8Array });
    var proto = load('frontend/src/modules/lightCourseEditor/views/lightCourseComponentFormView.js', {
      'core/origin': {
        schemas: { get: function() { return useSnapshot ? undefined : schema; } },
        scaffold: { buildSchema: function(fields) { return fields; } },
        l10n: { t: function(key) { return key; } }
      },
      'core/views/originView': { extend: function(proto) { return proto; } },
      '../schemaFilter': filter,
      '../ideaLinks': ideaLinks,
      '../courseCheckHighlights': courseCheckHighlights,
      '../inlineListSchema': function(schema) { return schema; },
      '../lightCourseAssetContext': {}
    }, { Backbone: Object.assign({}, Backbone, { Form: Form }) });
    var model = new Backbone.Model({
      _component: 'text', title: 'Original title', uniqueId: 'c-01', screenshotAssetId: '1234567890abcdef12345678',
      _componentSchemaSnapshot: useSnapshot ? schema : undefined
    });
    var view = Object.assign(Object.create(proto), {
      model: model, allowedLayouts: allowedLayouts, $el: { prepend: function() {} },
      listenTo: function() {},
      $: function() { return new Element(); },
      setViewToReady: function() {}
    });
    view.postRender();
    options.getFormData = function() { return view.getFormData(); };
    options.view = view;
    options.ideaLinks = ideaLinks;
    return options;
  }

  [false, true].forEach(function(useSnapshot) {
    it('places unique ID before title and preserves other fields for ' +
      (useSnapshot ? 'a missing plugin snapshot' : 'an installed component'), function() {
      var options = render(rawSchema, useSnapshot);
      assert.deepStrictEqual(copy(options.fields), ['uniqueId', '_layout', 'title', 'screenshotAssetId',
        '_lightCourseIdeaAssets', 'body', 'graphicsNotes', 'developerNotes']);
      assert.strictEqual(options.schema.uniqueId.title, 'Unique ID');
      assert.strictEqual(options.model.get('uniqueId'), 'c-01');
      assert.strictEqual(options.model.get('title'), 'Original title');
      assert.strictEqual(options.model.get('_layout'), 'full');
      assert.deepStrictEqual(copy(options.schema._layout.inputType.options), ['full', 'left', 'right']);
      options.model.set('_layout', 'right');
      assert.strictEqual(options.getFormData()._layout, 'right');
      assert.strictEqual(options.schema.screenshotAssetId.inputType, 'LightCourseAsset:image');
      assert.strictEqual(options.schema.screenshotAssetId.translatable, undefined);
      assert.strictEqual(options.getFormData().screenshotAssetId, '1234567890abcdef12345678');
      options.model.set('screenshotAssetId', '');
      assert.strictEqual(options.getFormData().screenshotAssetId, '');
    });
  });

  it('preserves field order without adding an unavailable unique ID field', function() {
    var options = render(_.omit(rawSchema, '_extensions'), false);
    assert.deepStrictEqual(copy(options.fields), ['_layout', 'title', 'screenshotAssetId',
      '_lightCourseIdeaAssets', 'body', 'graphicsNotes', 'developerNotes']);
    assert.strictEqual(options.schema.uniqueId, undefined);
  });
  it('adds a single ideas list and stable item IDs without changing the plugin schema', function() {
    var schema = copy(rawSchema);
    schema.properties = { type: 'object', properties: {
      _items: { type: 'array', items: { type: 'object', properties: {
        title: { type: 'string', translatable: true },
        _subitems: { type: 'array', items: { type: 'object', properties: {
          body: { type: 'string', translatable: true }
        } } }
      } } }
    } };
    var before = JSON.stringify(schema), options = render(schema, false);
    var root = options.schema._lightCourseIdeaAssets;
    var item = options.schema._items.items.properties;
    var subitem = item._subitems.items.properties;
    assert.strictEqual(root.type, 'array');
    assert.strictEqual(root.items.properties.src.inputType, 'LightCourseAsset:image');
    assert.strictEqual(root.items.properties.notes.inputType, 'TextArea');
    assert.strictEqual(root.items.properties.targetId.inputType.type, 'Select');
    assert.strictEqual(item._lightCourseIdeaItemId.inputType, 'Hidden');
    assert.strictEqual(subitem._lightCourseIdeaItemId.inputType, 'Hidden');
    assert.strictEqual(item._lightCourseIdeaAssets, undefined);
    assert.strictEqual(JSON.stringify(schema), before);
  });
  it('migrates existing item ideas without mutating the source and keeps their links on reorder and clone', function() {
    var links = render(rawSchema, false).ideaLinks;
    var source = { _items: [{ title: 'First', _lightCourseIdeaAssets: [{ src: 'first', notes: 'Note' }] },
      { title: 'Second', _lightCourseIdeaAssets: [{ src: 'second' }] }],
      _lightCourseIdeaAssets: [{ src: 'component' }] };
    var before = JSON.stringify(source), model = new Backbone.Model(source);
    var schema = { _items: { type: 'array', items: { properties: { title: { type: 'string' } } } } };
    var data = links.prepare(model, schema), first = data._items[0]._lightCourseIdeaItemId;
    assert.strictEqual(JSON.stringify(source), before);
    assert(first);
    assert.notStrictEqual(first, data._items[1]._lightCourseIdeaItemId);
    assert.strictEqual(data._lightCourseIdeaAssets[1].targetId, first);
    assert.strictEqual(data._lightCourseIdeaAssets[1].notes, 'Note');
    assert.strictEqual(data._items[0]._lightCourseIdeaAssets, undefined);
    data._items.reverse();
    var targets = copy(links.targets(data, 'Component', 'Item'));
    assert.strictEqual(targets.find(function(option) { return option.val === first; }).label, 'Item 2: First');
    var cloned = copy(data._items[1]);
    links.clearItemIds(cloned);
    assert.strictEqual(cloned._lightCourseIdeaItemId, undefined);
    assert.strictEqual(data._items[1]._lightCourseIdeaItemId, first);
  });
  it('removes ideas when their linked item is deleted and keeps other links', function() {
    var options = render(rawSchema, false), view = options.view;
    var data = { _items: [{ _lightCourseIdeaItemId: 'kept', title: 'Item' }] };
    var removed = [], selects = [];
    function idea(id) {
      var select = { value: id, getValue: function() { return this.value; },
        setOptions: function(choices) { this.choices = choices; } };
      selects.push(select);
      return { editor: { nestedForm: { fields: { targetId: { editor: select } } } } };
    }
    var list = { items: [idea(''), idea('kept'), idea('deleted')], removeItem: function(item) { removed.push(item); } };
    view.form = { getValue: function() { return data; }, fields: { _lightCourseIdeaAssets: { editor: list } } };
    view.updateIdeaTargets();
    assert.strictEqual(removed.length, 1);
    assert.strictEqual(removed[0], list.items[2]);
    assert.strictEqual(selects[1].value, 'kept');
    assert(selects[1].choices.some(function(choice) { return choice.val === 'kept'; }));
    data._items.push({ _lightCourseIdeaItemId: 'new', title: 'New' });
    view.updateIdeaTargets();
    assert(selects[0].choices.some(function(choice) { return choice.val === 'new'; }));
    assert.strictEqual(selects[1].value, 'kept');
  });
  it('offers only half-width positions for a paired slot and persists the selected side', function() {
    var options = render(rawSchema, false, ['left', 'right']);
    assert.deepStrictEqual(copy(options.schema._layout.inputType.options), ['left', 'right']);
    assert.strictEqual(options.model.get('_layout'), 'left');
    options.model.set('_layout', 'right');
    assert.strictEqual(options.getFormData()._layout, 'right');
  });
  it('restricts component-default forms to their installed component type layout support', function() {
    var options = render(Object.assign({}, rawSchema, { _supportedLayout: { enum: ['full-width'] } }), false);
    assert.deepStrictEqual(copy(options.schema._layout.inputType.options), ['full']);
    assert.strictEqual(options.getFormData()._layout, 'full');
  });
});

describe('component preset selection and template copying (isolated)', function() {
  it('applies and stores the automatic default on first component-type choice', function() {
    var h = treeHarness();
    h.node._component = '';
    h.tree.renderComponentPicker(h.node);
    var select = h.containers['.light-course-tree-component-editor-component-picker'].children[1];
    select.val('text');
    select.handlers.change();
    h.requests[0].done([PRESET]);
    assert.strictEqual(h.node._componentPresetId, PRESET._id);
    assert.strictEqual(h.tree.rendered.body, PRESET.values.body);
    assert.strictEqual(h.containers[PRESET_PICKER].children[1].val(), PRESET._id);
  });

  it('restores the saved selection without overwriting manual field edits', function() {
    var h = treeHarness();
    h.node._componentPresetId = PRESET._id;
    h.node.body = 'Author edits';
    h.tree.renderPresetSelect(h.node, [PRESET], false);
    assert.strictEqual(h.containers[PRESET_PICKER].children[1].val(), PRESET._id);
    assert.strictEqual(h.node.body, 'Author edits');
    assert.strictEqual(h.tree.rendered, undefined);
  });

  it('clears a selection on none without deleting current field values', function() {
    var h = treeHarness();
    h.tree.applyPresetValues(h.node, PRESET);
    h.tree.renderPresetSelect(h.node, [PRESET], false);
    var select = h.containers[PRESET_PICKER].children[1];
    select.val('');
    select.handlers.change();
    assert.strictEqual(h.node._componentPresetId, undefined);
    assert.strictEqual(h.node.body, PRESET.values.body);
  });

  it('clears the preset when changing an existing component type without autoapplying', function() {
    var h = treeHarness();
    h.node._componentPresetId = PRESET._id;
    h.tree.renderComponentPicker(h.node);
    var select = h.containers['.light-course-tree-component-editor-component-picker'].children[1];
    select.val('graphic');
    select.handlers.change();
    h.requests[0].done([{ _id: 'graphic-default', name: 'Graphic', isDefault: true, values: { body: 'Graphic body' } }]);
    assert.strictEqual(h.node._componentPresetId, undefined);
    assert.strictEqual(h.node.body, 'Original');
  });

  it('copies preset values independently and preserves component identity', function() {
    var h = treeHarness();
    h.tree.applyPresetValues(h.node, Object.assign({}, PRESET, {
      values: Object.assign({}, PRESET.values, { _id: 'bad-id', type: 'page', _component: 'graphic' })
    }));
    h.node.items[0].title = 'Edited';
    assert.strictEqual(PRESET.values.items[0].title, 'Item');
    assert.strictEqual(h.node._id, 'component');
    assert.strictEqual(h.node.type, 'component');
    assert.strictEqual(h.node._component, 'text');
  });

  it('ignores stale responses after switching nodes, changing types twice, or closing', function() {
    var h = treeHarness();
    h.tree.renderPresetPicker(h.node, true);
    h.tree.openComponentNodeId = 'other-node';
    h.requests[0].done([PRESET]);
    assert.strictEqual(h.node._componentPresetId, undefined);
    h.tree.openComponentNodeId = h.node._id;
    h.tree.renderPresetPicker(h.node, true);
    h.tree.renderPresetPicker(h.node, false);
    h.requests[1].done([PRESET]);
    assert.strictEqual(h.node._componentPresetId, undefined);
    h.tree.openComponentNodeId = null;
    h.requests[2].done([PRESET]);
    assert.strictEqual(h.containers[PRESET_PICKER].children.length, 0);
  });

  it('shows an unavailable saved preset rather than pretending none was selected', function() {
    var h = treeHarness();
    h.node._componentPresetId = 'removed-preset';
    h.tree.renderPresetSelect(h.node, [], false);
    var select = h.containers[PRESET_PICKER].children[1];
    assert.strictEqual(select.val(), 'removed-preset');
    assert(select.children.some(function(option) { return option.label === 'app.lightcoursecomponentpresetunavailable'; }));
    assert.strictEqual(h.node.body, 'Original');
  });

  it('notifies the author when presets cannot be loaded', function() {
    var h = treeHarness();
    h.tree.renderPresetPicker(h.node, true);
    h.requests[0].fail();
    assert.strictEqual(h.alerts.length, 1);
  });

  it('retains the saved preset and values through template serialization and real course creation', function(done) {
    var h = treeHarness();
    h.node.screenshotAssetId = '1234567890abcdef12345678';
    h.tree.applyPresetValues(h.node, PRESET);
    var Model = load('frontend/src/modules/lightCourseAdmin/models/lightCourseTemplateModel.js', { backbone: Backbone });
    var model = new Model({ name: 'Template', contentTree: { children: [
      { _id: 'page', type: 'page', children: [
        { _id: 'article', type: 'article', children: [
          { _id: 'block', type: 'block', children: [h.node] }
        ] }
      ] }
    ] } });
    var template = copy(model.toJSON());
    template._tenantId = 'tenant';
    function ContentPlugin() {}
    ContentPlugin.prototype.create = function(data, next) { next(null, copy(data)); };
    var Plugin = load('plugins/content/lightcourse/index.js', {
      '../../../lib/contentmanager': { ContentPlugin: ContentPlugin, errors: { ContentPermissionError: Error, ContentConflictError: Error } },
      '../../../lib/database': { getDatabase: function(next) {
        next(null, { retrieve: function(type, search, options, callback) { callback(null, [template]); } });
      } },
      '../../../lib/usermanager': { getCurrentUser: function() { return { tenant: { _id: 'tenant' } }; } },
      '../../../lib/permissions': {},
      '../../../lib/logger': {},
      '../../../lib/rest': {},
      '../../../lib/lightcoursewordcount': {},
      '../../../lib/lightcourse/versionDiff': {},
      '../../../lib/lightcourse/iconClasses': {},
      '../../../': function() { return { once: function() {} }; }
    });
    new Plugin().create({ _templateId: 'template' }, function(error, course) {
      if (error) return done(error);
      var component = course.contentTree.children[0].children[0].children[0].children[0];
      assert.notStrictEqual(component._id, h.node._id);
      assert.strictEqual(component._componentPresetId, PRESET._id);
      assert.strictEqual(component._component, 'text');
      assert.strictEqual(component.body, PRESET.values.body);
      assert.strictEqual(component.screenshotAssetId, h.node.screenshotAssetId);
      h.tree.renderPresetSelect(component, [PRESET], false);
      assert.strictEqual(h.containers[PRESET_PICKER].children[1].val(), PRESET._id);
      done();
    });
  });
});

function editorHarness(attached) {
  function Stub() {}
  function TextArea() { this.value = 'Initial'; this.$el = { 0: {}, parents: function() { return { length: attached ? 1 : 0 }; } }; }
  TextArea.prototype.render = function() { this.setValue(this.value); return this; };
  TextArea.prototype.getValue = function() { return this.value; };
  TextArea.prototype.setValue = function(value) { this.value = value; };
  TextArea.prototype.remove = function() { this.baseRemoved = true; return this; };
  function Form() {}
  Form.Field = Stub; Form.Fieldset = Stub; Form.NestedField = Stub;
  Form.editors = { Base: Stub, Text: Stub, Number: Stub, TextArea: TextArea };
  var created = [];
  var errors = [];
  var CKEDITOR = {
    pluginsConfig: [], instances: {},
    create: function() { return new Promise(function(resolve) { created.push(resolve); }); }
  };
  load('frontend/src/modules/scaffold/backboneFormsOverrides.js', {
    'core/origin': {
      constants: {}, Notify: { alert: function() { errors.push('alert'); } },
      l10n: { t: function(key) { return key; } }
    },
    'backbone-forms': {}, '../lightCourseEditor/lightCourseRefPlugin': {}
  }, { Backbone: { Form: Form }, Handlebars: { templates: {} }, CKEDITOR: CKEDITOR, window: { CKEDITOR: CKEDITOR } });
  return { field: new TextArea(), created: created, errors: errors, CKEDITOR: CKEDITOR };
}

function tick() { return new Promise(function(resolve) { setTimeout(resolve, 20); }); }
var nextEditorId = 0;
function fakeEditor() {
  return {
    id: 'editor-' + (++nextEditorId), data: '', destroyed: false, destroyCalls: 0,
    getData: function() { return this.data; }, setData: function(value) { this.data = value; },
    destroy: function() { this.destroyed = true; this.destroyCalls++; return Promise.resolve(); }
  };
}

describe('rich-text fields during preset replacement (isolated)', function() {
  it('preserves the CKEditor context identity when registering and destroying an editor', async function() {
    var h = editorHarness(true), editor = fakeEditor(), originalId = editor.id;
    var contextEditors = new Map([[originalId, editor]]);
    var destroy = editor.destroy;
    editor.destroy = function() {
      assert.strictEqual(contextEditors.get(this.id), this, 'Editor must remain removable by its original context ID');
      contextEditors.delete(this.id);
      return destroy.call(this);
    };
    h.field.render();
    await tick();
    h.created[0](editor);
    await tick();
    assert.strictEqual(editor.id, originalId);
    assert.strictEqual(h.CKEDITOR.instances[originalId], editor);
    h.field.remove();
    h.field.remove();
    await tick();
    assert.strictEqual(editor.destroyCalls, 1);
    assert.strictEqual(contextEditors.size, 0);
    assert.strictEqual(h.CKEDITOR.instances[originalId], undefined);
  });

  it('keeps multiple rich-text fields registered separately and removes only the closed field', async function() {
    var h = editorHarness(true), secondField = new h.field.constructor();
    var firstEditor = fakeEditor(), secondEditor = fakeEditor();
    var firstId = firstEditor.id, secondId = secondEditor.id;
    h.field.render();
    secondField.render();
    await tick();
    h.created[0](firstEditor);
    h.created[1](secondEditor);
    await tick();
    assert.strictEqual(h.CKEDITOR.instances[firstId], firstEditor);
    assert.strictEqual(h.CKEDITOR.instances[secondId], secondEditor);
    h.field.remove();
    assert.strictEqual(h.CKEDITOR.instances[firstId], undefined);
    assert.strictEqual(h.CKEDITOR.instances[secondId], secondEditor);
    assert.strictEqual(secondEditor.destroyCalls, 0);
    secondField.remove();
    assert.strictEqual(secondEditor.destroyCalls, 1);
    assert.strictEqual(h.CKEDITOR.instances[secondId], undefined);
  });

  it('allows an early save and applies pending values when the editor becomes ready', async function() {
    var h = editorHarness(true);
    h.field.render();
    h.field.setValue('Default body');
    assert.strictEqual(h.field.getValue(), 'Default body');
    await tick();
    var editor = fakeEditor();
    h.created[0](editor);
    await tick();
    assert.strictEqual(h.field.getValue(), 'Default body');
    h.field.remove();
    assert(editor.destroyed);
    assert(h.field.baseRemoved);
    assert.strictEqual(h.CKEDITOR.instances[editor.id], undefined);
  });

  it('removes an initializing editor safely and destroys its eventual instance', async function() {
    var h = editorHarness(true);
    h.field.render();
    await tick();
    h.field.remove();
    var editor = fakeEditor();
    h.created[0](editor);
    await tick();
    assert(editor.destroyed);
    assert.strictEqual(h.field.editor, undefined);
    assert.deepStrictEqual(h.errors, []);
    h.field.remove();
  });

  it('does not initialize an editor removed before its textarea is attached', async function() {
    var h = editorHarness(false);
    h.field.render();
    h.field.remove();
    await tick();
    assert.strictEqual(h.created.length, 0);
    assert(h.field.baseRemoved);
  });
});
