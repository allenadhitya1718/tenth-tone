// Background walkie-talkie on iPhone (modules/flyp-ptt): Apple's Push to Talk.
//
// Adds, on iOS only:
//   - the entitlement com.apple.developer.push-to-talk = true;
//   - UIBackgroundModes 'push-to-talk';
//   - Info.plist FlypPushToTalk = true, the flag the native module checks
//     before it touches the PushToTalk framework (a build without the
//     entitlement then never tries, and isSupported() is false).
//
// OFF unless FLYP_IOS_PTT=1, like FLYP_IOS_COMM_NOTIFS in app.config.js: the
// iOS build runs with EXPO_NO_CAPABILITY_SYNC=1, so the "Push to Talk"
// capability must first be switched on for the App ID com.flyp.social in the
// Apple developer portal and the provisioning profile made again. Building
// with the entitlement before that fails at signing. Until the switch is on
// the build is exactly as before (the module is there but reports
// unsupported).
const { withEntitlementsPlist, withInfoPlist } = require('expo/config-plugins');

const ENTITLEMENT = 'com.apple.developer.push-to-talk';
const BACKGROUND_MODE = 'push-to-talk';
const FLAG = 'FlypPushToTalk';

module.exports = function withFlypPtt(config, { enabled = process.env.FLYP_IOS_PTT === '1' } = {}) {
  if (!enabled) return config;
  config = withEntitlementsPlist(config, (cfg) => {
    cfg.modResults[ENTITLEMENT] = true;
    return cfg;
  });
  return withInfoPlist(config, (cfg) => {
    const modes = Array.isArray(cfg.modResults.UIBackgroundModes) ? cfg.modResults.UIBackgroundModes : [];
    if (!modes.includes(BACKGROUND_MODE)) modes.push(BACKGROUND_MODE);
    cfg.modResults.UIBackgroundModes = modes;
    cfg.modResults[FLAG] = true;
    return cfg;
  });
};
