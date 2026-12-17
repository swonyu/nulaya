const path = require('path');
const { getDefaultConfig } = require('expo/metro-config');

const config = getDefaultConfig(__dirname);
// The exact same comparison rules are consumed by the native app and service.
config.watchFolders = [path.resolve(__dirname, '../..')];
module.exports = config;
