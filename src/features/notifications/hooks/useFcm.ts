// src/features/notifications/hooks/useFcm.ts
import { useCallback, useEffect, useState } from 'react';
import { Platform } from 'react-native';
import type { FirebaseMessagingTypes } from '@react-native-firebase/messaging';
import { fcmService, NotificationPermissionStatus } from '../services/fcmService';

export interface UseFcmResult {
  permissionStatus: NotificationPermissionStatus;
  fcmToken: string | null;
  loading: boolean;
  requestPermission: () => Promise<NotificationPermissionStatus>;
  refreshToken: () => Promise<string | null>;
}

export function useFcm(
  onForegroundMessage?: (message: FirebaseMessagingTypes.RemoteMessage) => void
): UseFcmResult {
  const [permissionStatus, setPermissionStatus] = useState<NotificationPermissionStatus>('denied');
  const [fcmToken, setFcmToken] = useState<string | null>(null);
  const [loading, setLoading] = useState<boolean>(true);

  // Initial check on mount
  useEffect(() => {
    let isMounted = true;

    async function init() {
      if (Platform.OS !== 'android') {
        if (isMounted) {
          setPermissionStatus('not_applicable');
          setLoading(false);
        }
        return;
      }

      try {
        const status = await fcmService.checkPermission();
        if (isMounted) {
          setPermissionStatus(status);
        }

        if (status === 'granted') {
          const token = await fcmService.getFcmToken();
          if (isMounted) {
            setFcmToken(token);
          }
        }
      } catch (err) {
        if (__DEV__) {
          console.warn('[useFcm] Initialization error:', err);
        }
      } finally {
        if (isMounted) {
          setLoading(false);
        }
      }
    }

    init();

    // Listen for token refresh
    const unsubscribeRefresh = fcmService.onTokenRefresh((newToken) => {
      if (isMounted) {
        setFcmToken(newToken);
      }
    });

    // Listen for foreground messages
    const unsubscribeForeground = fcmService.onForegroundMessage((message) => {
      if (onForegroundMessage) {
        onForegroundMessage(message);
      }
    });

    return () => {
      isMounted = false;
      unsubscribeRefresh();
      unsubscribeForeground();
    };
  }, [onForegroundMessage]);

  const requestPermission = useCallback(async (): Promise<NotificationPermissionStatus> => {
    setLoading(true);
    try {
      const status = await fcmService.requestPermission();
      setPermissionStatus(status);

      if (status === 'granted') {
        const token = await fcmService.getFcmToken();
        setFcmToken(token);
      }
      return status;
    } finally {
      setLoading(false);
    }
  }, []);

  const refreshToken = useCallback(async (): Promise<string | null> => {
    const token = await fcmService.getFcmToken();
    setFcmToken(token);
    return token;
  }, []);

  return {
    permissionStatus,
    fcmToken,
    loading,
    requestPermission,
    refreshToken,
  };
}

