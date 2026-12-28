// Android 14+ turns a memory checker (GWP-ASan) on by itself for a small
// random share of app launches. When it is on, FLYP dies about a second after
// opening: the checker walks the call stack of every sampled allocation, and
// Hermes runs JavaScript on its own separate stacks, which that walk runs off
// the end of. Forced on, 12 of 12 starts crashed; off, 0 of 12 (28 Dec 2026).
// "never" keeps it off for FLYP.
const { withAndroidManifest, AndroidConfig } = require('expo/config-plugins');

module.exports = function withoutMemoryCheck(config) {
  return withAndroidManifest(config, (cfg) => {
    AndroidConfig.Manifest.getMainApplicationOrThrow(cfg.modResults).$['android:gwpAsanMode'] = 'never';
    return cfg;
  });
};
