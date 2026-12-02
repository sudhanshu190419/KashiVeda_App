// src/features/notifications/services/fcmService.ts
import messaging, { FirebaseMessagingTypes } from '@react-native-firebase/messaging';
import { PermissionsAndroid, Platform } from 'react-native';

export type NotificationPermissionStatus = 'granted' | 'denied' | 'never_ask_again' | 'not_applicable';

class FcmService {
  private cachedToken: string | null = null;

  /**
   * Register the top-level background message handler.
   * Must be called in index.js outside of React components.
   */
  public registerBackgroundHandler(): void {
    try {
      messaging().setBackgroundMessageHandler(async (remoteMessage: FirebaseMessagingTypes.RemoteMessage) => {
        if (__DEV__) {
          console.log('[FCM Background Message Received]', remoteMessage.messageId, remoteMessage.data);
        }
      });
    } catch (err) {
      if (__DEV__) {
        console.warn('[FCM] Failed to register background message handler:', err);
      }
    }
  }

  /**
   * Check current Android POST_NOTIFICATIONS permission status without requesting.
   */
  public async checkPermission(): Promise<NotificationPermissionStatus> {
    if (Platform.OS !== 'android') {
      return 'not_applicable';
    }

    const apiLevel = typeof Platform.Version === 'number'
      ? Platform.Version
      : parseInt(String(Platform.Version), 10);

    if (apiLevel < 33) {
      // Android < 13 grants notification permission at installation time
      return 'granted';
    }

    try {
      const hasPermission = await PermissionsAndroid.check(
        PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS
      );
      return hasPermission ? 'granted' : 'denied';
    } catch (err) {
      if (__DEV__) {
        console.warn('[FCM] Error checking POST_NOTIFICATIONS permission:', err);
      }
      return 'denied';
    }
  }

  /**
   * Request Android 13+ runtime POST_NOTIFICATIONS permission and FCM authorization.
   */
  public async requestPermission(): Promise<NotificationPermissionStatus> {
    if (Platform.OS !== 'android') {
      return 'not_applicable';
    }

    const apiLevel = typeof Platform.Version === 'number'
      ? Platform.Version
      : parseInt(String(Platform.Version), 10);

    if (apiLevel < 33) {
      return 'granted';
    }

    try {
      const result = await PermissionsAndroid.request(
        PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS
      );

      if (result === PermissionsAndroid.RESULTS.GRANTED) {
        try {
          await messaging().requestPermission();
        } catch {
          // Non-blocking FCM auth call
        }
        return 'granted';
      } else if (result === PermissionsAndroid.RESULTS.NEVER_ASK_AGAIN) {
        return 'never_ask_again';
      } else {
        return 'denied';
      }
    } catch (err) {
      if (__DEV__) {
        console.warn('[FCM] Error requesting POST_NOTIFICATIONS permission:', err);
      }
      return 'denied';
    }
  }

  /**
   * Retrieve the FCM registration token.
   * In development, prints the diagnostic token for Firebase Console testing.
   */
  public async getFcmToken(): Promise<string | null> {
    try {
      if (Platform.OS === 'android') {
        const token = await messaging().getToken();
        this.cachedToken = token;

        if (__DEV__) {
          console.log('[FCM Diagnostic Token for Firebase Console]:', token);
        }

        return token;
      }
      return null;
    } catch (err) {
      if (__DEV__) {
        console.warn('[FCM] Failed to retrieve FCM registration token:', err);
      }
      return null;
    }
  }

  /**
   * Diagnostic getter for copying token in development test dialogs/screens.
   */
  public getCachedToken(): string | null {
    return this.cachedToken;
  }

  /**
   * Listen for token refresh events.
   */
  public onTokenRefresh(listener: (token: string) => void): () => void {
    try {
      const unsubscribe = messaging().onTokenRefresh((newToken: string) => {
        this.cachedToken = newToken;
        if (__DEV__) {
          console.log('[FCM Token Refreshed]:', newToken);
        }
        listener(newToken);
      });
      return unsubscribe;
    } catch (err) {
      if (__DEV__) {
        console.warn('[FCM] Failed to attach onTokenRefresh listener:', err);
      }
      return () => {};
    }
  }

  /**
   * Foreground message listener.
   * Does not create duplicate drawer notifications; existing in-app realtime handles UI.
   */
  public onForegroundMessage(
    listener: (remoteMessage: FirebaseMessagingTypes.RemoteMessage) => void
  ): () => void {
    try {
      const unsubscribe = messaging().onMessage(async (remoteMessage: FirebaseMessagingTypes.RemoteMessage) => {
        if (__DEV__) {
          console.log('[FCM Foreground Message Received]:', remoteMessage.messageId);
        }
        listener(remoteMessage);
      });
      return unsubscribe;
    } catch (err) {
      if (__DEV__) {
        console.warn('[FCM] Failed to attach onMessage listener:', err);
      }
      return () => {};
    }
  }

  /**
   * Attach listener for background notification tap when app was in background.
   */
  public onNotificationOpenedApp(
    listener: (remoteMessage: FirebaseMessagingTypes.RemoteMessage) => void
  ): () => void {
    try {
      return messaging().onNotificationOpenedApp(listener);
    } catch (err) {
      if (__DEV__) {
        console.warn('[FCM] Failed to attach onNotificationOpenedApp listener:', err);
      }
      return () => {};
    }
  }

  /**
   * Check if app was opened from a terminated state via a notification tap.
   */
  public async getInitialNotification(): Promise<FirebaseMessagingTypes.RemoteMessage | null> {
    try {
      return await messaging().getInitialNotification();
    } catch (err) {
      if (__DEV__) {
        console.warn('[FCM] Failed to get initial notification:', err);
      }
      return null;
    }
  }
}

export const fcmService = new FcmService();

