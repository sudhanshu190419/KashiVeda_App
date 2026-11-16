/**
 * useAutoHideControls
 *
 * Implements Google Meet-style automatic show/hide controls for Full-Screen Live Sanctum.
 *
 * In Full-Screen mode:
 * - Controls start HIDDEN for an immersive video experience.
 * - Tapping anywhere on the video area toggles control visibility.
 * - If user is inactive for approximately 4 seconds, controls fade out.
 * - Interacting with controls (Mute, Camera, Flip, etc.) resets the 4-second inactivity timer.
 * - Modals/dialogs (e.g. Leave confirmation, Sacred Sankalp) pause the timer so controls don't hide.
 * - Reduced motion accessibility is respected for smooth fade transitions.
 *
 * In Standard (non-full-screen) mode:
 * - Controls remain permanently visible.
 *
 * @module features/livekit/hooks/useAutoHideControls
 */

import { useState, useRef, useEffect, useCallback } from 'react';
import { Animated, AppState, AccessibilityInfo, AppStateStatus } from 'react-native';

export interface UseAutoHideControlsOptions {
  /** Whether the screen is currently in full-screen mode. */
  isFullScreen: boolean;
  /** Inactivity delay before hiding controls in milliseconds (default: 4000). */
  hideDelayMs?: number;
  /** Whether an active modal or confirmation dialog is open (pauses auto-hide). */
  isModalOpen?: boolean;
}

export interface UseAutoHideControlsReturn {
  /** Whether the full-screen control overlays are currently visible. */
  areControlsVisible: boolean;
  /** Animated opacity value (0 to 1) for smooth fading. */
  controlsOpacity: Animated.Value;
  /** Shows controls and starts the auto-hide timer. */
  showControls: () => void;
  /** Hides controls with a subtle fade animation. */
  hideControls: () => void;
  /** Toggles control visibility on video tap. */
  toggleControls: () => void;
  /** Resets the 4-second inactivity countdown on user interaction. */
  resetTimer: () => void;
}

export function useAutoHideControls({
  isFullScreen,
  hideDelayMs = 4000,
  isModalOpen = false,
}: UseAutoHideControlsOptions): UseAutoHideControlsReturn {
  // In full-screen mode, controls start hidden; in standard mode, they are always visible.
  const [areControlsVisible, setAreControlsVisible] = useState(!isFullScreen);
  const controlsOpacity = useRef(new Animated.Value(isFullScreen ? 0 : 1)).current;

  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isMountedRef = useRef(true);
  const isReduceMotionRef = useRef(false);

  // Monitor accessibility reduce-motion preference
  useEffect(() => {
    AccessibilityInfo.isReduceMotionEnabled()
      .then((enabled) => {
        isReduceMotionRef.current = enabled;
      })
      .catch(() => {
        isReduceMotionRef.current = false;
      });

    const subscription = AccessibilityInfo.addEventListener(
      'reduceMotionChanged',
      (enabled) => {
        isReduceMotionRef.current = enabled;
      }
    );

    return () => {
      subscription?.remove();
    };
  }, []);

  const clearTimer = useCallback(() => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const hideControls = useCallback(() => {
    if (!isMountedRef.current || !isFullScreen || isModalOpen) return;
    clearTimer();

    setAreControlsVisible(false);
    const duration = isReduceMotionRef.current ? 0 : 250;
    Animated.timing(controlsOpacity, {
      toValue: 0,
      duration,
      useNativeDriver: true,
    }).start();
  }, [isFullScreen, isModalOpen, clearTimer, controlsOpacity]);

  const startTimer = useCallback(() => {
    clearTimer();
    if (!isFullScreen || isModalOpen) return;

    timerRef.current = setTimeout(() => {
      if (isMountedRef.current) {
        hideControls();
      }
    }, hideDelayMs);
  }, [clearTimer, isFullScreen, isModalOpen, hideDelayMs, hideControls]);

  const showControls = useCallback(() => {
    if (!isMountedRef.current) return;
    clearTimer();

    setAreControlsVisible(true);
    const duration = isReduceMotionRef.current ? 0 : 200;
    Animated.timing(controlsOpacity, {
      toValue: 1,
      duration,
      useNativeDriver: true,
    }).start();

    if (isFullScreen && !isModalOpen) {
      startTimer();
    }
  }, [clearTimer, controlsOpacity, isFullScreen, isModalOpen, startTimer]);

  const toggleControls = useCallback(() => {
    if (!isFullScreen) return;
    if (areControlsVisible) {
      hideControls();
    } else {
      showControls();
    }
  }, [isFullScreen, areControlsVisible, hideControls, showControls]);

  const resetTimer = useCallback(() => {
    if (!isFullScreen || isModalOpen) return;
    if (areControlsVisible) {
      startTimer();
    }
  }, [isFullScreen, isModalOpen, areControlsVisible, startTimer]);

  // Synchronize state when entering / exiting full-screen mode
  useEffect(() => {
    clearTimer();
    if (isFullScreen) {
      // Per spec: entering full-screen mode starts with controls HIDDEN
      setAreControlsVisible(false);
      controlsOpacity.setValue(0);
    } else {
      // Standard mode: controls are always visible
      setAreControlsVisible(true);
      controlsOpacity.setValue(1);
    }
  }, [isFullScreen, clearTimer, controlsOpacity]);

  // Handle active modals: pause timer when open, restart timer when closed if controls visible
  useEffect(() => {
    if (isModalOpen) {
      clearTimer();
    } else if (isFullScreen && areControlsVisible) {
      startTimer();
    }
  }, [isModalOpen, isFullScreen, areControlsVisible, clearTimer, startTimer]);

  // AppState background / foreground handling
  useEffect(() => {
    const handleAppStateChange = (nextState: AppStateStatus) => {
      if (nextState === 'active') {
        if (isFullScreen && areControlsVisible && !isModalOpen) {
          startTimer();
        }
      } else {
        clearTimer();
      }
    };

    const sub = AppState.addEventListener('change', handleAppStateChange);
    return () => {
      sub.remove();
    };
  }, [isFullScreen, areControlsVisible, isModalOpen, startTimer, clearTimer]);

  // Cleanup on unmount
  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      clearTimer();
      controlsOpacity.stopAnimation();
    };
  }, [clearTimer, controlsOpacity]);

  return {
    areControlsVisible,
    controlsOpacity,
    showControls,
    hideControls,
    toggleControls,
    resetTimer,
  };
}
