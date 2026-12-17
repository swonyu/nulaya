const { resolveAdsConfiguration } = require('./config/ads.cjs');

// iOS-only proposal: disabled builds have no advertising native module. Test
// and reviewed live builds keep normal autolinking; Android is unchanged.
const { mode } = resolveAdsConfiguration();
module.exports = {
  dependencies: mode === 'disabled'
    ? { 'react-native-google-mobile-ads': { platforms: { ios: null } } }
    : {},
};
