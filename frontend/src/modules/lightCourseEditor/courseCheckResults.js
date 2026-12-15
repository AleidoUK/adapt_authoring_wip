(function(factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else define(factory);
})(function() {
  function groups(findings) {
    var categories = [];
    findings.forEach(function(finding) {
      var category = categories.find(function(item) { return item.name === finding.category; });
      if (!category) {
        category = { name: finding.category, findings: [] };
        categories.push(category);
      }
      category.findings.push(finding);
    });
    return categories;
  }
  function cell(value) {
    var text = value === undefined || value === null ? '' : String(value);
    if (/^[\t\r\n]/.test(text) || /^[\s\x00-\x1f]*[=+\-@]/.test(text)) text = "'" + text;
    return '"' + text.replace(/"/g, '""') + '"';
  }
  function csv(findings, headers, statusLabels) {
    var rows = [headers].concat(findings.map(function(finding) {
      return [finding.category, finding.location, finding.componentId, finding.uniqueId, finding.title,
        finding.field, finding.message, finding.excerpt, finding.suggestion,
        finding.dismissed ? statusLabels.dismissed : statusLabels.active];
    }));
    return '\ufeff' + rows.map(function(row) { return row.map(cell).join(','); }).join('\r\n') + '\r\n';
  }
  return { groups: groups, csv: csv };
});
