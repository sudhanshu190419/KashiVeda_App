// __tests__/livekit_camera_switch.test.tsx
import React from 'react';
import ReactTestRenderer, { act } from 'react-test-renderer';
import { Room } from 'livekit-client';
import { useLiveKit } from '../src/features/livekit/index.ts';

// Mock WebRTC media devices
const mockFrontDevice = {
  deviceId: 'cam_front_0',
  groupId: 'group_0',
  kind: 'videoinput' as const,
  label: 'Front Camera (facing front)',
  facing: 'front',
};

const mockRearDevice = {
  deviceId: 'cam_back_1',
  groupId: 'group_1',
  kind: 'videoinput' as const,
  label: 'Back Camera (facing back)',
  facing: 'environment',
};

let mockDevicesList: any[] = [mockFrontDevice, mockRearDevice];
let mockSwitchActiveDeviceResult: boolean | Promise<boolean> = true;
let mockSwitchActiveDeviceError: Error | null = null;
let mockRestartTrackError: Error | null = null;

const mockRestartTrack = jest.fn().mockImplementation(async () => {
  if (mockRestartTrackError) {
    const err = mockRestartTrackError;
    mockRestartTrackError = null;
    throw err;
  }
  return undefined;
});

const mockVideoTrack = {
  kind: 'video',
  source: 'camera',
  restartTrack: mockRestartTrack,
  mediaStreamTrack: {
    id: 'mock-media-track-id',
    getSettings: () => ({ deviceId: 'cam_front_0' }),
  },
};

const mockCameraPublication = {
  trackSid: 'track-cam-1',
  source: 'camera',
  isEnabled: true,
  videoTrack: mockVideoTrack,
};

jest.mock('livekit-client', () => {
  const actual = jest.requireActual('livekit-client');

  class MockRoom extends actual.Room {
    state = 'disconnected';

    static getLocalDevices = jest.fn().mockImplementation(async (kind?: string) => {
      if (kind === 'videoinput') {
        return mockDevicesList;
      }
      return [];
    });

    switchActiveDevice = jest.fn().mockImplementation(async (kind: string, deviceId: string) => {
      if (mockSwitchActiveDeviceError) {
        const err = mockSwitchActiveDeviceError;
        mockSwitchActiveDeviceError = null;
        throw err;
      }
      return typeof mockSwitchActiveDeviceResult === 'function'
        ? (mockSwitchActiveDeviceResult as any)()
        : mockSwitchActiveDeviceResult;
    });

    connect = jest.fn().mockImplementation(async () => {
      this.state = 'connected';
      this.localParticipant = {
        sid: 'local-participant-sid',
        identity: 'user-identity',
        isSpeaking: false,
        getTrackPublication: jest.fn((source: any) => {
          if (source === actual.Track.Source.Camera) {
            return mockCameraPublication;
          }
          return undefined;
        }),
        enableCameraAndMicrophone: jest.fn().mockResolvedValue(undefined),
        setMicrophoneEnabled: jest.fn().mockResolvedValue(undefined),
        setCameraEnabled: jest.fn().mockResolvedValue(undefined),
      } as any;
      return undefined;
    });

    disconnect = jest.fn().mockImplementation(() => {
      this.state = 'disconnected';
      return this;
    });
  }

  return {
    ...actual,
    Room: MockRoom,
  };
});

jest.setTimeout(15000);

describe('LiveKit Camera Switching Test Suite', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockDevicesList = [mockFrontDevice, mockRearDevice];
    mockSwitchActiveDeviceResult = true;
    mockSwitchActiveDeviceError = null;
    mockRestartTrackError = null;
    mockCameraPublication.isEnabled = true;
  });

  // Helper hook consumer
  let hookResult: any;
  function TestLiveKitConsumer() {
    hookResult = useLiveKit();
    return null;
  }

  // 1. Front → rear camera switch
  test('1. switchCamera switches from front to rear camera', async () => {
    let tree: any;
    act(() => {
      tree = ReactTestRenderer.create(<TestLiveKitConsumer />);
    });

    await act(async () => {
      await hookResult.connect('wss://livekit.kashiveda.com', 'test-token', { autoPublish: true });
    });

    expect(hookResult.isFrontCamera).toBe(true);

    let nextFront: boolean = true;
    await act(async () => {
      nextFront = await hookResult.switchCamera();
    });

    expect(nextFront).toBe(false);
    expect(hookResult.isFrontCamera).toBe(false);
    expect(Room.getLocalDevices).toHaveBeenCalledWith('videoinput');
    expect(hookResult.room.switchActiveDevice).toHaveBeenCalledWith(
      'videoinput',
      mockRearDevice.deviceId,
    );

    act(() => {
      tree.unmount();
    });
  });

  // 2. Rear → front camera switch
  test('2. switchCamera switches back from rear to front camera', async () => {
    let tree: any;
    act(() => {
      tree = ReactTestRenderer.create(<TestLiveKitConsumer />);
    });

    await act(async () => {
      await hookResult.connect('wss://livekit.kashiveda.com', 'test-token', { autoPublish: true });
    });

    // Switch to rear
    await act(async () => {
      await hookResult.switchCamera();
    });
    expect(hookResult.isFrontCamera).toBe(false);

    // Switch back to front
    let backToFront: boolean = false;
    await act(async () => {
      backToFront = await hookResult.switchCamera();
    });

    expect(backToFront).toBe(true);
    expect(hookResult.isFrontCamera).toBe(true);
    expect(hookResult.room.switchActiveDevice).toHaveBeenLastCalledWith(
      'videoinput',
      mockFrontDevice.deviceId,
    );

    act(() => {
      tree.unmount();
    });
  });

  // 3. Correct target device selection (labels & facing property)
  test('3. Correct target device selection using facing property and labels', async () => {
    mockDevicesList = [
      { deviceId: 'cam_mic', kind: 'audioinput', label: 'Internal Mic' },
      { deviceId: 'cam_aux', kind: 'videoinput', label: 'Auxiliary Sensor', facing: 'unknown' },
      { deviceId: 'cam_front', kind: 'videoinput', label: 'Front Facing Camera', facing: 'front' },
      { deviceId: 'cam_rear_wide', kind: 'videoinput', label: 'Rear Wide Angle', facing: 'environment' },
    ];

    let tree: any;
    act(() => {
      tree = ReactTestRenderer.create(<TestLiveKitConsumer />);
    });

    await act(async () => {
      await hookResult.connect('wss://livekit.kashiveda.com', 'test-token', { autoPublish: true });
    });

    // Front -> Rear
    await act(async () => {
      await hookResult.switchCamera();
    });

    expect(hookResult.room.switchActiveDevice).toHaveBeenCalledWith('videoinput', 'cam_rear_wide');

    act(() => {
      tree.unmount();
    });
  });

  // 4. Missing target device and facing-mode fallback
  test('4. Missing target device falls back to videoTrack.restartTrack({ facingMode })', async () => {
    mockDevicesList = []; // No devices returned by getLocalDevices

    let tree: any;
    act(() => {
      tree = ReactTestRenderer.create(<TestLiveKitConsumer />);
    });

    await act(async () => {
      await hookResult.connect('wss://livekit.kashiveda.com', 'test-token', { autoPublish: true });
    });

    let result: boolean = true;
    await act(async () => {
      result = await hookResult.switchCamera();
    });

    expect(result).toBe(false);
    expect(hookResult.isFrontCamera).toBe(false);
    expect(mockRestartTrack).toHaveBeenCalledWith({ facingMode: 'environment' });

    act(() => {
      tree.unmount();
    });
  });

  // 5. SDK switchActiveDevice returning failure falls back to restartTrack
  test('5. SDK switch operation returning failure triggers restartTrack fallback', async () => {
    mockSwitchActiveDeviceResult = false; // switchActiveDevice returns false

    let tree: any;
    act(() => {
      tree = ReactTestRenderer.create(<TestLiveKitConsumer />);
    });

    await act(async () => {
      await hookResult.connect('wss://livekit.kashiveda.com', 'test-token', { autoPublish: true });
    });

    let result: boolean = true;
    await act(async () => {
      result = await hookResult.switchCamera();
    });

    expect(result).toBe(false);
    expect(mockRestartTrack).toHaveBeenCalledWith({ facingMode: 'environment' });

    act(() => {
      tree.unmount();
    });
  });

  // 6. SDK switch operation throwing an error
  test('6. SDK switch operation throwing an error is safely caught and preserves state if all fail', async () => {
    mockSwitchActiveDeviceError = new Error('Native camera error');
    mockRestartTrackError = new Error('Restart track failed');

    let tree: any;
    act(() => {
      tree = ReactTestRenderer.create(<TestLiveKitConsumer />);
    });

    await act(async () => {
      await hookResult.connect('wss://livekit.kashiveda.com', 'test-token', { autoPublish: true });
    });

    let result: boolean = false;
    await act(async () => {
      result = await hookResult.switchCamera();
    });

    // Should safely return current state (true) without unhandled crash
    expect(result).toBe(true);
    expect(hookResult.isFrontCamera).toBe(true);

    act(() => {
      tree.unmount();
    });
  });

  // 7. Rapid repeated taps (in-flight concurrency guard)
  test('7. Rapid repeated taps are blocked by in-flight concurrency lock', async () => {
    let resolveSwitch: (val: boolean) => void = () => {};
    const slowSwitchPromise = new Promise<boolean>((resolve) => {
      resolveSwitch = resolve;
    });

    mockSwitchActiveDeviceResult = slowSwitchPromise as any;

    let tree: any;
    act(() => {
      tree = ReactTestRenderer.create(<TestLiveKitConsumer />);
    });

    await act(async () => {
      await hookResult.connect('wss://livekit.kashiveda.com', 'test-token', { autoPublish: true });
    });

    // First call starts asynchronous switch
    let p1: Promise<boolean>;
    let p2: Promise<boolean>;

    act(() => {
      p1 = hookResult.switchCamera();
      // Second call made while first is still in flight
      p2 = hookResult.switchCamera();
    });

    // Second call should return immediately with current state
    const result2 = await p2!;
    expect(result2).toBe(true);

    // Resolve first call
    await act(async () => {
      resolveSwitch(true);
      await p1;
    });

    // First switch completes
    expect(hookResult.isFrontCamera).toBe(false);

    act(() => {
      tree.unmount();
    });
  });

  // 8. No active room or camera publication
  test('8. switchCamera handles disconnected room or disabled camera safely', async () => {
    let tree: any;
    act(() => {
      tree = ReactTestRenderer.create(<TestLiveKitConsumer />);
    });

    // Disconnected state
    let res = await hookResult.switchCamera();
    expect(res).toBe(true);
    expect(hookResult.isFrontCamera).toBe(true);

    // Connect with autoPublish = false (camera disabled)
    await act(async () => {
      await hookResult.connect('wss://livekit.kashiveda.com', 'test-token', { autoPublish: false });
    });

    expect(hookResult.roomState.isCameraEnabled).toBe(false);

    // Calling switchCamera while camera is disabled should safely early return
    await act(async () => {
      res = await hookResult.switchCamera();
    });

    expect(res).toBe(true);
    expect(hookResult.isFrontCamera).toBe(true);
    expect(Room.getLocalDevices).not.toHaveBeenCalled();

    act(() => {
      tree.unmount();
    });
  });

  // 9. Camera switching after reconnection
  test('9. Camera switching resets state on disconnect and operates after reconnect', async () => {
    let tree: any;
    act(() => {
      tree = ReactTestRenderer.create(<TestLiveKitConsumer />);
    });

    await act(async () => {
      await hookResult.connect('wss://livekit.kashiveda.com', 'test-token', { autoPublish: true });
    });

    // Switch to rear
    await act(async () => {
      await hookResult.switchCamera();
    });
    expect(hookResult.isFrontCamera).toBe(false);

    // Disconnect
    act(() => {
      hookResult.disconnect();
    });
    expect(hookResult.isFrontCamera).toBe(true);

    // Reconnect
    await act(async () => {
      await hookResult.connect('wss://livekit.kashiveda.com', 'test-token', { autoPublish: true });
    });

    expect(hookResult.isFrontCamera).toBe(true);

    // Switch to rear again
    await act(async () => {
      await hookResult.switchCamera();
    });
    expect(hookResult.isFrontCamera).toBe(false);

    act(() => {
      tree.unmount();
    });
  });
});
