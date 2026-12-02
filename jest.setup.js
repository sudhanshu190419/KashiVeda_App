jest.setTimeout(30000);

const { NativeModules } = require('react-native');
NativeModules.VideoThumbnailModule = {
  getThumbnail: jest.fn(async (videoUri, options) => {
    const hash = String(videoUri).split('/').pop()?.replace(/[^a-zA-Z0-9]/g, '_') || 'sample';
    return {
      path: `file:///data/user/0/com.kashiveda/cache/thumbnails/thumb_${hash}.jpg`,
      width: options?.maxWidth || 640,
      height: options?.maxHeight || 360,
      size: 45000,
    };
  }),
};

const mockStorageState = {};

const mockAsyncStorage = {
  getItem: jest.fn((key) => Promise.resolve(mockStorageState[key] ?? null)),
  setItem: jest.fn((key, value) => {
    mockStorageState[key] = String(value);
    return Promise.resolve();
  }),
  removeItem: jest.fn((key) => {
    delete mockStorageState[key];
    return Promise.resolve();
  }),
  clear: jest.fn(() => {
    Object.keys(mockStorageState).forEach((k) => delete mockStorageState[k]);
    return Promise.resolve();
  }),
  getAllKeys: jest.fn(() => Promise.resolve(Object.keys(mockStorageState))),
};

jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  ...mockAsyncStorage,
  default: mockAsyncStorage,
}));

const mockEncryptedStorageState = {};

const mockEncryptedStorage = {
  getItem: jest.fn((key) => Promise.resolve(mockEncryptedStorageState[key] ?? null)),
  setItem: jest.fn((key, value) => {
    mockEncryptedStorageState[key] = String(value);
    return Promise.resolve();
  }),
  removeItem: jest.fn((key) => {
    delete mockEncryptedStorageState[key];
    return Promise.resolve();
  }),
  clear: jest.fn(() => {
    Object.keys(mockEncryptedStorageState).forEach((k) => delete mockEncryptedStorageState[k]);
    return Promise.resolve();
  }),
};

jest.mock('react-native-encrypted-storage', () => ({
  __esModule: true,
  ...mockEncryptedStorage,
  default: mockEncryptedStorage,
}));

const mockGoogleSignin = {
  configure: jest.fn(),
  hasPlayServices: jest.fn(() => Promise.resolve(true)),
  signIn: jest.fn(() =>
    Promise.resolve({
      type: 'success',
      data: {
        idToken: 'mock-google-id-token-xyz',
        user: { id: 'google-1', email: 'devotee@gmail.com', name: 'Devotee' },
      },
    })
  ),
  getTokens: jest.fn(() =>
    Promise.resolve({
      idToken: 'mock-google-id-token-xyz',
      accessToken: 'mock-access-token',
    })
  ),
  signOut: jest.fn(() => Promise.resolve(null)),
};

jest.mock('@react-native-google-signin/google-signin', () => ({
  __esModule: true,
  GoogleSignin: mockGoogleSignin,
  isSuccessResponse: jest.fn((res) => res?.type === 'success'),
  isCancelledResponse: jest.fn((res) => res?.type === 'cancelled'),
  isErrorWithCode: jest.fn((err) => Boolean(err && err.code)),
  statusCodes: {
    SIGN_IN_CANCELLED: 'SIGN_IN_CANCELLED',
    IN_PROGRESS: 'IN_PROGRESS',
    PLAY_SERVICES_NOT_AVAILABLE: 'PLAY_SERVICES_NOT_AVAILABLE',
    SIGN_IN_REQUIRED: 'SIGN_IN_REQUIRED',
  },
  default: mockGoogleSignin,
}));

jest.mock('react-native-razorpay', () => ({
  __esModule: true,
  default: {
    open: jest.fn(() =>
      Promise.resolve({
        razorpay_payment_id: 'pay_test_razorpay_id',
        razorpay_order_id: 'order_test_razorpay_id',
        razorpay_signature: 'sig_test_razorpay_signature',
      })
    ),
  },
}));

jest.mock('@react-native-documents/picker', () => {
  const OPERATION_CANCELED = 'OPERATION_CANCELED';
  return {
    __esModule: true,
    pick: jest.fn(() =>
      Promise.resolve([
        {
          uri: 'file:///path/to/test_kundli.pdf',
          name: 'test_kundli.pdf',
          type: 'application/pdf',
          size: 1024 * 1024,
          hasRequestedType: true,
        },
      ])
    ),
    types: {
      pdf: 'application/pdf',
      allFiles: '*/*',
    },
    errorCodes: {
      OPERATION_CANCELED,
    },
    isErrorWithCode: jest.fn(
      (err) => Boolean(err && typeof err === 'object' && 'code' in err)
    ),
  };
});

jest.mock('react-native-get-random-values', () => ({}));

jest.mock('@livekit/react-native', () => {
  const React = require('react');
  const { View } = require('react-native');
  return {
    __esModule: true,
    registerGlobals: jest.fn(),
    VideoTrack: (props) => React.createElement(View, { testID: 'livekit-video-track', ...props }),
    AudioSession: {
      configureAudio: jest.fn(() => Promise.resolve()),
      startAudioSession: jest.fn(() => Promise.resolve()),
      stopAudioSession: jest.fn(() => Promise.resolve()),
      getAudioOutputs: jest.fn(() => Promise.resolve(['speaker', 'earpiece', 'headset', 'bluetooth'])),
      selectAudioOutput: jest.fn(() => Promise.resolve()),
      showAudioRoutePicker: jest.fn(() => Promise.resolve()),
    },
    AndroidAudioTypePresets: {
      communication: {},
    },
  };
});

jest.mock('react-native-incall-manager', () => ({
  __esModule: true,
  default: {
    start: jest.fn(),
    stop: jest.fn(),
    setForceSpeakerphoneOn: jest.fn(),
    setKeepScreenOn: jest.fn(),
  },
}));



// react-native-linear-gradient
jest.mock('react-native-linear-gradient', () => {
  const React = require('react');
  const { View } = require('react-native');
  return ({ children, ...props }) => React.createElement(View, props, children);
});

// react-native-vector-icons shims
const createMockIcon = (iconSetName) => {
  const React = require('react');
  const { Text } = require('react-native');
  const Component = (props) =>
    React.createElement(
      Text,
      { testID: `icon-${iconSetName}-${props.name || 'unnamed'}`, ...props },
      props.name
    );
  Component.loadFont = jest.fn();
  Component.hasIcon = jest.fn(() => true);
  Component.getImageSource = jest.fn(() => Promise.resolve({}));
  Component.getImageSourceSync = jest.fn(() => ({}));
  return Component;
};

jest.mock('react-native-vector-icons/Ionicons', () => createMockIcon('ionicons'));
jest.mock('react-native-vector-icons/MaterialCommunityIcons', () => createMockIcon('mci'));
jest.mock('react-native-vector-icons/Feather', () => createMockIcon('feather'));
jest.mock('react-native-vector-icons/MaterialIcons', () => createMockIcon('material'));
jest.mock('react-native-vector-icons/FontAwesome', () => createMockIcon('fontawesome'));
jest.mock('react-native-vector-icons/FontAwesome5', () => createMockIcon('fontawesome5'));
jest.mock('react-native-vector-icons/AntDesign', () => createMockIcon('antdesign'));
jest.mock('react-native-vector-icons/Entypo', () => createMockIcon('entypo'));
jest.mock('react-native-vector-icons/Octicons', () => createMockIcon('octicons'));
jest.mock('react-native-vector-icons/SimpleLineIcons', () => createMockIcon('simpleline'));


// react-native-reanimated mock
jest.mock('react-native-reanimated', () => {
  const React = require('react');
  const { View } = require('react-native');
  return {
    __esModule: true,
    default: {
      View: ({ children, ...props }) => React.createElement(View, props, children),
      createAnimatedComponent: (c) => c,
    },
    useSharedValue: (init) => ({ value: init }),
    useAnimatedStyle: (cb) => cb(),
    withRepeat: (anim) => anim,
    withTiming: (toVal) => toVal,
    interpolateColor: (_val, _inRange, outRange) => outRange[0],
    Easing: {
      linear: (t) => t,
      inOut: () => (t) => t,
      ease: (t) => t,
    },
  };
});

// @bam.tech/react-native-image-resizer mock
const mockImageResizer = {
  createResizedImage: jest.fn(
    async (
      uri,
      width,
      height,
      format,
      quality,
      rotation = 0,
      outputPath = null,
      keepMeta = false,
      options = {}
    ) => {
      let finalWidth = 1200;
      let finalHeight = 900;
      if (options.onlyScaleDown) {
        finalWidth = Math.min(width, 1200);
        finalHeight = Math.min(height, 900);
      } else {
        finalWidth = width;
        finalHeight = height;
      }
      return {
        path: `/mock/cache/resized_${Date.now()}.${(format || 'jpeg').toLowerCase()}`,
        uri: `${uri}_resized.${(format || 'jpeg').toLowerCase()}`,
        size: 1024 * 1024 * 2, // 2MB
        name: `resized_${Date.now()}.${(format || 'jpeg').toLowerCase()}`,
        width: finalWidth,
        height: finalHeight,
      };
    }
  ),
};

jest.mock('@bam.tech/react-native-image-resizer', () => ({
  __esModule: true,
  default: mockImageResizer,
  ...mockImageResizer,
}));

// react-native-video mock (v7 API)
jest.mock('react-native-video', () => {
  const React = require('react');
  const { View } = require('react-native');
  return {
    __esModule: true,
    useVideoPlayer: jest.fn((source, setup) => {
      const listeners = {};
      const player = {
        isPlaying: false,
        playing: false,
        currentTime: 0,
        duration: 45,
        loop: false,
        disableAudioSessionManagement: true,
        play: jest.fn(() => {
          player.isPlaying = true;
          player.playing = true;
          listeners['onPlaybackStateChange']?.forEach((cb) => cb({ isPlaying: true }));
          listeners['playingChange']?.forEach((cb) => cb({ isPlaying: true }));
        }),
        pause: jest.fn(() => {
          player.isPlaying = false;
          player.playing = false;
          listeners['onPlaybackStateChange']?.forEach((cb) => cb({ isPlaying: false }));
          listeners['playingChange']?.forEach((cb) => cb({ isPlaying: false }));
        }),
        replaceSourceAsync: jest.fn(async (newSrc) => {
          player.source = newSrc;
          listeners['onLoad']?.forEach((cb) => cb({ duration: 45, width: 1920, height: 1080, orientation: 'landscape' }));
        }),
        replace: jest.fn((newSrc) => {
          player.source = newSrc;
          listeners['sourceChange']?.forEach((cb) => cb({ source: newSrc }));
        }),
        addEventListener: jest.fn((event, cb) => {
          if (!listeners[event]) listeners[event] = [];
          listeners[event].push(cb);
          return {
            remove: () => {
              listeners[event] = listeners[event]?.filter((fn) => fn !== cb);
            },
          };
        }),
        addListener: jest.fn((event, cb) => {
          if (!listeners[event]) listeners[event] = [];
          listeners[event].push(cb);
          return {
            remove: () => {
              listeners[event] = listeners[event]?.filter((fn) => fn !== cb);
            },
          };
        }),
      };
      setup?.(player);
      return player;
    }),
    VideoView: React.forwardRef(({ testID = 'rnc-video-view', style, player }, ref) => {
      return React.createElement(View, { testID, style, ref });
    }),
    setAudioSessionManagementDisabled: jest.fn(),
  };
});

// Mock @react-native-firebase/app & @react-native-firebase/messaging
const mockMessagingInstance = {
  isDeviceRegisteredForRemoteMessages: true,
  registerDeviceForRemoteMessages: jest.fn(() => Promise.resolve()),
  requestPermission: jest.fn(() => Promise.resolve(1)),
  hasPermission: jest.fn(() => Promise.resolve(1)),
  getToken: jest.fn(() => Promise.resolve('mock-fcm-token-12345')),
  deleteToken: jest.fn(() => Promise.resolve()),
  onTokenRefresh: jest.fn((cb) => () => {}),
  onMessage: jest.fn((cb) => () => {}),
  setBackgroundMessageHandler: jest.fn((cb) => {}),
  onNotificationOpenedApp: jest.fn((cb) => () => {}),
  getInitialNotification: jest.fn(() => Promise.resolve(null)),
};

jest.mock('@react-native-firebase/app', () => ({
  __esModule: true,
  default: {
    initializeApp: jest.fn(),
    app: jest.fn(),
  },
}));

jest.mock('@react-native-firebase/messaging', () => {
  const messagingFn = () => mockMessagingInstance;
  messagingFn.AuthorizationStatus = {
    NOT_DETERMINED: -1,
    DENIED: 0,
    AUTHORIZED: 1,
    PROVISIONAL: 2,
  };
  return {
    __esModule: true,
    default: messagingFn,
  };
});
