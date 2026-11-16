const { getDefaultConfig, mergeConfig } = require('@react-native/metro-config');
const path = require('path');

let exclusionList;
try {
  const raw = require('metro-config/private/defaults/exclusionList');
  exclusionList = raw.default || raw;
} catch {
  exclusionList = (patterns) =>
    new RegExp(
      '(' +
        patterns
          .map((p) => (p instanceof RegExp ? p.source : p))
          .concat(['.*[\\\\/__tests__\\\\/].*'])
          .join('|') +
        ')$'
    );
}

/**
 * Metro configuration
 * https://reactnative.dev/docs/metro
 *
 * @type {import('@react-native/metro-config').MetroConfig}
 */
const config = {
  resolver: {
    useWatchman: false,
    blockList: exclusionList([
      new RegExp('.*[\\x2f\\x5c]android[\\x2f\\x5c].*'),
      new RegExp('^android[\\x2f\\x5c].*'),
      new RegExp('.*[\\x2f\\x5c]ios[\\x2f\\x5c].*'),
      new RegExp('^ios[\\x2f\\x5c].*'),
      new RegExp('.*[\\x2f\\x5c]\\.git[\\x2f\\x5c].*'),
      new RegExp('^\\.git[\\x2f\\x5c].*'),
      new RegExp('.*[\\x2f\\x5c]\\.gradle[\\x2f\\x5c].*'),
      new RegExp('^\\.gradle[\\x2f\\x5c].*'),
      new RegExp('.*[\\x2f\\x5c]scratch[\\x2f\\x5c].*'),
      new RegExp('^scratch[\\x2f\\x5c].*'),
      new RegExp('.*[\\x2f\\x5c]Doc[\\x2f\\x5c].*'),
      new RegExp('^Doc[\\x2f\\x5c].*'),
      new RegExp('.*[\\x2f\\x5c]\\.agents[\\x2f\\x5c].*'),
      new RegExp('^\\.agents[\\x2f\\x5c].*'),
    ]),
    resolveRequest: (context, moduleName, platform) => {
      // Resolve React Native 0.87 internal feature flags export gap from @react-native/virtualized-lists
      if (moduleName === 'react-native/src/private/featureflags/ReactNativeFeatureFlags') {
        return {
          filePath: path.resolve(
            __dirname,
            'node_modules/react-native/src/private/featureflags/ReactNativeFeatureFlags.js'
          ),
          type: 'sourceFile',
        };
      }
      return context.resolveRequest(context, moduleName, platform);
    },
  },
};

module.exports = mergeConfig(getDefaultConfig(__dirname), config);
