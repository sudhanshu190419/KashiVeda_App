// src/features/notifications/services/index.ts
export { notificationsService } from './notificationsService';
export { fcmService } from './fcmService';
export type { NotificationPermissionStatus } from './fcmService';
export {
  deviceTokenService,
  generateInstallationUUID,
} from './deviceTokenService';
export type {
  DeviceAppRole,
  DeviceTokenRegistrationResult,
  DeviceTokenRevocationResult,
} from './deviceTokenService';
export {
  notificationPreferencesService,
  DEFAULT_NOTIFICATION_PREFERENCES,
} from './notificationPreferencesService';
export type { NotificationPreferences } from './notificationPreferencesService';
