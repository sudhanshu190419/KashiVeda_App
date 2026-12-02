// __tests__/fcm_native_integration.test.ts
import { PermissionsAndroid, Platform } from 'react-native';
import { fcmService } from '../src/features/notifications/services/fcmService';

describe('Phase 7B: FCM Native Integration', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe('Android 13+ Permission Handling', () => {
    it('returns granted immediately on Android versions below 33', async () => {
      Platform.OS = 'android';
      Object.defineProperty(Platform, 'Version', { value: 30, configurable: true, writable: true });

      const status = await fcmService.checkPermission();
      expect(status).toBe('granted');
    });

    it('checks POST_NOTIFICATIONS runtime permission on Android 33 and above', async () => {
      Platform.OS = 'android';
      Object.defineProperty(Platform, 'Version', { value: 34, configurable: true, writable: true });

      const checkSpy = jest.spyOn(PermissionsAndroid, 'check').mockResolvedValue(true);
      const statusGranted = await fcmService.checkPermission();
      expect(statusGranted).toBe('granted');
      expect(checkSpy).toHaveBeenCalledWith(
        PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS
      );

      checkSpy.mockResolvedValueOnce(false);
      const statusDenied = await fcmService.checkPermission();
      expect(statusDenied).toBe('denied');
      checkSpy.mockRestore();
    });

    it('requests runtime permission on Android 33+ and returns granted when user accepts', async () => {
      Platform.OS = 'android';
      Object.defineProperty(Platform, 'Version', { value: 33, configurable: true, writable: true });

      const requestSpy = jest.spyOn(PermissionsAndroid, 'request').mockResolvedValue(
        PermissionsAndroid.RESULTS.GRANTED
      );

      const status = await fcmService.requestPermission();
      expect(status).toBe('granted');
      expect(requestSpy).toHaveBeenCalledWith(
        PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS
      );
      requestSpy.mockRestore();
    });

    it('handles denied permission without throwing', async () => {
      Platform.OS = 'android';
      Object.defineProperty(Platform, 'Version', { value: 33, configurable: true, writable: true });

      const requestSpy = jest.spyOn(PermissionsAndroid, 'request').mockResolvedValue(
        PermissionsAndroid.RESULTS.DENIED
      );

      const status = await fcmService.requestPermission();
      expect(status).toBe('denied');
      requestSpy.mockRestore();
    });

    it('handles permanently denied (never ask again) state', async () => {
      Platform.OS = 'android';
      Object.defineProperty(Platform, 'Version', { value: 33, configurable: true, writable: true });

      const requestSpy = jest.spyOn(PermissionsAndroid, 'request').mockResolvedValue(
        PermissionsAndroid.RESULTS.NEVER_ASK_AGAIN
      );

      const status = await fcmService.requestPermission();
      expect(status).toBe('never_ask_again');
      requestSpy.mockRestore();
    });
  });

  describe('FCM Token Lifecycle', () => {
    it('retrieves and caches the registration token on Android', async () => {
      Platform.OS = 'android';

      const token = await fcmService.getFcmToken();
      expect(token).toBe('mock-fcm-token-12345');
      expect(fcmService.getCachedToken()).toBe('mock-fcm-token-12345');
    });

    it('attaches token refresh listener and returns unsubscribe function', () => {
      const callback = jest.fn();
      const unsubscribe = fcmService.onTokenRefresh(callback);
      expect(typeof unsubscribe).toBe('function');
      unsubscribe();
    });
  });

  describe('Foreground & Background Handlers', () => {
    it('registers background message handler without throwing', () => {
      expect(() => fcmService.registerBackgroundHandler()).not.toThrow();
    });

    it('attaches foreground message listener and returns unsubscribe function', () => {
      const callback = jest.fn();
      const unsubscribe = fcmService.onForegroundMessage(callback);
      expect(typeof unsubscribe).toBe('function');
      unsubscribe();
    });

    it('retrieves initial notification for terminated state launch', async () => {
      const initial = await fcmService.getInitialNotification();
      expect(initial).toBeNull();
    });
  });
});
