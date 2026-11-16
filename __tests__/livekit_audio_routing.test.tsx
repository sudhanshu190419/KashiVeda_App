// __tests__/livekit_audio_routing.test.tsx
import React from 'react';
import ReactTestRenderer, { act } from 'react-test-renderer';
import { Platform } from 'react-native';
import { Room } from 'livekit-client';
import { useLiveKit, ControlBar, AudioOutputSelectorModal } from '../src/features/livekit/index.ts';
import { AudioSession, AndroidAudioTypePresets } from '@livekit/react-native';
import InCallManager from 'react-native-incall-manager';

let mockRoomConnectFailure: Error | null = null;

// Mock livekit-client Room methods so tests run reliably in Node/Jest
jest.mock('livekit-client', () => {
  const actual = jest.requireActual('livekit-client');
  class MockRoom extends actual.Room {
    connect = jest.fn().mockImplementation(async () => {
      if (mockRoomConnectFailure) {
        const err = mockRoomConnectFailure;
        mockRoomConnectFailure = null;
        throw err;
      }
      this.localParticipant = {
        sid: 'local-participant-sid',
        identity: 'user-identity',
        isSpeaking: false,
        getTrackPublication: jest.fn(() => undefined),
        enableCameraAndMicrophone: jest.fn().mockResolvedValue(undefined),
        setMicrophoneEnabled: jest.fn().mockResolvedValue(undefined),
        setCameraEnabled: jest.fn().mockResolvedValue(undefined),
      } as any;
      return undefined;
    });
    disconnect = jest.fn().mockImplementation(() => this);
  }
  return {
    ...actual,
    Room: MockRoom,
  };
});

jest.mock('react-native-safe-area-context', () => {
  const actual = jest.requireActual('react-native-safe-area-context');
  return {
    ...actual,
    useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
  };
});

// Mock navigation
const mockNavigation: any = {
  navigate: jest.fn(),
  goBack: jest.fn(),
  setOptions: jest.fn(),
  addListener: jest.fn(() => jest.fn()),
};

const mockRouteParams: any = {
  bookingId: 'booking-test-123',
  roomName: 'sanctum-room-test',
  token: '', // Empty token prevents uncontrolled auto-connect during static render tests
  serverUrl: '',
  pujaName: 'Rudrabhishek Puja',
  panditName: 'Acharya Sharma',
  scheduledStartTime: '2026-11-15T10:00:00Z',
  durationMinutes: 60,
};

jest.mock('@react-navigation/native', () => {
  const actualNav = jest.requireActual('@react-navigation/native');
  return {
    ...actualNav,
    useNavigation: () => mockNavigation,
    useRoute: () => ({ params: mockRouteParams }),
    useIsFocused: () => true,
    useFocusEffect: (cb: any) => {
      cb();
      return () => {};
    },
  };
});

import { CustomerLiveSessionScreen } from '../src/features/booking/screens/CustomerLiveSessionScreen.tsx';
import { PanditLiveSessionScreen } from '../src/features/pandit/screens/PanditLiveSessionScreen.tsx';

jest.setTimeout(20000);

describe('LiveKit Headphone & Audio Routing Test Suite', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (AudioSession.configureAudio as jest.Mock).mockResolvedValue(undefined);
    (AudioSession.startAudioSession as jest.Mock).mockResolvedValue(undefined);
    (AudioSession.stopAudioSession as jest.Mock).mockResolvedValue(undefined);
    (AudioSession.getAudioOutputs as jest.Mock).mockResolvedValue([
      'bluetooth',
      'headset',
      'speaker',
      'earpiece',
    ]);
    (AudioSession.selectAudioOutput as jest.Mock).mockResolvedValue(undefined);
    (AudioSession.showAudioRoutePicker as jest.Mock).mockResolvedValue(undefined);
  });

  // 1. AudioSession starts before LiveKit room connection with correct priority
  test('1. AudioSession configures VoIP priority order (bluetooth > headset > speaker > earpiece) and starts before connect', async () => {
    let hookResult: any;

    const TestComponent = () => {
      hookResult = useLiveKit();
      return null;
    };

    act(() => {
      ReactTestRenderer.create(<TestComponent />);
    });

    await act(async () => {
      await hookResult.connect('wss://livekit.kashiveda.com', 'test-token-valid');
    });

    // Verify AudioSession was configured with natural VoIP priority
    expect(AudioSession.configureAudio).toHaveBeenCalledWith({
      android: {
        preferredOutputList: ['bluetooth', 'headset', 'speaker', 'earpiece'],
        audioTypeOptions: AndroidAudioTypePresets.communication,
      },
      ios: {
        defaultOutput: 'speaker',
      },
    });

    // Verify AudioSession was started
    expect(AudioSession.startAudioSession).toHaveBeenCalledTimes(1);

    // Verify conflicting legacy audio routing calls were NOT made
    expect(InCallManager.start).not.toHaveBeenCalled();
    expect(InCallManager.setForceSpeakerphoneOn).not.toHaveBeenCalled();

    // Verify screen was kept awake for sacred ritual
    expect(InCallManager.setKeepScreenOn).toHaveBeenCalledWith(true);
  });

  // 2. Failed connection triggers audio session cleanup
  test('2. Failed connection triggers safeStopAudioSession and releases screen lock', async () => {
    let hookResult: any;

    const TestComponent = () => {
      hookResult = useLiveKit();
      return null;
    };

    act(() => {
      ReactTestRenderer.create(<TestComponent />);
    });

    // Set simulated connect failure
    mockRoomConnectFailure = new Error('Simulated network failure');

    await act(async () => {
      try {
        await hookResult.connect('wss://livekit.kashiveda.com', 'bad-token');
      } catch {
        // expected rejection
      }
    });

    expect(AudioSession.stopAudioSession).toHaveBeenCalledTimes(1);
    expect(InCallManager.setKeepScreenOn).toHaveBeenCalledWith(false);
    expect(hookResult.roomState.error).toContain('Simulated network failure');
  });

  // 3. Disconnect calls AudioSession.stopAudioSession() and resets state
  test('3. Disconnect calls AudioSession.stopAudioSession() and resets audio state', async () => {
    let hookResult: any;

    const TestComponent = () => {
      hookResult = useLiveKit();
      return null;
    };

    act(() => {
      ReactTestRenderer.create(<TestComponent />);
    });

    await act(async () => {
      await hookResult.connect('wss://livekit.kashiveda.com', 'test-token');
    });

    expect(AudioSession.startAudioSession).toHaveBeenCalledTimes(1);

    await act(async () => {
      hookResult.disconnect();
    });

    expect(AudioSession.stopAudioSession).toHaveBeenCalledTimes(1);
    expect(InCallManager.setKeepScreenOn).toHaveBeenCalledWith(false);
    expect(hookResult.selectedAudioOutput).toBeNull();
    expect(hookResult.audioOutputs).toEqual([]);
  });

  // 4. Cleanup is idempotent (does not call stopAudioSession twice)
  test('4. Cleanup is idempotent when disconnect is followed by unmount', async () => {
    let hookResult: any;

    const TestComponent = () => {
      hookResult = useLiveKit();
      return null;
    };

    let renderer: any;
    act(() => {
      renderer = ReactTestRenderer.create(<TestComponent />);
    });

    await act(async () => {
      await hookResult.connect('wss://livekit.kashiveda.com', 'test-token');
    });

    expect(AudioSession.startAudioSession).toHaveBeenCalledTimes(1);

    // Call disconnect
    await act(async () => {
      hookResult.disconnect();
    });

    expect(AudioSession.stopAudioSession).toHaveBeenCalledTimes(1);

    // Now unmount component
    act(() => {
      renderer.unmount();
    });

    // stopAudioSession must NOT be called a second time
    expect(AudioSession.stopAudioSession).toHaveBeenCalledTimes(1);
  });

  // 5. Audio output selection and cycling on Android
  test('5. cycleAudioOutput cycles through available devices on Android', async () => {
    const originalOS = Platform.OS;
    Platform.OS = 'android';

    let hookResult: any;

    const TestComponent = () => {
      hookResult = useLiveKit();
      return null;
    };

    act(() => {
      ReactTestRenderer.create(<TestComponent />);
    });

    await act(async () => {
      await hookResult.connect('wss://livekit.kashiveda.com', 'test-token');
    });

    // Initial state after connect should be 'bluetooth' (first available)
    expect(hookResult.selectedAudioOutput).toBe('bluetooth');

    // Cycle to next output ('headset')
    let nextOutput: string | null = null;
    await act(async () => {
      nextOutput = await hookResult.cycleAudioOutput();
    });

    expect(nextOutput).toBe('headset');
    expect(AudioSession.selectAudioOutput).toHaveBeenCalledWith('headset');
    expect(hookResult.selectedAudioOutput).toBe('headset');

    // Cycle again ('speaker')
    await act(async () => {
      nextOutput = await hookResult.cycleAudioOutput();
    });

    expect(nextOutput).toBe('speaker');
    expect(AudioSession.selectAudioOutput).toHaveBeenCalledWith('speaker');
    expect(hookResult.selectedAudioOutput).toBe('speaker');

    Platform.OS = originalOS;
  });

  // 6. Audio route picker invocation on iOS
  test('6. cycleAudioOutput triggers native iOS AVRoutePicker on iOS', async () => {
    const originalOS = Platform.OS;
    Platform.OS = 'ios';

    let hookResult: any;

    const TestComponent = () => {
      hookResult = useLiveKit();
      return null;
    };

    act(() => {
      ReactTestRenderer.create(<TestComponent />);
    });

    await act(async () => {
      await hookResult.connect('wss://livekit.kashiveda.com', 'test-token');
    });

    let res: string | null = null;
    await act(async () => {
      res = await hookResult.cycleAudioOutput();
    });

    expect(res).toBe('ios_picker');
    expect(AudioSession.showAudioRoutePicker).toHaveBeenCalledTimes(1);

    Platform.OS = originalOS;
  });

  // 7. ControlBar renders audio output button with correct icon and callback
  test('7. ControlBar renders audio output button and handles press', () => {
    const onSelectAudioOutput = jest.fn();

    let tree: any;
    act(() => {
      tree = ReactTestRenderer.create(
        <ControlBar
          isCameraEnabled={true}
          isMicrophoneEnabled={true}
          selectedAudioOutput="bluetooth"
          onSelectAudioOutput={onSelectAudioOutput}
          onToggleCamera={jest.fn()}
          onToggleMicrophone={jest.fn()}
          onLeave={jest.fn()}
        />,
      );
    });

    const touchables = tree.root.findAllByType(require('react-native').TouchableOpacity);
    const audioBtn = touchables.find((t: any) =>
      t.props.accessibilityLabel?.includes('Audio Output: bluetooth'),
    );

    expect(audioBtn).toBeDefined();

    act(() => {
      audioBtn.props.onPress();
    });

    expect(onSelectAudioOutput).toHaveBeenCalledTimes(1);
  });

  // 8. Customer and Pandit screens both wire selectedAudioOutput to ControlBar
  test('8. Customer and Pandit live session screens use the identical audio architecture', async () => {
    let customerTree: any;
    let panditTree: any;

    await act(async () => {
      customerTree = ReactTestRenderer.create(<CustomerLiveSessionScreen />);
    });

    await act(async () => {
      panditTree = ReactTestRenderer.create(<PanditLiveSessionScreen />);
    });

    const custControlBars = customerTree.root.findAllByType(ControlBar);
    const panditControlBars = panditTree.root.findAllByType(ControlBar);

    expect(custControlBars.length).toBe(1);
    expect(panditControlBars.length).toBe(1);

    // Both pass onSelectAudioOutput callback
    expect(typeof custControlBars[0].props.onSelectAudioOutput).toBe('function');
    expect(typeof panditControlBars[0].props.onSelectAudioOutput).toBe('function');

    act(() => {
      customerTree.unmount();
      panditTree.unmount();
    });
  });

  // 9. Full-screen transitions do not restart audio session
  test('9. Full-screen transitions do not reconnect room or restart AudioSession', async () => {
    let customerTree: any;

    await act(async () => {
      customerTree = ReactTestRenderer.create(<CustomerLiveSessionScreen />);
    });

    const initialStartCalls = (AudioSession.startAudioSession as jest.Mock).mock.calls.length;

    // Toggle full-screen on Customer screen
    const controlBar = customerTree.root.findByType(ControlBar);
    act(() => {
      controlBar.props.onToggleFullScreen();
    });

    // AudioSession.startAudioSession should NOT be called again
    expect((AudioSession.startAudioSession as jest.Mock).mock.calls.length).toBe(initialStartCalls);

    // Exit full-screen
    act(() => {
      controlBar.props.onToggleFullScreen();
    });

    expect((AudioSession.startAudioSession as jest.Mock).mock.calls.length).toBe(initialStartCalls);

    act(() => {
      customerTree.unmount();
    });
  });

  // 10. AudioOutputSelectorModal strictly filters Bluetooth based on hardware availability
  test('10. AudioOutputSelectorModal only displays Bluetooth when hardware is available', () => {
    // Case A: Bluetooth NOT available
    let treeNoBt: any;
    act(() => {
      treeNoBt = ReactTestRenderer.create(
        <AudioOutputSelectorModal
          visible={true}
          onClose={jest.fn()}
          availableOutputs={['speaker', 'earpiece']}
          selectedOutput="speaker"
          onSelectOutput={jest.fn()}
        />,
      );
    });

    const jsonNoBt = JSON.stringify(treeNoBt.toJSON());
    expect(jsonNoBt).not.toContain('Bluetooth');
    expect(jsonNoBt).not.toContain('ब्लूटूथ');
    expect(jsonNoBt).toContain('Speakerphone');

    // Case B: Bluetooth IS available
    let treeWithBt: any;
    act(() => {
      treeWithBt = ReactTestRenderer.create(
        <AudioOutputSelectorModal
          visible={true}
          onClose={jest.fn()}
          availableOutputs={['speaker', 'earpiece', 'bluetooth']}
          selectedOutput="bluetooth"
          onSelectOutput={jest.fn()}
        />,
      );
    });

    const jsonWithBt = JSON.stringify(treeWithBt.toJSON());
    expect(jsonWithBt).toContain('Bluetooth');
    expect(jsonWithBt).toContain('Speakerphone');
  });

  // 11. AudioOutputSelectorModal invokes onSelectOutput when an item is pressed
  test('11. AudioOutputSelectorModal invokes onSelectOutput when option is pressed', () => {
    const onSelectOutput = jest.fn();
    const onClose = jest.fn();

    let tree: any;
    act(() => {
      tree = ReactTestRenderer.create(
        <AudioOutputSelectorModal
          visible={true}
          onClose={onClose}
          availableOutputs={['speaker', 'headset', 'bluetooth']}
          selectedOutput="speaker"
          onSelectOutput={onSelectOutput}
        />,
      );
    });

    const touchables = tree.root.findAllByType(require('react-native').TouchableOpacity);
    // Find the bluetooth button
    const btBtn = touchables.find((t: any) =>
      t.props.accessibilityLabel?.toLowerCase().includes('bluetooth'),
    );
    expect(btBtn).toBeDefined();

    act(() => {
      btBtn.props.onPress();
    });

    expect(onSelectOutput).toHaveBeenCalledWith('bluetooth');
  });

  // 12. useLiveKit refreshAudioOutputs queries AudioSession dynamically
  test('12. useLiveKit refreshAudioOutputs queries AudioSession and updates state', async () => {
    let hookResult: any;
    function TestComponent() {
      hookResult = useLiveKit();
      return null;
    }

    let tree: any;
    act(() => {
      tree = ReactTestRenderer.create(<TestComponent />);
    });

    (AudioSession.getAudioOutputs as jest.Mock).mockResolvedValueOnce(['speaker', 'bluetooth']);

    let refreshedOutputs: string[] = [];
    await act(async () => {
      refreshedOutputs = await hookResult.refreshAudioOutputs();
    });

    expect(AudioSession.getAudioOutputs).toHaveBeenCalled();
    expect(refreshedOutputs).toEqual(['speaker', 'bluetooth']);
    expect(hookResult.audioOutputs).toEqual(['speaker', 'bluetooth']);

    act(() => {
      tree.unmount();
    });
  });

  // 13. Customer and Pandit screens render AudioOutputSelectorModal
  test('13. Customer and Pandit screens include AudioOutputSelectorModal', async () => {
    let customerTree: any;
    let panditTree: any;

    await act(async () => {
      customerTree = ReactTestRenderer.create(<CustomerLiveSessionScreen />);
    });

    await act(async () => {
      panditTree = ReactTestRenderer.create(<PanditLiveSessionScreen />);
    });

    const custModals = customerTree.root.findAllByType(AudioOutputSelectorModal);
    const panditModals = panditTree.root.findAllByType(AudioOutputSelectorModal);

    expect(custModals.length).toBe(1);
    expect(panditModals.length).toBe(1);

    expect(typeof custModals[0].props.onSelectOutput).toBe('function');
    expect(typeof panditModals[0].props.onSelectOutput).toBe('function');

    act(() => {
      customerTree.unmount();
      panditTree.unmount();
    });
  });
});
