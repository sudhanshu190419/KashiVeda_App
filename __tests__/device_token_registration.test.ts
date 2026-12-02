// __tests__/device_token_registration.test.ts
import { Platform } from 'react-native';
import {
  deviceTokenService,
  generateInstallationUUID,
} from '../src/features/notifications/services/deviceTokenService';
import { fcmService } from '../src/features/notifications/services/fcmService';
import { supabase } from '../src/infrastructure/supabase/client';
import EncryptedStorage from 'react-native-encrypted-storage';
import AsyncStorage from '@react-native-async-storage/async-storage';
import React from 'react';
import ReactTestRenderer, { act } from 'react-test-renderer';
import { useDeviceTokenSync } from '../src/features/notifications/hooks/useDeviceTokenSync';

const UUID_V4_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function TestSyncComponent(props: { userId: string | null | undefined; activeMode: 'customer' | 'pandit' }) {
  useDeviceTokenSync({ userId: props.userId, activeMode: props.activeMode });
  return null;
}

describe('Phase 7C: Device Token Registration & Management', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    Platform.OS = 'android';
    deviceTokenService.clearRegistrationCache();
  });

  describe('Installation UUID Generator', () => {
    it('generates an RFC 4122 v4 compliant UUID', () => {
      const uuid = generateInstallationUUID();
      expect(typeof uuid).toBe('string');
      expect(uuid).toHaveLength(36);
      expect(UUID_V4_REGEX.test(uuid)).toBe(true);
    });

    it('generates unique UUIDs on subsequent calls', () => {
      const u1 = generateInstallationUUID();
      const u2 = generateInstallationUUID();
      const u3 = generateInstallationUUID();
      expect(u1).not.toBe(u2);
      expect(u2).not.toBe(u3);
    });
  });

  describe('Installation ID Persistence & Storage', () => {
    it('retrieves existing installation UUID from EncryptedStorage', async () => {
      const mockUuid = '12345678-1234-4234-8234-123456789abc';
      (EncryptedStorage.getItem as jest.Mock).mockResolvedValueOnce(mockUuid);

      const id = await deviceTokenService.getInstallationId();
      expect(id).toBe(mockUuid);
      expect(EncryptedStorage.getItem).toHaveBeenCalledWith('@kashiveda_device_installation_id');
    });

    it('falls back to AsyncStorage if EncryptedStorage is empty', async () => {
      const mockUuid = 'abcdefab-1234-4234-8234-abcdefabcdef';
      (EncryptedStorage.getItem as jest.Mock).mockResolvedValueOnce(null);
      (AsyncStorage.getItem as jest.Mock).mockResolvedValueOnce(mockUuid);

      const id = await deviceTokenService.getInstallationId();
      expect(id).toBe(mockUuid);
    });

    it('generates and persists a new UUID when both storages are empty', async () => {
      (EncryptedStorage.getItem as jest.Mock).mockResolvedValueOnce(null);
      (AsyncStorage.getItem as jest.Mock).mockResolvedValueOnce(null);

      const id = await deviceTokenService.getInstallationId();
      expect(UUID_V4_REGEX.test(id)).toBe(true);
      expect(EncryptedStorage.setItem).toHaveBeenCalledWith(
        '@kashiveda_device_installation_id',
        id
      );
      expect(AsyncStorage.setItem).toHaveBeenCalledWith(
        '@kashiveda_device_installation_id',
        id
      );
    });

    it('caches the installation ID in memory to avoid repeated storage reads', async () => {
      const mockUuid = '11111111-2222-4333-8444-555555555555';
      (EncryptedStorage.getItem as jest.Mock).mockResolvedValueOnce(mockUuid);

      const id1 = await deviceTokenService.getInstallationId();
      const id2 = await deviceTokenService.getInstallationId();
      expect(id1).toBe(mockUuid);
      expect(id2).toBe(mockUuid);
      expect(EncryptedStorage.getItem).toHaveBeenCalledTimes(1);
    });
  });

  describe('Device Metadata Collection', () => {
    it('extracts non-sensitive device metadata', () => {
      const meta = deviceTokenService.getDeviceMetadata();
      expect(meta).toHaveProperty('deviceName');
      expect(meta).toHaveProperty('appVersion');
      expect(meta).toHaveProperty('osVersion');
      expect(meta.appVersion).toBe('1.0.0');
    });
  });

  describe('deviceTokenService.registerDeviceToken', () => {
    it('skips registration cleanly on non-Android platforms', async () => {
      Platform.OS = 'ios';
      const result = await deviceTokenService.registerDeviceToken('customer');
      expect(result).toEqual({ success: true, skipped: true });
    });

    it('returns error if no active Supabase auth session exists', async () => {
      Platform.OS = 'android';
      jest.spyOn(supabase.auth, 'getSession').mockResolvedValueOnce({
        data: { session: null },
        error: null,
      } as any);

      const result = await deviceTokenService.registerDeviceToken('customer');
      expect(result.success).toBe(false);
      expect(result.error).toContain('No authenticated user session');
    });

    it('returns error if FCM token is unavailable', async () => {
      Platform.OS = 'android';
      jest.spyOn(supabase.auth, 'getSession').mockResolvedValueOnce({
        data: {
          session: {
            user: { id: 'usr-test-123' },
          },
        },
        error: null,
      } as any);
      jest.spyOn(fcmService, 'getFcmToken').mockResolvedValueOnce(null);

      const result = await deviceTokenService.registerDeviceToken('customer');
      expect(result.success).toBe(false);
      expect(result.error).toContain('FCM token not available or invalid');
    });

    it('invokes register_android_fcm_token RPC with correct arguments and handles success', async () => {
      Platform.OS = 'android';
      const mockUserId = 'usr-test-456';
      const mockToken = 'mock-fcm-token-12345';
      const mockTokenId = 'tok-uuid-789';

      jest.spyOn(supabase.auth, 'getSession').mockResolvedValueOnce({
        data: { session: { user: { id: mockUserId } } },
        error: null,
      } as any);
      jest.spyOn(fcmService, 'getFcmToken').mockResolvedValueOnce(mockToken);

      const rpcSpy = jest.spyOn(supabase, 'rpc').mockResolvedValueOnce({
        data: { success: true, token_id: mockTokenId, app_role: 'customer' },
        error: null,
      } as any);

      const result = await deviceTokenService.registerDeviceToken('customer');
      expect(result.success).toBe(true);
      expect(result.tokenId).toBe(mockTokenId);
      expect(result.appRole).toBe('customer');

      expect(rpcSpy).toHaveBeenCalledWith('register_android_fcm_token', expect.objectContaining({
        p_fcm_token: mockToken,
        p_app_role: 'customer',
        p_app_version: '1.0.0',
      }));
      rpcSpy.mockRestore();
    });

    it('deduplicates identical registration calls within the throttle window', async () => {
      Platform.OS = 'android';
      const mockUserId = 'usr-test-456';
      const mockToken = 'mock-fcm-token-12345';

      jest.spyOn(supabase.auth, 'getSession').mockResolvedValue({
        data: { session: { user: { id: mockUserId } } },
        error: null,
      } as any);
      jest.spyOn(fcmService, 'getFcmToken').mockResolvedValue(mockToken);

      const rpcSpy = jest.spyOn(supabase, 'rpc').mockResolvedValue({
        data: { success: true, token_id: 'tok-1', app_role: 'customer' },
        error: null,
      } as any);

      // First call -> triggers RPC
      const res1 = await deviceTokenService.registerDeviceToken('customer');
      expect(res1.success).toBe(true);
      expect(res1.skipped).toBeUndefined();
      expect(rpcSpy).toHaveBeenCalledTimes(1);

      // Second identical call -> skipped by cache
      const res2 = await deviceTokenService.registerDeviceToken('customer');
      expect(res2.success).toBe(true);
      expect(res2.skipped).toBe(true);
      expect(rpcSpy).toHaveBeenCalledTimes(1);

      // Third call with force: true -> bypasses cache and calls RPC
      const res3 = await deviceTokenService.registerDeviceToken('customer', true);
      expect(res3.success).toBe(true);
      expect(rpcSpy).toHaveBeenCalledTimes(2);

      rpcSpy.mockRestore();
    });

    it('handles RPC database errors cleanly', async () => {
      Platform.OS = 'android';
      jest.spyOn(supabase.auth, 'getSession').mockResolvedValueOnce({
        data: { session: { user: { id: 'usr-1' } } },
        error: null,
      } as any);
      jest.spyOn(fcmService, 'getFcmToken').mockResolvedValueOnce('mock-fcm-token-12345');

      const rpcSpy = jest.spyOn(supabase, 'rpc').mockResolvedValueOnce({
        data: null,
        error: { message: 'User is not authorized to register device token as pandit' },
      } as any);

      const result = await deviceTokenService.registerDeviceToken('pandit');
      expect(result.success).toBe(false);
      expect(result.error).toContain('not authorized');
      rpcSpy.mockRestore();
    });
  });

  describe('deviceTokenService.revokeDeviceToken', () => {
    it('skips revocation on non-Android platforms', async () => {
      Platform.OS = 'ios';
      const result = await deviceTokenService.revokeDeviceToken();
      expect(result).toEqual({ success: true });
    });

    it('invokes revoke_android_fcm_token RPC with p_fcm_token = null and clears in-memory cache', async () => {
      Platform.OS = 'android';
      const rpcSpy = jest.spyOn(supabase, 'rpc').mockResolvedValueOnce({
        data: { success: true, revoked_count: 1 },
        error: null,
      } as any);

      const result = await deviceTokenService.revokeDeviceToken();
      expect(result.success).toBe(true);
      expect(result.revokedCount).toBe(1);
      expect(rpcSpy).toHaveBeenCalledWith('revoke_android_fcm_token', {
        p_installation_id: expect.any(String),
        p_fcm_token: null,
      });
      rpcSpy.mockRestore();
    });

    it('successfully revokes registration even if client cached token is stale or differs from DB token', async () => {
      Platform.OS = 'android';
      // Simulate client having a desynchronized or stale token
      jest.spyOn(fcmService, 'getCachedToken').mockReturnValue('stale-mismatched-fcm-token-999');

      const rpcSpy = jest.spyOn(supabase, 'rpc').mockResolvedValueOnce({
        data: { success: true, revoked_count: 1 },
        error: null,
      } as any);

      const result = await deviceTokenService.revokeDeviceToken();
      expect(result.success).toBe(true);
      expect(result.revokedCount).toBe(1);

      // Robustness requirement: must NOT pass stale token to RPC, passes null
      expect(rpcSpy).toHaveBeenCalledWith('revoke_android_fcm_token', {
        p_installation_id: expect.any(String),
        p_fcm_token: null,
      });
      rpcSpy.mockRestore();
    });

    it('handles revocation RPC errors gracefully', async () => {
      Platform.OS = 'android';
      const rpcSpy = jest.spyOn(supabase, 'rpc').mockResolvedValueOnce({
        data: null,
        error: { message: 'Network connection failed' },
      } as any);

      const result = await deviceTokenService.revokeDeviceToken();
      expect(result.success).toBe(false);
      expect(result.error).toBe('Network connection failed');
      rpcSpy.mockRestore();
    });
  });

  describe('useDeviceTokenSync Hook', () => {
    it('does not trigger registration if userId is null or undefined', async () => {
      Platform.OS = 'android';
      const registerSpy = jest.spyOn(deviceTokenService, 'registerDeviceToken');

      await act(async () => {
        ReactTestRenderer.create(
          React.createElement(TestSyncComponent, { userId: null, activeMode: 'customer' })
        );
      });

      expect(registerSpy).not.toHaveBeenCalled();
      registerSpy.mockRestore();
    });

    it('triggers registration on mount when user is authenticated and permission is granted', async () => {
      Platform.OS = 'android';
      jest.spyOn(fcmService, 'checkPermission').mockResolvedValueOnce('granted');
      const registerSpy = jest.spyOn(deviceTokenService, 'registerDeviceToken').mockResolvedValueOnce({
        success: true,
      });

      await act(async () => {
        ReactTestRenderer.create(
          React.createElement(TestSyncComponent, { userId: 'usr-active-1', activeMode: 'customer' })
        );
      });

      expect(registerSpy).toHaveBeenCalledWith('customer');
      registerSpy.mockRestore();
    });

    it('triggers re-registration when activeMode switches from customer to pandit', async () => {
      Platform.OS = 'android';
      jest.spyOn(fcmService, 'checkPermission').mockResolvedValue('granted');
      const registerSpy = jest.spyOn(deviceTokenService, 'registerDeviceToken').mockResolvedValue({
        success: true,
      });

      let renderer: ReactTestRenderer.ReactTestRenderer;
      await act(async () => {
        renderer = ReactTestRenderer.create(
          React.createElement(TestSyncComponent, { userId: 'usr-active-1', activeMode: 'customer' })
        );
      });
      expect(registerSpy).toHaveBeenCalledWith('customer');

      // Switch mode to pandit
      await act(async () => {
        renderer.update(
          React.createElement(TestSyncComponent, { userId: 'usr-active-1', activeMode: 'pandit' })
        );
      });
      expect(registerSpy).toHaveBeenCalledWith('pandit');

      registerSpy.mockRestore();
    });
  });
});
