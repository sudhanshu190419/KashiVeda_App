// src/features/notifications/services/deviceTokenService.ts
import { Platform } from 'react-native';
import EncryptedStorage from 'react-native-encrypted-storage';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { supabase } from '../../../infrastructure/supabase/client';
import { fcmService } from './fcmService';
import { appConfig } from '../../../app/config';

const INSTALLATION_ID_STORAGE_KEY = '@kashiveda_device_installation_id';
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export type DeviceAppRole = 'customer' | 'pandit';

export interface DeviceTokenRegistrationResult {
  success: boolean;
  tokenId?: string;
  appRole?: DeviceAppRole;
  error?: string;
  skipped?: boolean;
}

export interface DeviceTokenRevocationResult {
  success: boolean;
  revokedCount?: number;
  error?: string;
}

interface LastRegistrationState {
  userId: string;
  installationId: string;
  fcmToken: string;
  role: DeviceAppRole;
  registeredAt: number;
}

/**
 * Generate an RFC 4122 Version 4 compliant UUID.
 * Completely anonymous, random, and adheres strictly to Google Play Developer Privacy Policies.
 * Never collects IMEI, serial, MAC, or hardware advertising IDs.
 */
export function generateInstallationUUID(): string {
  /* eslint-disable no-bitwise */
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
  /* eslint-enable no-bitwise */
}

class DeviceTokenService {
  private cachedInstallationId: string | null = null;
  private lastRegistration: LastRegistrationState | null = null;
  private isRegistering: boolean = false;

  /**
   * Retrieves or generates the anonymous app installation UUID.
   * Persisted securely via hardware-backed EncryptedStorage with AsyncStorage fallback.
   */
  public async getInstallationId(): Promise<string> {
    if (this.cachedInstallationId) {
      return this.cachedInstallationId;
    }

    try {
      // 1. Try secure hardware-backed storage
      let storedId = await EncryptedStorage.getItem(INSTALLATION_ID_STORAGE_KEY);

      // 2. Fallback to AsyncStorage if EncryptedStorage is empty
      if (!storedId) {
        storedId = await AsyncStorage.getItem(INSTALLATION_ID_STORAGE_KEY);
      }

      // 3. Validate existing UUID
      if (storedId && UUID_REGEX.test(storedId.trim())) {
        this.cachedInstallationId = storedId.trim();
        return this.cachedInstallationId;
      }

      // 4. Generate new UUID
      const newId = generateInstallationUUID();
      this.cachedInstallationId = newId;

      // 5. Persist to both storages for resilience
      await Promise.allSettled([
        EncryptedStorage.setItem(INSTALLATION_ID_STORAGE_KEY, newId),
        AsyncStorage.setItem(INSTALLATION_ID_STORAGE_KEY, newId),
      ]);

      return newId;
    } catch (err) {
      if (__DEV__) {
        console.warn('[DeviceTokenService] Error accessing installation ID storage, generating temporary fallback:', err);
      }
      const fallbackId = generateInstallationUUID();
      this.cachedInstallationId = fallbackId;
      return fallbackId;
    }
  }

  /**
   * Collects non-sensitive device metadata for diagnostic logging.
   */
  public getDeviceMetadata(): {
    deviceName: string;
    appVersion: string;
    osVersion: string;
  } {
    const constants = (Platform.constants || {}) as Record<string, any>;
    const manufacturer = constants.Manufacturer || '';
    const model = constants.Model || '';
    const deviceName = Platform.OS === 'android'
      ? `${manufacturer} ${model}`.trim() || 'Android Device'
      : 'Device';

    const osVersion = Platform.OS === 'android'
      ? `Android ${constants.Release || Platform.Version}`
      : `${Platform.OS} ${Platform.Version}`;

    return {
      deviceName,
      appVersion: appConfig.version,
      osVersion,
    };
  }

  /**
   * Register or update the Android FCM device token in Supabase.
   *
   * Invariants:
   *  - ANDROID ONLY: Bypasses iOS cleanly.
   *  - Authenticated: uses auth.uid() inside SECURITY DEFINER RPC.
   *  - Role-safe: verifies customer vs pandit mode against user permissions.
   *  - Multi-user / Shared device: deactivates previous account active registrations.
   *  - Token rotation: deactivates stale tokens for same installation.
   */
  public async registerDeviceToken(
    role: DeviceAppRole = 'customer',
    force: boolean = false
  ): Promise<DeviceTokenRegistrationResult> {
    if (Platform.OS !== 'android') {
      return { success: true, skipped: true };
    }

    if (this.isRegistering) {
      return { success: false, error: 'Registration already in flight' };
    }

    this.isRegistering = true;
    try {
      // 1. Confirm session
      const { data: sessionData } = await supabase.auth.getSession();
      const userId = sessionData?.session?.user?.id;
      if (!userId) {
        return { success: false, error: 'No authenticated user session' };
      }

      // 2. Retrieve FCM token
      const fcmToken = await fcmService.getFcmToken();
      if (!fcmToken || fcmToken.trim().length < 10) {
        return { success: false, error: 'FCM token not available or invalid' };
      }

      // 3. Retrieve Installation ID
      const installationId = await this.getInstallationId();

      // 4. In-memory deduplication check (skip redundant RPC calls if registered within 1 hour)
      const now = Date.now();
      if (
        !force &&
        this.lastRegistration &&
        this.lastRegistration.userId === userId &&
        this.lastRegistration.installationId === installationId &&
        this.lastRegistration.fcmToken === fcmToken &&
        this.lastRegistration.role === role &&
        now - this.lastRegistration.registeredAt < 3_600_000
      ) {
        return { success: true, skipped: true, appRole: role };
      }

      // 5. Gather metadata
      const { deviceName, appVersion, osVersion } = this.getDeviceMetadata();

      // 6. Invoke authoritative database RPC
      const { data, error } = await supabase.rpc('register_android_fcm_token', {
        p_installation_id: installationId,
        p_fcm_token: fcmToken,
        p_app_role: role,
        p_device_name: deviceName,
        p_app_version: appVersion,
        p_os_version: osVersion,
      });

      if (error) {
        if (__DEV__) {
          console.warn('[DeviceTokenService] register_android_fcm_token RPC error:', error.message);
        }
        return { success: false, error: error.message };
      }

      const parsedData = typeof data === 'object' && data !== null ? data : {};
      const tokenId = (parsedData as any).token_id;
      const returnedRole = ((parsedData as any).app_role || role) as DeviceAppRole;

      // Update in-memory cache
      this.lastRegistration = {
        userId,
        installationId,
        fcmToken,
        role: returnedRole,
        registeredAt: now,
      };

      if (__DEV__) {
        console.log('[DeviceTokenService] Device token registered successfully:', {
          tokenId,
          role: returnedRole,
        });
      }

      return {
        success: true,
        tokenId,
        appRole: returnedRole,
      };
    } catch (err: any) {
      if (__DEV__) {
        console.error('[DeviceTokenService] Unexpected error during token registration:', err);
      }
      return {
        success: false,
        error: err?.message || 'Unexpected registration error',
      };
    } finally {
      this.isRegistering = false;
    }
  }

  /**
   * Revoke the active device token on logout.
   * Atomically marks the active token for this installation and user as is_active = false.
   *
   * Finding 3: Passes p_fcm_token = null so revocation is robust against stale or
   * desynchronized client-side tokens, deactivating all active registrations for this
   * installation and authenticated user.
   */
  public async revokeDeviceToken(): Promise<DeviceTokenRevocationResult> {
    if (Platform.OS !== 'android') {
      return { success: true };
    }

    try {
      const installationId = await this.getInstallationId();

      const { data, error } = await supabase.rpc('revoke_android_fcm_token', {
        p_installation_id: installationId,
        p_fcm_token: null,
      });

      // Clear in-memory cache
      this.lastRegistration = null;

      if (error) {
        if (__DEV__) {
          console.warn('[DeviceTokenService] revoke_android_fcm_token RPC error:', error.message);
        }
        return { success: false, error: error.message };
      }

      const parsedData = typeof data === 'object' && data !== null ? data : {};
      const revokedCount = Number((parsedData as any).revoked_count) || 0;

      if (__DEV__) {
        console.log('[DeviceTokenService] Device token revoked successfully. Count:', revokedCount);
      }

      return {
        success: true,
        revokedCount,
      };
    } catch (err: any) {
      if (__DEV__) {
        console.error('[DeviceTokenService] Unexpected error during token revocation:', err);
      }
      return {
        success: false,
        error: err?.message || 'Unexpected revocation error',
      };
    }
  }

  /**
   * Clears in-memory registration state (useful for tests or hard resets).
   */
  public clearRegistrationCache(): void {
    this.lastRegistration = null;
    this.cachedInstallationId = null;
  }
}

export const deviceTokenService = new DeviceTokenService();

