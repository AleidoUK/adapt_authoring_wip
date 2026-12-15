// LICENCE https://github.com/adaptlearning/adapt_authoring/blob/master/LICENSE
define(function(require) {
  var Origin = require('core/origin');
  var OriginView = require('core/views/originView');
  var SchemaFilter = require('../schemaFilter');
  var LightCourseAssetContext = require('../lightCourseAssetContext');
  var ComponentLayout = require('../componentLayout');
  var inlineListSchema = require('../inlineListSchema');
  var ideaLinks = require('../ideaLinks');
  var CourseCheckHighlights = require('../courseCheckHighlights');

  /**
   * Renders the generic component field editor described in Phase 3/4's "Generic component-field
   * rendering" sections: reuses Backbone.Form (and every custom editor already registered on
   * Backbone.Form.editors by modules/scaffold/index.js - Asset, List, etc.) directly, rather than
   * going through Scaffold.buildForm()/Schemas(), which assume the full-course editor's
   * Origin.editor.data context exists (see schemaFilter.js's header comment for why). The actual
   * JSON-schema-type -> Backbone.Form-editor-name mapping (e.g. "string" -> "Text", "array" ->
   * "List") is still done via the real `Origin.scaffold.buildSchema()` (exported from
   * modules/scaffold/index.js specifically for this reuse) rather than reimplemented here.
   *
   * this.model is a plain Backbone.Model wrapping one contentTree component node's own data
   * (_component, title, body, uniqueId, items, graphicsNotes, developerNotes, ...) - not the
   * lightcourse model itself. Changes are read back out via getFormData() when the tree view saves.
   *
   * Missing/upgraded plugin handling (Phase 4): if the component type isn't currently installed,
   * fall back to the schema snapshot stored on the node itself at the time it was added
   * (`_componentSchemaSnapshot`, per the main plan's "keep a snapshot of the field descriptors"
   * requirement) and render the form read-only, rather than failing to render at all.
   */
  var LightCourseComponentFormView = OriginView.extend({
    className: 'light-course-component-form',

    preRender: function(options) {
      this.includeAudio = !!options.includeAudio;
      this.checkFields = options.checkFields || [];
      this.lightCourseRefs = options.lightCourseRefs || null;
      this.allowedLayouts = options.allowedLayouts || ComponentLayout.values;
      LightCourseAssetContext.set(options.lightCourseId);
    },

    postRender: function() {
      if (this.isRemoved) {
        return;
      }
      var component = this.model.get('_component');
      var rawSchema = Origin.schemas.get(component);
      var isMissingPlugin = !rawSchema;

      if (isMissingPlugin) {
        rawSchema = this.model.get('_componentSchemaSnapshot');
      } else {
        // keep the snapshot fresh while the plugin is still installed, so it's available the
        // next time this node is opened after the plugin is removed
        this.model.set('_componentSchemaSnapshot', rawSchema, { silent: true });
      }

      if (!rawSchema) {
        this.$('.light-course-component-form-inner').html('<p class="light-course-component-form-missing">' +
          Origin.l10n.t('app.lightcoursecomponentschemamissing') + '</p>');
        return this.setViewToReady();
      }

      if (isMissingPlugin) {
        this.$el.prepend('<p class="light-course-component-form-missing">' +
          Origin.l10n.t('app.lightcoursecomponentschemamissingreadonly') + '</p>');
      }

      var filteredSchema = SchemaFilter.filterComponentSchema(rawSchema, { includeAudio: this.includeAudio, lightCourseRefs: this.lightCourseRefs });
      var layouts = ComponentLayout.choices(rawSchema).filter(function(layout) {
        return (this.allowedLayouts || ComponentLayout.values).indexOf(layout) !== -1;
      }, this);
      if (this.model.get('_layout') === undefined) this.model.set('_layout', layouts[0], { silent: true });
      filteredSchema._layout = { type: 'string', inputType: { type: 'Select', options: layouts },
        title: Origin.l10n.t('app.lightcoursecomponentlayout'), validators: ['required'] };
      filteredSchema.screenshotAssetId = { type: 'string', inputType: 'LightCourseAsset:image',
        title: Origin.l10n.t('app.lightcoursecomponentscreenshot') };
      function ideaField() {
        return { type: 'array', title: Origin.l10n.t('app.lightcourseitemideas'),
          items: { type: 'object', properties: {
            src: { type: 'string', inputType: 'LightCourseAsset:image', title: Origin.l10n.t('app.lightcourseideaimage') },
            notes: { type: 'string', inputType: 'TextArea', title: Origin.l10n.t('app.lightcourseideanotes') },
            targetId: { type: 'string', inputType: { type: 'Select', options: ideaLinks.targets(
              self.model.toJSON(), Origin.l10n.t('app.lightcourseideacomponent'), Origin.l10n.t('app.lightcourseideaitem')) },
              title: Origin.l10n.t('app.lightcourseideatarget'), default: '' }
          } } };
      }
      var self = this;
      ideaLinks.prepare(this.model, filteredSchema);
      function addItemIds(properties) {
        Object.keys(properties).forEach(function(key) {
          var field = properties[key];
          if (field.type === 'array' && field.items && field.items.properties) {
            addItemIds(field.items.properties);
            field.items.properties._lightCourseIdeaItemId = { type: 'string', inputType: 'Hidden', fieldClass: 'display-none' };
          } else if (field.properties) {
            addItemIds(field.properties);
          }
        });
      }
      addItemIds(filteredSchema);
      filteredSchema._lightCourseIdeaAssets = ideaField();

      // Light-editor-only fields, per the main plan - never part of the real component schema,
      // merged in here at the form-building level only (Phase 3's "Generic component-field
      // rendering" deliverable 2). Must declare `inputType: 'TextArea'` (not just `type:
      // 'TextArea'`) - confirmed via live browser testing that modules/scaffold/index.js's
      // generateFieldObject()/getType() only ever resolves a real Backbone.Form editor from
      // `field.inputType` (or a JSON-schema `type` of 'string'/'array'/etc, never a raw
      // Backbone.Form editor name in `field.type` itself) - this was a real, pre-existing bug
      // (present since Phase 3/4, never caught because those phases had no live browser session)
      // that broke every component's form entirely, now fixed alongside this feature since it
      // otherwise made the new reference-link button impossible to test at all.
      filteredSchema.graphicsNotes = { type: 'string', inputType: 'TextArea', title: Origin.l10n.t('app.lightcoursegraphicsnotes'), lightCourseRefs: this.lightCourseRefs };
      filteredSchema.developerNotes = { type: 'string', inputType: 'TextArea', title: Origin.l10n.t('app.lightcoursedevelopernotes'), lightCourseRefs: this.lightCourseRefs };

      var schema = inlineListSchema(Origin.scaffold.buildSchema(filteredSchema));
      var fields = Object.keys(schema);
      fields = ['uniqueId', '_layout', 'title', 'screenshotAssetId', '_lightCourseIdeaAssets'].filter(function(key) { return fields.indexOf(key) !== -1; })
        .concat(_.without(fields, 'uniqueId', '_layout', 'title', 'screenshotAssetId', '_lightCourseIdeaAssets'));

      this.model.schema = schema;
      this.form = new Backbone.Form({ model: this.model, schema: schema, fields: fields }).render();
      this.$('.light-course-component-form-inner').append(this.form.el);
      CourseCheckHighlights.mark(this.form, this.checkFields || [], this);
      this.listenTo(this.form, 'change', this.updateIdeaTargets);

      if (isMissingPlugin) {
        this.form.$('input, textarea, select, button').prop('disabled', true);
      }

      this.setViewToReady();
    },

    updateIdeaTargets: function() {
      if (this.updatingIdeas) return;
      this.updatingIdeas = true;
      try {
        var options = ideaLinks.targets(this.form.getValue(), Origin.l10n.t('app.lightcourseideacomponent'),
          Origin.l10n.t('app.lightcourseideaitem'));
        var list = this.form.fields._lightCourseIdeaAssets.editor;
        list.items.slice().forEach(function(item) {
          var select = item.editor.nestedForm.fields.targetId.editor;
          var selected = select.getValue() || '';
          if (selected && !options.some(function(option) { return option.val === selected; })) {
            list.removeItem(item);
            return;
          }
          select.value = selected;
          select.setOptions(options);
        });
      } finally {
        this.updatingIdeas = false;
      }
    },

    /**
     * @return {object} the current form values, merged back onto the component node's data -
     * includes `_component`/`_componentSchemaSnapshot` explicitly since neither is a rendered
     * form field and so wouldn't otherwise survive the round-trip through this.form.getValue().
     */
    getFormData: function() {
      var bookkeeping = this.model.pick('_component', '_componentSchemaSnapshot');
      var values = Object.assign({}, bookkeeping, this.form ? this.form.getValue() : this.model.toJSON());
      var audioSrc = values.audioSrc;
      var audioTranscript = values.audioTranscript;
      delete values.audioSrc;
      delete values.audioTranscript;
      var extensions = values._extensions = Object.assign({}, values._extensions);
      if (this.includeAudio) {
        var audio = Object.assign({}, extensions._audio);
        if (audioSrc !== undefined) audio._src = audioSrc;
        if (audioTranscript !== undefined) audio.transcript = audioTranscript;
        extensions._audio = audio;
      }
      if (this.includeAudio) {
        var componentItems = Object.assign({}, (extensions._audio || {})._componentItems);
        var itemAudio = (componentItems._items || []).slice();
        function remapItems(value) {
          if (Array.isArray(value)) {
            value.forEach(function(item, index) {
              if (!item || typeof item !== 'object') return;
              var src = item._lightCourseAudioSrc;
              var transcript = item._lightCourseAudioTranscript;
              delete item._lightCourseAudioSrc;
              delete item._lightCourseAudioTranscript;
              if (src !== undefined || transcript !== undefined) {
                itemAudio[index] = Object.assign({}, itemAudio[index], {
                  _src: src === undefined ? itemAudio[index] && itemAudio[index]._src : src,
                  transcript: transcript === undefined ? itemAudio[index] && itemAudio[index].transcript : transcript
                });
              }
              Object.keys(item).forEach(function(key) { remapItems(item[key]); });
            });
          } else if (value && typeof value === 'object') {
            Object.keys(value).forEach(function(key) { remapItems(value[key]); });
          }
        }
        remapItems(values);
        componentItems._items = itemAudio;
        var audioWithItems = Object.assign({}, extensions._audio, { _componentItems: componentItems });
        extensions._audio = audioWithItems;
      }
      return _.omit(values, '_comments');
    },

    remove: function() {
      this.isRemoved = true;
      OriginView.prototype.remove.apply(this, arguments);
    }
  }, {
    template: 'lightCourseComponentForm'
  });

  return LightCourseComponentFormView;
});
