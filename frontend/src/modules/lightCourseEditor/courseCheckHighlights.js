(function(factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else define(factory);
})(function() {
  function byComponent(findings) {
    var components = Object.create(null);
    findings.forEach(function(finding) {
      if (!finding.componentId) return;
      var paths = components[finding.componentId] || (components[finding.componentId] = []);
      if (finding.field && paths.indexOf(finding.field) === -1) paths.push(finding.field);
    });
    return components;
  }

  function mark(form, paths, owner) {
    function walk(currentForm, parts) {
      if (!currentForm || !currentForm.fields || !parts.length) return;
      var field = currentForm.fields[parts[0]];
      if (!field && currentForm.fields.properties && currentForm.fields.properties.editor.nestedForm) {
        var found = walk(currentForm.fields.properties.editor.nestedForm, parts);
        if (found) currentForm.fields.properties.$el.addClass('course-check-contains');
        return found;
      }
      if (!field) return;
      if (parts.length === 1) {
        field.$el.addClass('course-check-field');
        return true;
      }
      var editor = field.editor, next = parts[1];
      if (/^\d+$/.test(next) && editor.items) {
        var item = editor.items[Number(next)];
        if (!item) return;
        var marked;
        if (parts.length === 2) {
          item.$el.addClass('course-check-field');
          marked = true;
        } else if (item.editor.nestedForm) {
          marked = walk(item.editor.nestedForm, parts.slice(2));
        } else if (item.editor.modalForm) {
          marked = walk(item.editor.modalForm, parts.slice(2));
        } else if (item.editor.on) {
          owner.listenTo(item.editor, 'open', function() {
            walk(item.editor.modalForm, parts.slice(2));
          });
          marked = true;
        }
        if (marked) {
          field.$el.addClass('course-check-contains');
          item.$el.addClass('course-check-list-item');
        }
        return marked;
      }
      if (editor.nestedForm) {
        var nested = walk(editor.nestedForm, parts.slice(1));
        if (nested) field.$el.addClass('course-check-contains');
        return nested;
      }
    }

    paths.forEach(function(path) {
      if (!/^[^.[\]]+(?:(?:\.[^.[\]]+)|(?:\[\d+\]))*$/.test(path)) return;
      walk(form, path.match(/[^.[\]]+/g));
    });
  }

  return { byComponent: byComponent, mark: mark };
});
