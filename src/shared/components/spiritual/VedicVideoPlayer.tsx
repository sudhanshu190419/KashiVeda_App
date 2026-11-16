// src/shared/components/spiritual/VedicVideoPlayer.tsx
import React, { useState, useEffect, useCallback, useMemo, useRef } from "react";
import {
  Image,
  Pressable,
  StyleProp,
  StyleSheet,
  TouchableOpacity,
  View,
  ViewStyle,
} from "react-native";
import { useVideoPlayer, VideoView } from "react-native-video";
import { Ionicons, MaterialCommunityIcons } from "../icons/index.ts";
import { VText } from "../foundations/VText.tsx";
import { useTheme } from "../../theme/index.ts";
import { useLanguage } from "../../i18n/index.ts";

export interface VedicVideoItem {
  id?: string;
  title: string;
  titleHi?: string;
  durationLabel?: string;
  durationSeconds?: number;
  posterUrl?: string;
  videoUrl?: string;
  width?: number;
  height?: number;
  aspectRatio?: number;
  orientation?: "portrait" | "landscape" | "square";
}

export interface VedicVideoPlayerProps {
  videos?: VedicVideoItem[];
  panditName?: string;
  panditNameHi?: string;
  style?: StyleProp<ViewStyle>;
  testID?: string;
  selectedVideoId?: string;
  onSelectVideo?: (videoId: string) => void;
}

const formatSeconds = (sec: number): string => {
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${s < 10 ? "0" : ""}${s}`;
};

export const VedicVideoPlayer: React.FC<VedicVideoPlayerProps> = ({
  videos,
  panditName,
  panditNameHi,
  style,
  testID = "vedic-video-player",
  selectedVideoId: externalSelectedVideoId,
  onSelectVideo,
}) => {
  const { colors, spacing, radii, elevation } = useTheme();
  const { language } = useLanguage();
  const isHi = language === "hi";

  // Strict no-mock-data rule: hide if no videos
  if (!videos || videos.length === 0) {
    return null;
  }

  // 1. Authoritative selected video ID
  const [internalSelectedId, setInternalSelectedId] = useState<string>(() => {
    return externalSelectedVideoId || videos[0]?.id || "video-0";
  });

  const activeId = externalSelectedVideoId || internalSelectedId;

  // Authoritative active video (never fallback to first video if a selected video exists)
  const activeVideo = useMemo(() => {
    const found = videos.find((v) => v.id === activeId);
    return found || videos[0];
  }, [videos, activeId]);

  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(activeVideo.durationSeconds || 0);
  const [playerError, setPlayerError] = useState<string | null>(null);

  // Runtime dimensions & orientation detection from player onLoad
  const [videoDimensions, setVideoDimensions] = useState<{
    width: number;
    height: number;
    orientation?: string;
  } | null>(null);

  const fallbackDuration = activeVideo.durationSeconds || 45;
  const activeDuration = duration > 0 ? duration : fallbackDuration;
  const totalDurationLabel = activeVideo.durationLabel || formatSeconds(activeDuration);

  // Native video player powered by react-native-video v7
  const player = useVideoPlayer(activeVideo.videoUrl || "", (p) => {
    p.loop = false;
    p.disableAudioSessionManagement = true;
  });

  // Shared authoritative selection handler
  const selectPanditVideo = useCallback(
    (videoId: string) => {
      if (!videoId) return;
      const targetVideo = videos.find((v) => v.id === videoId);
      if (!targetVideo) return;

      // 1. Update selected video ID
      setInternalSelectedId(targetVideo.id || videoId);
      onSelectVideo?.(targetVideo.id || videoId);

      // 2. Reset playback time, errors, and progress
      setCurrentTime(0);
      setIsPlaying(false);
      setPlayerError(null);
      setDuration(targetVideo.durationSeconds || 0);
      setVideoDimensions(null); // Reset dimensions so prior video ratio is cleared

      // 3. Update main player's source to selected video
      if (player && targetVideo.videoUrl) {
        player.pause();
        if (typeof player.replaceSourceAsync === "function") {
          player.replaceSourceAsync(targetVideo.videoUrl).catch((err: any) => {
            console.warn("[VedicVideoPlayer] replaceSourceAsync failed:", err);
          });
        } else if (typeof (player as any).replace === "function") {
          (player as any).replace(targetVideo.videoUrl);
        }
      }
    },
    [videos, onSelectVideo, player]
  );

  // Sync external selectedVideoId changes
  const prevExternalIdRef = useRef(externalSelectedVideoId);
  useEffect(() => {
    if (
      externalSelectedVideoId &&
      externalSelectedVideoId !== prevExternalIdRef.current &&
      externalSelectedVideoId !== internalSelectedId
    ) {
      prevExternalIdRef.current = externalSelectedVideoId;
      selectPanditVideo(externalSelectedVideoId);
    }
  }, [externalSelectedVideoId, internalSelectedId, selectPanditVideo]);

  useEffect(() => {
    if (!player) return;

    const p = player as any;
    const addListenerFn = (event: string, cb: (...args: any[]) => void) => {
      try {
        if (typeof p.addEventListener === "function") {
          return p.addEventListener(event, cb);
        } else if (typeof p.addListener === "function") {
          return p.addListener(event, cb);
        }
      } catch (err) {
        console.warn(`[VedicVideoPlayer] Failed to subscribe to ${event}:`, err);
      }
      return null;
    };

    // Subscriptions for official react-native-video v7 events
    const progressSub = addListenerFn("onProgress", (payload: { currentTime: number }) => {
      if (typeof payload?.currentTime === "number") {
        setCurrentTime(payload.currentTime);
      }
    });

    const loadSub = addListenerFn("onLoad", (payload: any) => {
      if (payload?.duration && payload.duration > 0) {
        setDuration(payload.duration);
      }
      if (payload?.width && payload?.height) {
        setVideoDimensions({
          width: payload.width,
          height: payload.height,
          orientation: payload.orientation,
        });
      }
    });

    const playbackSub = addListenerFn("onPlaybackStateChange", (payload: { isPlaying: boolean }) => {
      if (typeof payload?.isPlaying === "boolean") {
        setIsPlaying(payload.isPlaying);
      }
    });

    const endSub = addListenerFn("onEnd", () => {
      setIsPlaying(false);
      setCurrentTime(0);
    });

    const errorSub = addListenerFn("onError", (err: any) => {
      console.warn("[VedicVideoPlayer] Video playback error:", err);
      setIsPlaying(false);
      setPlayerError(err?.message || "Playback error");
    });

    return () => {
      progressSub?.remove?.();
      loadSub?.remove?.();
      playbackSub?.remove?.();
      endSub?.remove?.();
      errorSub?.remove?.();
    };
  }, [player]);

  // Adaptive Aspect Ratio Calculation
  const layoutRatio = useMemo(() => {
    // 1. Authoritative dimensions from player onLoad event
    if (videoDimensions && videoDimensions.width > 0 && videoDimensions.height > 0) {
      const { width: w, height: h, orientation: orient } = videoDimensions;
      let effectiveW = w;
      let effectiveH = h;

      // Account for rotation metadata (e.g., upright phone video recorded in landscape container)
      const isRotatedPortrait =
        (orient === "portrait" || orient === "portrait-upside-down") && w > h;
      const isRotatedLandscape =
        (orient === "landscape" || orient === "landscape-left" || orient === "landscape-right") && h > w;

      if (isRotatedPortrait || isRotatedLandscape) {
        effectiveW = h;
        effectiveH = w;
      }

      return effectiveW / effectiveH;
    }

    // 2. Metadata defined on active video item
    if (activeVideo.aspectRatio) return activeVideo.aspectRatio;
    if (activeVideo.orientation === "portrait") return 9 / 16;
    if (activeVideo.orientation === "square") return 1.0;
    if (activeVideo.width && activeVideo.height) {
      return activeVideo.width / activeVideo.height;
    }

    // 3. Fallback: 16:9
    return 16 / 9;
  }, [videoDimensions, activeVideo]);

  const isPortrait = layoutRatio < 0.85;
  const isSquare = layoutRatio >= 0.85 && layoutRatio <= 1.15;

  const dynamicContainerStyle: ViewStyle = useMemo(() => {
    if (isPortrait) {
      return {
        aspectRatio: 9 / 16,
        maxWidth: 270,
        maxHeight: 480,
        alignSelf: "center",
        width: "100%",
      };
    }
    if (isSquare) {
      return {
        aspectRatio: 1,
        maxWidth: 340,
        maxHeight: 340,
        alignSelf: "center",
        width: "100%",
      };
    }
    return {
      aspectRatio: 16 / 9,
      width: "100%",
      alignSelf: "center",
    };
  }, [isPortrait, isSquare]);

  const togglePlay = () => {
    if (!player) return;
    const isCurrentlyPlaying = player.isPlaying ?? (player as any).playing ?? isPlaying;
    if (isCurrentlyPlaying) {
      player.pause();
      setIsPlaying(false);
    } else {
      player.play();
      setIsPlaying(true);
    }
  };

  const progressPct = activeDuration > 0 ? (currentTime / activeDuration) * 100 : 0;
  const activeTitle = isHi ? activeVideo.titleHi || activeVideo.title : activeVideo.title;

  return (
    <View
      style={[
        styles.cardContainer,
        {
          backgroundColor: colors.surfaceCard,
          borderColor: colors.borderDefault,
          borderRadius: radii.lg,
          padding: spacing.md,
        },
        elevation.elevation1,
        style,
      ]}
      testID={testID}
      accessible={true}
      accessibilityRole="none"
      accessibilityLabel={isHi ? `वैदिक मंत्रोच्चार वीडियो, ${activeTitle}` : `Vedic recitation video, ${activeTitle}`}
    >
      {/* Header Row */}
      <View style={styles.headerRow}>
        <VText
          variant="labelLarge"
          color="textPrimary"
          weight="700"
          style={{ textTransform: "uppercase", letterSpacing: 0.8 }}
        >
          {isHi ? "वैदिक मंत्रोच्चार वीडियो" : "Vedic Recitation Video"}
        </VText>
        <View
          style={[
            styles.activeBadge,
            {
              backgroundColor: colors.surfaceSubtle,
              borderColor: colors.borderDefault,
              borderRadius: radii.full,
              paddingHorizontal: spacing.sm,
              paddingVertical: 2,
            },
          ]}
        >
          <VText variant="caption" color="brandPrimary" weight="600" style={{ fontSize: 10 }}>
            {`${activeTitle} • ${totalDurationLabel}`}
          </VText>
        </View>
      </View>

      {/* Main Adaptive Video Player Container */}
      <View
        style={[
          styles.playerContainer,
          dynamicContainerStyle,
          { borderRadius: radii.md, borderColor: colors.borderDefault },
        ]}
      >
        {activeVideo.videoUrl ? (
          <VideoView
            player={player}
            style={styles.nativeVideo}
            resizeMode="contain"
            controls={false}
          />
        ) : activeVideo.posterUrl ? (
          <Image
            source={{ uri: activeVideo.posterUrl }}
            style={styles.posterImage}
            resizeMode="contain"
          />
        ) : (
          <View style={[styles.posterFallback, { backgroundColor: "#1E1B18" }]}>
            <MaterialCommunityIcons name="temple-hindu" size={40} color={colors.brandPrimary} style={{ opacity: 0.4 }} />
          </View>
        )}

        {/* Gradient Scrims */}
        <View style={styles.topScrim} />
        <View style={styles.bottomScrim} />

        {/* Top-Left Pill: Vedic Video Proof */}
        <View style={styles.proofBadge}>
          <Ionicons name="videocam" size={13} color="#FBBF24" style={{ marginRight: 4 }} />
          <VText variant="caption" color="white" weight="700" style={{ fontSize: 10 }}>
            {isHi ? "वैदिक वीडियो प्रमाण" : "Vedic Video Proof"}
          </VText>
        </View>

        {/* Center 48dp Play/Pause Button */}
        <View style={styles.centerButtonWrap}>
          <TouchableOpacity
            testID="vedic-video-play-button"
            activeOpacity={0.85}
            onPress={togglePlay}
            style={[styles.playButton, { backgroundColor: colors.brandPrimary }]}
            accessibilityRole="button"
            accessibilityLabel={isPlaying ? (isHi ? "रोकें" : "Pause") : (isHi ? "चलाएं" : "Play")}
          >
            <Ionicons
              name={isPlaying ? "pause" : "play"}
              size={22}
              color="#FFFFFF"
              style={{ marginLeft: isPlaying ? 0 : 2 }}
            />
          </TouchableOpacity>
        </View>

        {/* Bottom Overlay: Only Clean Recitation Title + Time (Zero Clutter) */}
        <View style={styles.bottomOverlay}>
          <View style={styles.bottomMetaRow}>
            <VText variant="titleSmall" color="white" weight="700" numberOfLines={1} style={{ flex: 1 }}>
              {activeTitle}
            </VText>
            <VText variant="caption" color="white" weight="600" style={{ fontFamily: "monospace", fontSize: 11, marginLeft: 8 }}>
              {`${formatSeconds(currentTime)} / ${totalDurationLabel}`}
            </VText>
          </View>

          {/* Progress Bar Track */}
          <View style={styles.progressTrack}>
            <View style={[styles.progressBar, { width: `${progressPct}%`, backgroundColor: colors.brandPrimary }]} />
          </View>
        </View>
      </View>

      {/* Up to 3 Videos Quick Switcher Strip */}
      {videos.length > 1 ? (
        <View style={[styles.switcherContainer, { borderTopColor: colors.borderDefault }]}>
          <VText variant="caption" color="textMuted" weight="600" style={{ textTransform: "uppercase", fontSize: 10, marginBottom: spacing.xs }}>
            {isHi ? "मंत्र पाठ चुनें" : "Select Recitation Sample"}
          </VText>

          <View style={styles.switcherGrid}>
            {videos.slice(0, 3).map((video, idx) => {
              const videoKey = video.id || `video-${idx}`;
              const isSelected = videoKey === activeVideo.id;
              const title = isHi ? video.titleHi || video.title : video.title;
              const durationLabel = video.durationLabel || (video.durationSeconds ? formatSeconds(video.durationSeconds) : "");

              return (
                <TouchableOpacity
                  key={videoKey}
                  activeOpacity={0.75}
                  onPress={() => selectPanditVideo(videoKey)}
                  style={[
                    styles.videoChip,
                    {
                      backgroundColor: isSelected ? colors.surfaceSubtle : colors.surfaceCard,
                      borderColor: isSelected ? colors.brandPrimary : colors.borderDefault,
                      borderWidth: isSelected ? 1.5 : 1,
                      borderRadius: radii.sm,
                    },
                  ]}
                  accessibilityRole="button"
                  accessibilityState={{ selected: isSelected }}
                  accessibilityLabel={`${idx + 1}. ${title}, ${durationLabel}`}
                >
                  <VText
                    variant="caption"
                    color={isSelected ? "textPrimary" : "textMuted"}
                    weight={isSelected ? "700" : "500"}
                    numberOfLines={1}
                    style={{ fontSize: 11 }}
                  >
                    {`${idx + 1}. ${title}`}
                  </VText>
                  {durationLabel ? (
                    <VText
                      variant="caption"
                      color={isSelected ? "brandPrimary" : "textMuted"}
                      weight="600"
                      style={{ fontSize: 10, marginTop: 2 }}
                    >
                      {durationLabel}
                    </VText>
                  ) : null}
                </TouchableOpacity>
              );
            })}
          </View>
        </View>
      ) : null}
    </View>
  );
};

const styles = StyleSheet.create({
  cardContainer: {
    width: "100%",
    borderWidth: 1,
  },
  headerRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: 10,
  },
  activeBadge: {
    borderWidth: 1,
  },
  playerContainer: {
    width: "100%",
    position: "relative",
    overflow: "hidden",
    backgroundColor: "#1E1B18",
    borderWidth: 1,
  },
  nativeVideo: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: "#000000",
  },
  posterImage: {
    width: "100%",
    height: "100%",
  },
  posterFallback: {
    width: "100%",
    height: "100%",
    alignItems: "center",
    justifyContent: "center",
  },
  topScrim: {
    position: "absolute",
    left: 0,
    right: 0,
    top: 0,
    height: 48,
    backgroundColor: "rgba(0, 0, 0, 0.4)",
  },
  bottomScrim: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    height: 64,
    backgroundColor: "rgba(0, 0, 0, 0.65)",
  },
  proofBadge: {
    position: "absolute",
    top: 10,
    left: 10,
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "rgba(139, 37, 0, 0.88)",
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 9999,
  },
  centerButtonWrap: {
    position: "absolute",
    left: 0,
    right: 0,
    top: 0,
    bottom: 0,
    alignItems: "center",
    justifyContent: "center",
  },
  playButton: {
    width: 48,
    height: 48,
    borderRadius: 24,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1.5,
    borderColor: "rgba(255, 255, 255, 0.35)",
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.35,
    shadowRadius: 6,
    elevation: 4,
  },
  bottomOverlay: {
    position: "absolute",
    left: 12,
    right: 12,
    bottom: 8,
  },
  bottomMetaRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: 6,
  },
  progressTrack: {
    width: "100%",
    height: 3,
    backgroundColor: "rgba(255, 255, 255, 0.3)",
    borderRadius: 2,
    overflow: "hidden",
  },
  progressBar: {
    height: "100%",
    borderRadius: 2,
  },
  switcherContainer: {
    borderTopWidth: 1,
    marginTop: 10,
    paddingTop: 10,
  },
  switcherGrid: {
    flexDirection: "row",
    gap: 6,
  },
  videoChip: {
    flex: 1,
    minHeight: 48,
    paddingHorizontal: 8,
    paddingVertical: 6,
    justifyContent: "center",
  },
});
