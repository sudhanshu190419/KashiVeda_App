// src/features/notifications/hooks/useDeviceTokenSync.ts
import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, AppStateStatus, Linking, Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { deviceTokenService, DeviceAppRole } from '../services/deviceTokenService';
import { fcmService, NotificationPermissionStatus } from '../services/fcmService';

export const NOTIF_PROMPTED_STORAGE_KEY_PREFIX = '@kashiveda_notif_perm_prompted_';

export function getNotificationPromptedStorageKey(userId: string): string {
  return `${NOTIF_PROMPTED_STORAGE_KEY_PREFIX}${userId}`;
}

export async function resetNotificationPromptTracking(userId: string): Promise<void> {
  try {
    await AsyncStorage.removeItem(getNotificationPromptedStorageKey(userId));
  } catch {
    // Ignore cleanup errors
  }
}

export interface UseDeviceTokenSyncProps {
  userId: string | null | undefined;
  activeMode: 'customer' | 'pandit';
}

export interface UseDeviceTokenSyncResult {
  showRationaleModal: boolean;
  permissionStatus: NotificationPermissionStatus;
  handleOpenSettings: () => Promise<void>;
  handleDismissRationale: () => void;
}

/**
 * Custom hook to synchronize the Android device FCM token with the Supabase token registry
 * and coordinate the Android 13+ runtime POST_NOTIFICATIONS permission lifecycle.
 *
 * Capabilities:
 *  - On Android 13+ (API 33+), automatically triggers the native system notification permission
 *    dialog upon initial login if not previously prompted.
 *  - Binds prompt state to persistent AsyncStorage (@kashiveda_notif_perm_prompted_{userId}) so
 *    dialogs are never repeatedly shown on subsequent app launches.
 *  - On permission grant: retrieves FCM token and registers device in Supabase.
 *  - On permission denial: displays educational rationale modal with an option to open Android Settings.
 *  - On Android 12 and older (API < 33): proceeds directly with registration without runtime prompts.
 *  - Monitors AppState transitions (active/background): detects when users toggle notifications
 *    in Android Settings (enabling registers token; disabling revokes active token).
 *  - Handles activeMode switching (customer <-> pandit) and FCM token refresh events.
 */
export function useDeviceTokenSync({
  userId,
  activeMode,
}: UseDeviceTokenSyncProps): UseDeviceTokenSyncResult {
  const [showRationaleModal, setShowRationaleModal] = useState<boolean>(false);
  const [permissionStatus, setPermissionStatus] = useState<NotificationPermissionStatus>('denied');

  const activeModeRef = useRef<DeviceAppRole>(activeMode);
  activeModeRef.current = activeMode;

  const lastPermissionStatusRef = useRef<NotificationPermissionStatus | null>(null);
  const appStateRef = useRef<AppStateStatus | string>(AppState.currentState || 'active');

  const handleOpenSettings = useCallback(async () => {
    setShowRationaleModal(false);
    try {
      if (Platform.OS === 'android') {
        await Linking.openSettings();
      }
    } catch (err) {
      if (__DEV__) {
        console.warn('[useDeviceTokenSync] Failed to open Android settings:', err);
      }
    }
  }, []);

  const handleDismissRationale = useCallback(() => {
    setShowRationaleModal(false);
  }, []);

  useEffect(() => {
    if (Platform.OS !== 'android' || !userId) {
      return;
    }

    let isMounted = true;

    // 1. Initial Permission Check and Synchronization on Login / Session Load
    const initSync = async () => {
      try {
        const currentStatus = await fcmService.checkPermission();
        if (!isMounted) return;

        setPermissionStatus(currentStatus);
        lastPermissionStatusRef.current = currentStatus;

        if (currentStatus === 'granted') {
          // Permission already granted -> register device token immediately
          await deviceTokenService.registerDeviceToken(activeModeRef.current);
          return;
        }

        // Android 13+ (API >= 33): Check if we should automatically prompt for POST_NOTIFICATIONS
        const apiLevel = typeof Platform.Version === 'number'
          ? Platform.Version
          : parseInt(String(Platform.Version), 10);

        if (apiLevel >= 33) {
          const storageKey = getNotificationPromptedStorageKey(userId);
          const hasPrompted = await AsyncStorage.getItem(storageKey);

          if (!hasPrompted && isMounted) {
            // Persist prompted flag so we never spam the user on subsequent app launches
            await AsyncStorage.setItem(storageKey, 'true');

            const reqResult = await fcmService.requestPermission();
            if (!isMounted) return;

            setPermissionStatus(reqResult);
            lastPermissionStatusRef.current = reqResult;

            if (reqResult === 'granted') {
              await deviceTokenService.registerDeviceToken(activeModeRef.current);
            } else {
              // Permission denied or never_ask_again -> explain rationale with option to open settings
              setShowRationaleModal(true);
            }
          }
        }
      } catch (err) {
        if (__DEV__) {
          console.warn('[useDeviceTokenSync] Error during notification init/sync:', err);
        }
      }
    };

    initSync();

    // 2. FCM Token Refresh Listener
    const unsubscribeRefresh = fcmService.onTokenRefresh(async () => {
      if (isMounted && userId) {
        try {
          await deviceTokenService.registerDeviceToken(activeModeRef.current, true);
        } catch (err) {
          if (__DEV__) {
            console.warn('[useDeviceTokenSync] Failed to sync refreshed token:', err);
          }
        }
      }
    });

    // 3. Foreground AppState Lifecycle Synchronization
    // Handles when users enable or disable notifications via Android Settings
    const handleAppStateChange = async (nextAppState: AppStateStatus) => {
      const prevAppState = appStateRef.current;
      const isForegroundTransition =
        (prevAppState === 'inactive' || prevAppState === 'background') &&
        nextAppState === 'active';
      appStateRef.current = nextAppState;

      if (!isForegroundTransition || !isMounted || !userId) {
        return;
      }

      try {
        const freshStatus = await fcmService.checkPermission();
        if (!isMounted) return;

        const previousStatus = lastPermissionStatusRef.current;
        lastPermissionStatusRef.current = freshStatus;
        setPermissionStatus(freshStatus);

        // Status transitioned to 'granted' (user enabled notifications in Android Settings)
        if (previousStatus !== 'granted' && freshStatus === 'granted') {
          setShowRationaleModal(false);
          await deviceTokenService.registerDeviceToken(activeModeRef.current, true);
        }
        // Status transitioned to 'denied' (user disabled notifications in Android Settings)
        else if (previousStatus === 'granted' && freshStatus !== 'granted') {
          await deviceTokenService.revokeDeviceToken();
        }
      } catch (err) {
        if (__DEV__) {
          console.warn('[useDeviceTokenSync] Error handling AppState permission transition:', err);
        }
      }
    };

    const appStateSub = AppState.addEventListener('change', handleAppStateChange);

    return () => {
      isMounted = false;
      unsubscribeRefresh();
      appStateSub.remove();
    };
  }, [userId, activeMode]);

  return {
    showRationaleModal,
    permissionStatus,
    handleOpenSettings,
    handleDismissRationale,
  };
}
