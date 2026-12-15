(function(factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else define(factory);
})(function() {
  function withDefaults(settings) {
    return Object.assign({ variant: 'en-GB', acronymFirstUseOnly: true }, settings);
  }

  return { withDefaults: withDefaults };
});
