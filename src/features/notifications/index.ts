// src/features/notifications/index.ts
export { NotificationsScreen, NotificationPreferencesScreen } from './screens';
export type { NotificationListItem } from './types';
export {
  notificationsService,
  notificationPreferencesService,
  DEFAULT_NOTIFICATION_PREFERENCES,
  deviceTokenService,
  generateInstallationUUID,
} from './services';
export type {
  NotificationPreferences,
  DeviceAppRole,
  DeviceTokenRegistrationResult,
  DeviceTokenRevocationResult,
} from './services';
export { useNotifications, useFcm, useDeviceTokenSync } from './hooks';
export type { UseFcmResult } from './hooks';
