(function(factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else define(factory);
})(function() {
  function withDefaults(settings) {
    return Object.assign({ variant: 'en-GB', acronymFirstUseOnly: true }, settings);
  }

  function parseExceptions(value) {
    return Array.from(new Set(value.split(/[\s,;]+/).map(function(item) {
      return item.trim().toUpperCase();
    }).filter(Boolean)));
  }

  return { withDefaults: withDefaults, parseExceptions: parseExceptions };
});
