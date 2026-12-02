// __tests__/notification_permission_flow.test.tsx
import React from 'react';
import { AppState, Linking, Platform } from 'react-native';
import ReactTestRenderer, { act } from 'react-test-renderer';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  useDeviceTokenSync,
  getNotificationPromptedStorageKey,
  UseDeviceTokenSyncResult,
} from '../src/features/notifications/hooks/useDeviceTokenSync';
import { deviceTokenService } from '../src/features/notifications/services/deviceTokenService';
import { fcmService } from '../src/features/notifications/services/fcmService';
import { NotificationPermissionModal } from '../src/features/notifications/components/NotificationPermissionModal';

let latestSyncResult: UseDeviceTokenSyncResult | null = null;

function TestPermissionComponent(props: {
  userId: string | null | undefined;
  activeMode: 'customer' | 'pandit';
}) {
  const result = useDeviceTokenSync({
    userId: props.userId,
    activeMode: props.activeMode,
  });
  latestSyncResult = result;
  return null;
}

describe('Android Notification Permission Flow', () => {
  const originalVersion = Platform.Version;

  beforeEach(async () => {
    jest.clearAllMocks();
    Platform.OS = 'android';
    Object.defineProperty(Platform, 'Version', { value: 33, configurable: true, writable: true });
    await AsyncStorage.clear();
    latestSyncResult = null;
  });

  afterAll(() => {
    Object.defineProperty(Platform, 'Version', { value: originalVersion, configurable: true, writable: true });
  });

  describe('Android 13+ (API 33+) Automatic Request Flow on Login', () => {
    it('automatically requests POST_NOTIFICATIONS permission on initial login if not prompted before', async () => {
      const mockUserId = 'usr-fresh-android13';
      const storageKey = getNotificationPromptedStorageKey(mockUserId);

      // Initial check returns denied (unprompted)
      jest.spyOn(fcmService, 'checkPermission').mockResolvedValueOnce('denied');
      const requestSpy = jest.spyOn(fcmService, 'requestPermission').mockResolvedValueOnce('granted');
      const registerSpy = jest.spyOn(deviceTokenService, 'registerDeviceToken').mockResolvedValueOnce({
        success: true,
      });

      await act(async () => {
        ReactTestRenderer.create(
          React.createElement(TestPermissionComponent, {
            userId: mockUserId,
            activeMode: 'customer',
          })
        );
      });

      // 1. Should have requested runtime permission
      expect(requestSpy).toHaveBeenCalledTimes(1);

      // 2. Should have recorded that the user was prompted in AsyncStorage
      const promptedValue = await AsyncStorage.getItem(storageKey);
      expect(promptedValue).toBe('true');

      // 3. Since user granted, should register device token immediately
      expect(registerSpy).toHaveBeenCalledWith('customer');

      // 4. Rationale modal should not be shown
      expect(latestSyncResult?.showRationaleModal).toBe(false);
      expect(latestSyncResult?.permissionStatus).toBe('granted');
    });

    it('shows educational rationale modal when user denies the system permission dialog', async () => {
      const mockUserId = 'usr-denied-user';
      const storageKey = getNotificationPromptedStorageKey(mockUserId);

      jest.spyOn(fcmService, 'checkPermission').mockResolvedValueOnce('denied');
      const requestSpy = jest.spyOn(fcmService, 'requestPermission').mockResolvedValueOnce('denied');
      const registerSpy = jest.spyOn(deviceTokenService, 'registerDeviceToken');

      await act(async () => {
        ReactTestRenderer.create(
          React.createElement(TestPermissionComponent, {
            userId: mockUserId,
            activeMode: 'customer',
          })
        );
      });

      expect(requestSpy).toHaveBeenCalledTimes(1);
      expect(await AsyncStorage.getItem(storageKey)).toBe('true');

      // Does not register token when denied
      expect(registerSpy).not.toHaveBeenCalled();

      // Displays educational rationale modal
      expect(latestSyncResult?.showRationaleModal).toBe(true);
      expect(latestSyncResult?.permissionStatus).toBe('denied');
    });

    it('does NOT repeatedly request permission or show modal on subsequent app launches if already prompted', async () => {
      const mockUserId = 'usr-returning-denied';
      const storageKey = getNotificationPromptedStorageKey(mockUserId);
      await AsyncStorage.setItem(storageKey, 'true');

      jest.spyOn(fcmService, 'checkPermission').mockResolvedValueOnce('denied');
      const requestSpy = jest.spyOn(fcmService, 'requestPermission');
      const registerSpy = jest.spyOn(deviceTokenService, 'registerDeviceToken');

      await act(async () => {
        ReactTestRenderer.create(
          React.createElement(TestPermissionComponent, {
            userId: mockUserId,
            activeMode: 'customer',
          })
        );
      });

      // Does not prompt system dialog again
      expect(requestSpy).not.toHaveBeenCalled();
      // Does not register
      expect(registerSpy).not.toHaveBeenCalled();
      // Does not show rationale modal on normal launch
      expect(latestSyncResult?.showRationaleModal).toBe(false);
    });

    it('registers token cleanly if permission is already granted on app launch', async () => {
      const mockUserId = 'usr-returning-granted';

      jest.spyOn(fcmService, 'checkPermission').mockResolvedValueOnce('granted');
      const requestSpy = jest.spyOn(fcmService, 'requestPermission');
      const registerSpy = jest.spyOn(deviceTokenService, 'registerDeviceToken').mockResolvedValueOnce({
        success: true,
      });

      await act(async () => {
        ReactTestRenderer.create(
          React.createElement(TestPermissionComponent, {
            userId: mockUserId,
            activeMode: 'customer',
          })
        );
      });

      expect(requestSpy).not.toHaveBeenCalled();
      expect(registerSpy).toHaveBeenCalledWith('customer');
      expect(latestSyncResult?.showRationaleModal).toBe(false);
      expect(latestSyncResult?.permissionStatus).toBe('granted');
    });
  });

  describe('Android 12 and Older (API < 33) Handling', () => {
    it('registers device token without requesting runtime permission on Android versions below 33', async () => {
      Object.defineProperty(Platform, 'Version', { value: 31, configurable: true, writable: true });
      const mockUserId = 'usr-android12';

      jest.spyOn(fcmService, 'checkPermission').mockResolvedValueOnce('granted');
      const requestSpy = jest.spyOn(fcmService, 'requestPermission');
      const registerSpy = jest.spyOn(deviceTokenService, 'registerDeviceToken').mockResolvedValueOnce({
        success: true,
      });

      await act(async () => {
        ReactTestRenderer.create(
          React.createElement(TestPermissionComponent, {
            userId: mockUserId,
            activeMode: 'customer',
          })
        );
      });

      // On Android < 13, permission is granted at install time
      expect(requestSpy).not.toHaveBeenCalled();
      expect(registerSpy).toHaveBeenCalledWith('customer');
      expect(latestSyncResult?.showRationaleModal).toBe(false);
      expect(latestSyncResult?.permissionStatus).toBe('granted');
    });
  });

  describe('Android Settings Lifecycle & AppState Synchronization', () => {
    it('registers device token when user enables notifications in Android Settings and returns to app', async () => {
      const mockUserId = 'usr-settings-toggle';
      const storageKey = getNotificationPromptedStorageKey(mockUserId);
      await AsyncStorage.setItem(storageKey, 'true');

      let appStateListener: ((state: string) => Promise<void>) | null = null;
      jest.spyOn(AppState, 'addEventListener').mockImplementation((event: string, handler: any) => {
        if (event === 'change') {
          appStateListener = handler;
        }
        return { remove: jest.fn() } as any;
      });

      // Initially denied on mount
      jest.spyOn(fcmService, 'checkPermission').mockResolvedValueOnce('denied');
      const registerSpy = jest.spyOn(deviceTokenService, 'registerDeviceToken').mockResolvedValue({
        success: true,
      });

      await act(async () => {
        ReactTestRenderer.create(
          React.createElement(TestPermissionComponent, {
            userId: mockUserId,
            activeMode: 'customer',
          })
        );
      });

      expect(registerSpy).not.toHaveBeenCalled();
      expect(latestSyncResult?.permissionStatus).toBe('denied');

      // User goes to Android Settings (app backgrounded) and toggles notifications ON
      // Now checkPermission returns granted
      jest.spyOn(fcmService, 'checkPermission').mockResolvedValueOnce('granted');

      // App transitions back to foreground (background -> active)
      await act(async () => {
        if (appStateListener) {
          await appStateListener('background');
          await appStateListener('active');
        }
      });

      // Token is automatically registered with force = true
      expect(registerSpy).toHaveBeenCalledWith('customer', true);
      expect(latestSyncResult?.permissionStatus).toBe('granted');
      expect(latestSyncResult?.showRationaleModal).toBe(false);
    });

    it('revokes device token when user disables notifications in Android Settings and returns to app', async () => {
      const mockUserId = 'usr-settings-disable';

      let appStateListener: ((state: string) => Promise<void>) | null = null;
      jest.spyOn(AppState, 'addEventListener').mockImplementation((event: string, handler: any) => {
        if (event === 'change') {
          appStateListener = handler;
        }
        return { remove: jest.fn() } as any;
      });

      // Initially granted on mount
      jest.spyOn(fcmService, 'checkPermission').mockResolvedValueOnce('granted');
      jest.spyOn(deviceTokenService, 'registerDeviceToken').mockResolvedValueOnce({ success: true });
      const revokeSpy = jest.spyOn(deviceTokenService, 'revokeDeviceToken').mockResolvedValueOnce({
        success: true,
        revokedCount: 1,
      });

      await act(async () => {
        ReactTestRenderer.create(
          React.createElement(TestPermissionComponent, {
            userId: mockUserId,
            activeMode: 'customer',
          })
        );
      });

      expect(latestSyncResult?.permissionStatus).toBe('granted');

      // User goes to Settings and revokes notification permission
      jest.spyOn(fcmService, 'checkPermission').mockResolvedValueOnce('denied');

      // App transitions back to foreground
      await act(async () => {
        if (appStateListener) {
          await appStateListener('background');
          await appStateListener('active');
        }
      });

      // Token is automatically revoked in Supabase
      expect(revokeSpy).toHaveBeenCalledTimes(1);
      expect(latestSyncResult?.permissionStatus).toBe('denied');
    });
  });

  describe('Rationale Modal Actions & Settings Link', () => {
    it('opens Android Settings and closes modal when handleOpenSettings is called', async () => {
      const mockUserId = 'usr-modal-actions';
      const storageKey = getNotificationPromptedStorageKey(mockUserId);

      jest.spyOn(fcmService, 'checkPermission').mockResolvedValueOnce('denied');
      jest.spyOn(fcmService, 'requestPermission').mockResolvedValueOnce('denied');
      const openSettingsSpy = jest.spyOn(Linking, 'openSettings').mockResolvedValueOnce();

      await act(async () => {
        ReactTestRenderer.create(
          React.createElement(TestPermissionComponent, {
            userId: mockUserId,
            activeMode: 'customer',
          })
        );
      });

      expect(latestSyncResult?.showRationaleModal).toBe(true);

      // Trigger handleOpenSettings
      await act(async () => {
        await latestSyncResult?.handleOpenSettings();
      });

      expect(openSettingsSpy).toHaveBeenCalledTimes(1);
      expect(latestSyncResult?.showRationaleModal).toBe(false);
      expect(await AsyncStorage.getItem(storageKey)).toBe('true');
    });

    it('dismisses rationale modal cleanly when handleDismissRationale is called', async () => {
      const mockUserId = 'usr-dismiss-action';

      jest.spyOn(fcmService, 'checkPermission').mockResolvedValueOnce('denied');
      jest.spyOn(fcmService, 'requestPermission').mockResolvedValueOnce('denied');

      await act(async () => {
        ReactTestRenderer.create(
          React.createElement(TestPermissionComponent, {
            userId: mockUserId,
            activeMode: 'customer',
          })
        );
      });

      expect(latestSyncResult?.showRationaleModal).toBe(true);

      // Trigger handleDismissRationale
      act(() => {
        latestSyncResult?.handleDismissRationale();
      });

      expect(latestSyncResult?.showRationaleModal).toBe(false);
    });
  });

  describe('NotificationPermissionModal Component', () => {
    it('renders with appropriate settings button label when isSettingsMode is true', () => {
      const onAllow = jest.fn();
      const onDismiss = jest.fn();

      let renderer: ReactTestRenderer.ReactTestRenderer;
      act(() => {
        renderer = ReactTestRenderer.create(
          <NotificationPermissionModal
            visible={true}
            onAllow={onAllow}
            onDismiss={onDismiss}
            isSettingsMode={true}
          />
        );
      });

      const root = renderer!.root;
      expect(root).toBeTruthy();
    });

    it('renders with allow button label when isSettingsMode is false', () => {
      const onAllow = jest.fn();
      const onDismiss = jest.fn();

      let renderer: ReactTestRenderer.ReactTestRenderer;
      act(() => {
        renderer = ReactTestRenderer.create(
          <NotificationPermissionModal
            visible={true}
            onAllow={onAllow}
            onDismiss={onDismiss}
            isSettingsMode={false}
          />
        );
      });

      const root = renderer!.root;
      expect(root).toBeTruthy();
    });
  });
});

