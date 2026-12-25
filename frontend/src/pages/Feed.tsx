import { startTransition, useEffect, useMemo, useRef, useState } from "react";
import type { MouseEvent, PointerEvent, VideoHTMLAttributes, WheelEvent } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";

import { apiBaseUrl, apiRequest, apiRequestWithMeta } from "../api/client";
import { formatDurationSeconds, formatPlaybackStatus, formatTimestamp, formatVideoSourceType } from "../i18n";
import { useUiStore, type FeedVideo } from "../store/uiStore";

type FavoriteFolderMeta = {
  id: string;
  name: string;
};

type CategoryMeta = {
  id: string;
  name: string;
  videoCount: number;
};

const feedPageSize = 10;

type FeedVideoDetails = FeedVideo & {
  audioCodec: string | null;
  fps: number | null;
  folderPath: string;
  lastPlayedAt: number | null;
  playCount: number;
  resumePositionSeconds: number;
  thumbnailUrl: string | null;
  videoCodec: string | null;
};

type PlaybackSnapshot = {
  id: string;
  lastPlayedAt: number | null;
  playCount: number;
  resumePositionSeconds: number;
};

type WakeLockSentinelLike = {
  released?: boolean;
  release: () => Promise<void>;
};

type FeedSnackbarState = {
  id: number;
  message: string;
};

type FeedScrubState = {
  deltaSeconds: number;
  positionSeconds: number;
};

const accentClasses = ["ember", "shore", "canopy"] as const;
const playbackRateOptions = [0.5, 0.75, 1, 1.25, 1.5, 2] as const;
const stageTransitionDurationMs = 220;

type StageDirection = "next" | "prev" | "snap" | null;
type StageRole = "prev" | "current" | "next";
type GestureAxis = "horizontal" | "undecided" | "vertical";

function formatDuration(durationSeconds: number | null | undefined): string | null {
  if (!durationSeconds || durationSeconds <= 0) {
    return null;
  }

  const roundedSeconds = Math.round(durationSeconds);
  const minutes = Math.floor(roundedSeconds / 60);
  const seconds = roundedSeconds % 60;

  return minutes > 0 ? `${minutes}:${seconds.toString().padStart(2, "0")}` : `${seconds}秒`;
}

function formatPlaybackTime(durationSeconds: number | null | undefined): string {
  if (!durationSeconds || durationSeconds <= 0) {
    return "0:00";
  }

  const roundedSeconds = Math.max(Math.round(durationSeconds), 0);
  const hours = Math.floor(roundedSeconds / 3600);
  const minutes = Math.floor((roundedSeconds % 3600) / 60);
  const seconds = roundedSeconds % 60;

  if (hours > 0) {
    return `${hours}:${minutes.toString().padStart(2, "0")}:${seconds.toString().padStart(2, "0")}`;
  }

  return `${minutes}:${seconds.toString().padStart(2, "0")}`;
}

function formatFileSize(sourceSize: number): string {
  if (sourceSize >= 1024 * 1024 * 1024) {
    return `${(sourceSize / 1024 / 1024 / 1024).toFixed(1)} GB`;
  }

  return `${Math.max(sourceSize / 1024 / 1024, 0.1).toFixed(1)} MB`;
}

function formatPlaybackRate(playbackRate: number): string {
  return `${Number.isInteger(playbackRate) ? playbackRate.toFixed(0) : playbackRate}x`;
}

function ActionIcon({ name }: { name: "bookmark" | "favorite" | "favoriteFilled" | "info" | "mute" | "sound" | "speed" }) {
  switch (name) {
    case "bookmark":
      return (
        <svg aria-hidden="true" className="feed-side-action__icon" viewBox="0 0 24 24">
          <path
            d="M6.5 3.5h11A1.5 1.5 0 0 1 19 5v15.6a.9.9 0 0 1-1.42.74L12 17.2l-5.58 4.14A.9.9 0 0 1 5 20.6V5a1.5 1.5 0 0 1 1.5-1.5Zm.5 2v13.35l5-3.71 5 3.71V5.5H7Z"
            fill="currentColor"
          />
        </svg>
      );
    case "favorite":
      return (
        <svg aria-hidden="true" className="feed-side-action__icon" viewBox="0 0 24 24">
          <path
            d="M12 20.35 4.98 13.6A4.75 4.75 0 0 1 11.7 6.9L12 7.2l.3-.3A4.75 4.75 0 1 1 19.02 13.6L12 20.35Z"
            fill="none"
            stroke="currentColor"
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeWidth="1.8"
          />
        </svg>
      );
    case "favoriteFilled":
      return (
        <svg aria-hidden="true" className="feed-side-action__icon" viewBox="0 0 24 24">
          <path
            d="M12 20.7 4.93 13.9a4.93 4.93 0 0 1 6.97-6.97L12 7.03l.1-.1a4.93 4.93 0 1 1 6.97 6.97L12 20.7Z"
            fill="currentColor"
          />
        </svg>
      );
    case "info":
      return (
        <svg aria-hidden="true" className="feed-side-action__icon" viewBox="0 0 24 24">
          <path
            d="M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17Zm0 4a1.15 1.15 0 1 1 0 2.3 1.15 1.15 0 0 1 0-2.3Zm1.25 9h-2.5v-1.5h.5v-3h-.5v-1.5h2V15h.5v1.5Z"
            fill="currentColor"
          />
        </svg>
      );
    case "mute":
      return (
        <svg aria-hidden="true" className="feed-side-action__icon" viewBox="0 0 24 24">
          <path
            d="M10.7 6.2 7.62 9.5H4.5v5h3.12l3.08 3.3c.63.67 1.8.23 1.8-.7V6.9c0-.93-1.17-1.37-1.8-.7ZM15.64 9.78l1.58 1.57 1.56-1.57 1.06 1.06-1.56 1.56 1.56 1.58-1.06 1.06-1.56-1.58-1.58 1.58-1.06-1.06 1.58-1.58-1.58-1.56 1.06-1.06Z"
            fill="currentColor"
          />
        </svg>
      );
    case "sound":
      return (
        <svg aria-hidden="true" className="feed-side-action__icon" viewBox="0 0 24 24">
          <path
            d="M10.7 6.2 7.62 9.5H4.5v5h3.12l3.08 3.3c.63.67 1.8.23 1.8-.7V6.9c0-.93-1.17-1.37-1.8-.7Zm5.54 1.95a1 1 0 0 1 1.41 0 6 6 0 0 1 0 8.48 1 1 0 0 1-1.41-1.42 4 4 0 0 0 0-5.64 1 1 0 0 1 0-1.42Zm-2.12 2.12a1 1 0 0 1 1.42 0 3 3 0 0 1 0 4.24 1 1 0 1 1-1.42-1.42 1 1 0 0 0 0-1.4 1 1 0 0 1 0-1.42Z"
            fill="currentColor"
          />
        </svg>
      );
    case "speed":
      return (
        <svg aria-hidden="true" className="feed-side-action__icon" viewBox="0 0 24 24">
          <path
            d="m4.75 6.4 6.2 5.1-6.2 5.1V6.4Zm7.1 0 6.2 5.1-6.2 5.1V6.4Z"
            fill="currentColor"
          />
        </svg>
      );
  }
}

function PlayIcon() {
  return (
    <svg aria-hidden="true" className="feed-screen__pause-icon" viewBox="0 0 24 24">
      <path d="M8.35 6.7c0-.82.9-1.32 1.6-.88l7.18 4.62a1.05 1.05 0 0 1 0 1.76l-7.18 4.62c-.7.45-1.6-.05-1.6-.88V6.7Z" fill="currentColor" />
    </svg>
  );
}

function LoadingIcon() {
  return (
    <svg aria-hidden="true" className="feed-screen__loading-icon" viewBox="0 0 24 24">
      <circle cx="12" cy="12" r="8.25" fill="none" opacity="0.22" stroke="currentColor" strokeWidth="2.2" />
      <path
        d="M12 3.75A8.25 8.25 0 0 1 20.25 12"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeWidth="2.2"
      />
    </svg>
  );
}

function FeedStageCard({
  accent,
  clip,
  isActive,
  isMuted,
  shouldLoop,
  playbackRate,
  preloadMode,
  videoProps,
  videoRef
}: {
  accent: (typeof accentClasses)[number];
  clip: FeedVideo;
  isActive: boolean;
  isMuted: boolean;
  shouldLoop: boolean;
  playbackRate: number;
  preloadMode: "auto" | "metadata" | "none";
  videoProps?: VideoHTMLAttributes<HTMLVideoElement>;
  videoRef?: (node: HTMLVideoElement | null) => void;
}) {
  const videoElementRef = useRef<HTMLVideoElement | null>(null);

  useEffect(() => {
    const videoElement = videoElementRef.current;

    if (!videoElement) {
      return;
    }

    if (!isActive) {
      if (!videoElement.paused) {
        videoElement.pause();
      }

      return;
    }

    if (videoElement.paused) {
      void videoElement.play().catch(() => undefined);
    }
  }, [clip.id, isActive]);

  useEffect(() => {
    const videoElement = videoElementRef.current;

    if (!videoElement) {
      return;
    }

    videoElement.defaultPlaybackRate = playbackRate;
    videoElement.playbackRate = playbackRate;
  }, [playbackRate]);

  return (
    <article aria-hidden={!isActive} className={`feed-stage-card feed-stage-card--${accent}`}>
      <video
        autoPlay={isActive}
        className="feed-stage-card__video"
        data-clip-id={clip.id}
        loop={isActive && shouldLoop}
        muted={isActive ? isMuted : true}
        playsInline
        poster={clip.thumbnailSmUrl ?? undefined}
        preload={preloadMode}
        ref={(node) => {
          videoElementRef.current = node;
          videoRef?.(node);
        }}
        src={clip.streamUrl}
        {...videoProps}
      />
      <div className="feed-stage-card__veil" />
    </article>
  );
}

export function FeedPage() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const activeFeedIndex = useUiStore((state) => state.activeFeedIndex);
  const feedControlsVisible = useUiStore((state) => state.feedControlsVisible);
  const feedSnapshot = useUiStore((state) => state.feedSnapshot);
  const feedSnapshotFilter = useUiStore((state) => state.feedFilter);
  const feedSnapshotHasMore = useUiStore((state) => state.feedSnapshotHasMore);
  const feedSnapshotNextCursor = useUiStore((state) => state.feedSnapshotNextCursor);
  const favoriteIds = useUiStore((state) => state.favoriteIds);
  const lastActiveVideoId = useUiStore((state) => state.lastActiveVideoId);
  const isMuted = useUiStore((state) => state.isMuted);
  const playbackCompletionMode = useUiStore((state) => state.playbackCompletionMode);
  const playbackRate = useUiStore((state) => state.playbackRate);
  const preferencesLoaded = useUiStore((state) => state.preferencesLoaded);
  const resumePositionByVideoId = useUiStore((state) => state.resumePositionByVideoId);
  const setMuted = useUiStore((state) => state.setMuted);
  const setFeedControlsVisible = useUiStore((state) => state.setFeedControlsVisible);
  const setFeedSnapshot = useUiStore((state) => state.setFeedSnapshot);
  const setActiveFeedIndex = useUiStore((state) => state.setActiveFeedIndex);
  const setLastActiveVideoId = useUiStore((state) => state.setLastActiveVideoId);
  const setPlaybackRate = useUiStore((state) => state.setPlaybackRate);
  const setResumePositionForVideo = useUiStore((state) => state.setResumePositionForVideo);
  const soundOnOpen = useUiStore((state) => state.soundOnOpen);
  const toggleFavoriteId = useUiStore((state) => state.toggleFavoriteId);
  const toggleMute = useUiStore((state) => state.toggleMute);
  const feedFilter = searchParams.get("filter") ?? "all";
  const feedFilterMatchesSnapshot = feedSnapshotFilter === feedFilter;
  const [clips, setClips] = useState<FeedVideo[]>(feedFilterMatchesSnapshot ? feedSnapshot : []);
  const [hasMore, setHasMore] = useState(feedFilterMatchesSnapshot ? feedSnapshotHasMore : false);
  const [nextCursor, setNextCursor] = useState<number | null>(
    feedFilterMatchesSnapshot ? feedSnapshotNextCursor : null
  );
  const [loading, setLoading] = useState(!(feedFilterMatchesSnapshot && feedSnapshot.length > 0));
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [favoriteFolders, setFavoriteFolders] = useState<FavoriteFolderMeta[]>([]);
  const [categories, setCategories] = useState<CategoryMeta[]>([]);
  const [showFolderSheet, setShowFolderSheet] = useState(false);
  const [activeClipDetails, setActiveClipDetails] = useState<FeedVideoDetails | null>(null);
  const [isActiveVideoLoading, setIsActiveVideoLoading] = useState(false);
  const [isActiveVideoPaused, setIsActiveVideoPaused] = useState(false);
  const [isPauseHudVisible, setIsPauseHudVisible] = useState(false);
  const [isPauseHudLeaving, setIsPauseHudLeaving] = useState(false);
  const [currentPlaybackSeconds, setCurrentPlaybackSeconds] = useState(0);
  const [snackbar, setSnackbar] = useState<FeedSnackbarState | null>(null);
  const [scrubState, setScrubState] = useState<FeedScrubState | null>(null);
  const [dragOffsetY, setDragOffsetY] = useState(0);
  const [showPlaybackRateMenu, setShowPlaybackRateMenu] = useState(false);
  const [showInfoCard, setShowInfoCard] = useState(false);
  const [stageTransition, setStageTransition] = useState<StageDirection>(null);
  const requestedVideoId = searchParams.get("video");
  const pointerStartXRef = useRef<number | null>(null);
  const pointerStartYRef = useRef<number | null>(null);
  const activePointerIdRef = useRef<number | null>(null);
  const gestureAxisRef = useRef<GestureAxis>("undecided");
  const lastGestureAtRef = useRef(0);
  const transitionTimerRef = useRef<number | null>(null);
  const controlsHideTimerRef = useRef<number | null>(null);
  const nextClipWarmTimerRef = useRef<number | null>(null);
  const playbackRateCorrectionTimerRef = useRef<number | null>(null);
  const loadingOverlayTimerRef = useRef<number | null>(null);
  const pauseHudTimerRef = useRef<number | null>(null);
  const snackbarTimerRef = useRef<number | null>(null);
  const activeVideoRef = useRef<HTMLVideoElement | null>(null);
  const stageVideoRefs = useRef<Record<StageRole, HTMLVideoElement | null>>({
    prev: null,
    current: null,
    next: null
  });
  const playStartedForVideoIdRef = useRef<string | null>(null);
  const endingVideoIdRef = useRef<string | null>(null);
  const handledRequestedVideoIdRef = useRef<string | null>(null);
  const restoredLastActiveVideoIdRef = useRef<string | null>(null);
  const progressReportedAtSecondRef = useRef<number>(0);
  const resumeAppliedForVideoIdRef = useRef<string | null>(null);
  const scrubStartTimeRef = useRef(0);
  const scrubWasPlayingRef = useRef(false);
  const suppressViewportClickRef = useRef(false);
  const wakeLockRef = useRef<WakeLockSentinelLike | null>(null);
  const warmedClipIdsRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    setMuted(!soundOnOpen);
  }, [setMuted, soundOnOpen]);

  useEffect(() => {
    let cancelled = false;

    async function loadInitialFeed() {
      if (feedFilterMatchesSnapshot && feedSnapshot.length > 0) {
        setClips(feedSnapshot);
        setHasMore(feedSnapshotHasMore);
        setNextCursor(feedSnapshotNextCursor);
        setLoading(false);
        return;
      }

      setLoading(true);
      setClips([]);
      setActiveFeedIndex(0);

      try {
        const { data, meta } = await apiRequestWithMeta<FeedVideo[]>(
          `/videos/feed?filter=${encodeURIComponent(feedFilter)}&limit=${feedPageSize}`
        );

        if (cancelled) {
          return;
        }

        setClips(data);
        setHasMore(meta?.hasMore === true);
        setNextCursor(typeof meta?.nextCursor === "number" ? meta.nextCursor : null);
        setError(null);
      } catch (loadError) {
        if (!cancelled) {
          setError(loadError instanceof Error ? loadError.message : "加载视频失败，请稍后重试。");
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    }

    void loadInitialFeed();

    return () => {
      cancelled = true;
    };
    // feedSnapshot* 只在挂载时作为缓存使用，避免加载后被覆盖。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [feedFilter, setActiveFeedIndex]);

  useEffect(() => {
    if (loading) {
      return;
    }

    setFeedSnapshot({
      filter: feedFilter,
      hasMore,
      nextCursor,
      videos: clips
    });
  }, [clips, feedFilter, hasMore, loading, nextCursor, setFeedSnapshot]);

  useEffect(() => {
    let cancelled = false;

    async function loadFeedSideData() {
      try {
        const [folderList, categoryList] = await Promise.all([
          apiRequest<FavoriteFolderMeta[]>("/favorite-folders"),
          apiRequest<CategoryMeta[]>("/categories")
        ]);

        if (!cancelled) {
          setFavoriteFolders(folderList);
          setCategories(categoryList);
        }
      } catch {
        if (!cancelled) {
          setFavoriteFolders([]);
          setCategories([]);
        }
      }
    }

    void loadFeedSideData();

    return () => {
      cancelled = true;
    };
  }, []);

  const normalizedFeedIndex = useMemo(() => {
    if (clips.length === 0) {
      return 0;
    }

    return ((activeFeedIndex % clips.length) + clips.length) % clips.length;
  }, [activeFeedIndex, clips.length]);

  const activeClip = clips[normalizedFeedIndex] ?? null;
  const activeClipIsFavorite = activeClip ? favoriteIds.includes(activeClip.id) : false;
  const activeAccent = accentClasses[normalizedFeedIndex % accentClasses.length]!;
  const activeDurationSeconds =
    (activeVideoRef.current && Number.isFinite(activeVideoRef.current.duration) ? activeVideoRef.current.duration : null) ??
    activeClipDetails?.durationSeconds ??
    activeClip?.durationSeconds ??
    null;
  const activeSessionResumeSeconds = activeClip ? (resumePositionByVideoId[activeClip.id] ?? 0) : 0;
  const previousClip = clips.length > 1 ? clips[(normalizedFeedIndex - 1 + clips.length) % clips.length] ?? null : activeClip;
  const nextClip = clips.length > 1 ? clips[(normalizedFeedIndex + 1) % clips.length] ?? null : activeClip;

  useEffect(() => {
    if (!hasMore || isLoadingMore || loading || clips.length === 0) {
      return;
    }

    if (normalizedFeedIndex >= clips.length - 3) {
      void loadMoreClips();
    }
    // loadMoreClips 为闭包内最新定义，依赖项已覆盖其使用的状态。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clips.length, hasMore, isLoadingMore, loading, normalizedFeedIndex]);

  useEffect(() => {
    if (!requestedVideoId || clips.length === 0 || handledRequestedVideoIdRef.current === requestedVideoId) {
      return;
    }

    if (restoredLastActiveVideoIdRef.current === null) {
      restoredLastActiveVideoIdRef.current = "__requested__";
    }

    const targetVideoIndex = clips.findIndex((video) => video.id === requestedVideoId);

    if (targetVideoIndex >= 0 && targetVideoIndex !== normalizedFeedIndex) {
      setActiveFeedIndex(targetVideoIndex);
    }

    handledRequestedVideoIdRef.current = requestedVideoId;
    navigate(feedFilter === "all" ? "/feed" : `/feed?filter=${encodeURIComponent(feedFilter)}`, { replace: true });
  }, [clips, feedFilter, navigate, normalizedFeedIndex, requestedVideoId, setActiveFeedIndex]);

  useEffect(() => {
    if (!requestedVideoId) {
      handledRequestedVideoIdRef.current = null;
    }
  }, [requestedVideoId]);

  useEffect(() => {
    if (!preferencesLoaded || clips.length === 0 || requestedVideoId || restoredLastActiveVideoIdRef.current !== null) {
      return;
    }

    restoredLastActiveVideoIdRef.current = lastActiveVideoId ?? "__empty__";

    if (!lastActiveVideoId) {
      return;
    }

    const targetVideoIndex = clips.findIndex((video) => video.id === lastActiveVideoId);

    if (targetVideoIndex >= 0 && targetVideoIndex !== normalizedFeedIndex) {
      setActiveFeedIndex(targetVideoIndex);
    }
  }, [clips, lastActiveVideoId, normalizedFeedIndex, preferencesLoaded, requestedVideoId, setActiveFeedIndex]);

  useEffect(() => {
    if (!activeClip) {
      return;
    }

    setLastActiveVideoId(activeClip.id);
  }, [activeClip?.id, setLastActiveVideoId]);

  const stageCards = activeClip
    ? [
        {
          accent: accentClasses[(normalizedFeedIndex - 1 + accentClasses.length) % accentClasses.length]!,
          clip: previousClip ?? activeClip,
          isActive: false,
          key: clips.length >= 3 ? (previousClip ?? activeClip).id : `prev-${previousClip?.id ?? activeClip.id}`,
          preloadMode: "metadata" as const,
          role: "prev" as const
        },
        {
          accent: activeAccent,
          clip: activeClip,
          isActive: true,
          key: clips.length >= 3 ? activeClip.id : `current-${activeClip.id}`,
          preloadMode: "auto" as const,
          role: "current" as const
        },
        {
          accent: accentClasses[(normalizedFeedIndex + 1) % accentClasses.length]!,
          clip: nextClip ?? activeClip,
          isActive: false,
          key: clips.length >= 3 ? (nextClip ?? activeClip).id : `next-${nextClip?.id ?? activeClip.id}`,
          preloadMode: "metadata" as const,
          role: "next" as const
        }
      ]
    : [];

  useEffect(() => {
    if (!activeClip) {
      setActiveClipDetails(null);
      return;
    }

    const activeClipId = activeClip.id;
    let cancelled = false;

    async function loadDetails() {
      try {
        const details = await apiRequest<FeedVideoDetails>(`/videos/${activeClipId}`);

        if (!cancelled) {
          setActiveClipDetails(details);
        }
      } catch {
        if (!cancelled) {
          setActiveClipDetails(null);
        }
      }
    }

    playStartedForVideoIdRef.current = null;
    endingVideoIdRef.current = null;
    progressReportedAtSecondRef.current = 0;
    resumeAppliedForVideoIdRef.current = null;
    clearNextClipWarmTimer();
    clearPlaybackRateCorrectionTimer();
    setShowPlaybackRateMenu(false);
    setIsActiveVideoLoading(true);
    setIsActiveVideoPaused(false);
    setCurrentPlaybackSeconds(0);
    setFeedControlsVisible(true);

    void loadDetails();

    return () => {
      cancelled = true;
    };
  }, [activeClip?.id]);

  function canAdvanceGesture() {
    const now = Date.now();

    if (stageTransition) {
      return false;
    }

    if (now - lastGestureAtRef.current < 360) {
      return false;
    }

    lastGestureAtRef.current = now;
    return true;
  }

  async function loadMoreClips() {
    if (isLoadingMore || nextCursor === null || loading) {
      return;
    }

    setIsLoadingMore(true);

    try {
      const { data, meta } = await apiRequestWithMeta<FeedVideo[]>(
        `/videos/feed?filter=${encodeURIComponent(feedFilter)}&limit=${feedPageSize}&cursor=${nextCursor}`
      );

      setClips((current) => {
        const existingIds = new Set(current.map((clip) => clip.id));
        const freshClips = data.filter((clip) => !existingIds.has(clip.id));
        return freshClips.length > 0 ? [...current, ...freshClips] : current;
      });
      setHasMore(meta?.hasMore === true);
      setNextCursor(typeof meta?.nextCursor === "number" ? meta.nextCursor : null);
    } catch {
      // 保留现有列表，下一次滑动会重试。
    } finally {
      setIsLoadingMore(false);
    }
  }

  function updateClipInList(videoId: string, patch: Partial<FeedVideo>) {
    setClips((current) => current.map((clip) => (clip.id === videoId ? { ...clip, ...patch } : clip)));
  }

  function jumpToClip(index: number) {
    if (clips.length === 0) {
      return;
    }

    const nextIndex = hasMore
      ? Math.max(0, Math.min(index, clips.length - 1))
      : ((index % clips.length) + clips.length) % clips.length;

    startTransition(() => {
      setActiveFeedIndex(nextIndex);
    });
  }

  function clearPendingTransition() {
    if (transitionTimerRef.current !== null) {
      window.clearTimeout(transitionTimerRef.current);
      transitionTimerRef.current = null;
    }
  }

  function clearControlsHideTimer() {
    if (controlsHideTimerRef.current !== null) {
      window.clearTimeout(controlsHideTimerRef.current);
      controlsHideTimerRef.current = null;
    }
  }

  function clearNextClipWarmTimer() {
    if (nextClipWarmTimerRef.current !== null) {
      window.clearTimeout(nextClipWarmTimerRef.current);
      nextClipWarmTimerRef.current = null;
    }
  }

  function clearSnackbarTimer() {
    if (snackbarTimerRef.current !== null) {
      window.clearTimeout(snackbarTimerRef.current);
      snackbarTimerRef.current = null;
    }
  }

  function clearPlaybackRateCorrectionTimer() {
    if (playbackRateCorrectionTimerRef.current !== null) {
      window.clearTimeout(playbackRateCorrectionTimerRef.current);
      playbackRateCorrectionTimerRef.current = null;
    }
  }

  function clearLoadingOverlayTimer() {
    if (loadingOverlayTimerRef.current !== null) {
      window.clearTimeout(loadingOverlayTimerRef.current);
      loadingOverlayTimerRef.current = null;
    }
  }

  function clearPauseHudTimer() {
    if (pauseHudTimerRef.current !== null) {
      window.clearTimeout(pauseHudTimerRef.current);
      pauseHudTimerRef.current = null;
    }
  }

  function scheduleControlsHide() {
    clearControlsHideTimer();

    if (showInfoCard || showPlaybackRateMenu || !activeVideoRef.current || activeVideoRef.current.paused) {
      return;
    }

    controlsHideTimerRef.current = window.setTimeout(() => {
      setFeedControlsVisible(false);
      controlsHideTimerRef.current = null;
    }, 5000);
  }

  function showControlsTemporarily() {
    setFeedControlsVisible(true);
    scheduleControlsHide();
  }

  useEffect(() => {
    if (showInfoCard || showPlaybackRateMenu) {
      clearControlsHideTimer();
      setFeedControlsVisible(true);
      return;
    }

    if (activeVideoRef.current && !activeVideoRef.current.paused) {
      scheduleControlsHide();
    }
  }, [showInfoCard, showPlaybackRateMenu]);

  function showSnackbar(message: string) {
    clearSnackbarTimer();
    setSnackbar({
      id: Date.now(),
      message
    });

    snackbarTimerRef.current = window.setTimeout(() => {
      setSnackbar(null);
      snackbarTimerRef.current = null;
    }, 1800);
  }

  function persistProgressForVideo(videoId: string, positionSeconds: number, completed = false) {
    return apiRequest<PlaybackSnapshot>(`/videos/${videoId}/progress`, {
      method: "POST",
      body: JSON.stringify({
        completed,
        positionSeconds
      })
    })
      .then((snapshot) => {
        setActiveClipDetails((current) =>
          current && current.id === snapshot.id
            ? {
                ...current,
                lastPlayedAt: snapshot.lastPlayedAt,
                playCount: snapshot.playCount,
                resumePositionSeconds: snapshot.resumePositionSeconds
              }
            : current
        );
      })
      .catch(() => undefined);
  }

  function persistProgressDuringPageHide(videoId: string, positionSeconds: number) {
    try {
      const payload = JSON.stringify({
        completed: false,
        positionSeconds
      });

      const blob = new Blob([payload], { type: "application/json" });

      if (navigator.sendBeacon?.(`${apiBaseUrl}/videos/${videoId}/progress`, blob)) {
        return;
      }

      void fetch(`${apiBaseUrl}/videos/${videoId}/progress`, {
        method: "POST",
        body: payload,
        credentials: "include",
        headers: {
          "Content-Type": "application/json"
        },
        keepalive: true
      }).catch(() => undefined);
    } catch {
      // Ignore unload persistence failures.
    }
  }

  function warmNextClip(upcomingClipId: string) {
    const nextVideoElement = stageVideoRefs.current.next;

    if (!nextVideoElement || nextVideoElement.dataset.clipId !== upcomingClipId) {
      return;
    }

    if (
      warmedClipIdsRef.current.has(upcomingClipId) &&
      nextVideoElement.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA
    ) {
      return;
    }

    warmedClipIdsRef.current.add(upcomingClipId);
    nextVideoElement.preload = "auto";
    nextVideoElement.load();
  }

  function scheduleNextClipWarm() {
    clearNextClipWarmTimer();

    if (!nextClip || nextClip.id === activeClip?.id) {
      return;
    }

    nextClipWarmTimerRef.current = window.setTimeout(() => {
      warmNextClip(nextClip.id);
      nextClipWarmTimerRef.current = null;
    }, 700);
  }

  function finishStageTransition(direction: Exclude<StageDirection, null>) {
    clearPendingTransition();
    setStageTransition(direction);

    transitionTimerRef.current = window.setTimeout(() => {
      if (direction === "next") {
        jumpToClip(normalizedFeedIndex + 1);
      }

      if (direction === "prev") {
        jumpToClip(normalizedFeedIndex - 1);
      }

      setDragOffsetY(0);
      setStageTransition(null);
      transitionTimerRef.current = null;
    }, stageTransitionDurationMs);
  }

  function goToNextClip() {
    if (clips.length < 2 || !canAdvanceGesture()) {
      return;
    }

    finishStageTransition("next");
  }

  function goToPreviousClip() {
    if (clips.length < 2 || !canAdvanceGesture()) {
      return;
    }

    finishStageTransition("prev");
  }

  function handlePointerDown(event: PointerEvent<HTMLElement>) {
    const target = event.target;

    if (stageTransition) {
      return;
    }

    if (target instanceof Element && target.closest("button, a, input, textarea, select, label, .feed-panel, .feed-side-action__sheet")) {
      return;
    }

    suppressViewportClickRef.current = false;
    activePointerIdRef.current = event.pointerId;
    pointerStartXRef.current = event.clientX;
    pointerStartYRef.current = event.clientY;
    gestureAxisRef.current = "undecided";
    setDragOffsetY(0);
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function handlePointerMove(event: PointerEvent<HTMLElement>) {
    if (
      activePointerIdRef.current !== event.pointerId ||
      pointerStartYRef.current === null ||
      pointerStartXRef.current === null
    ) {
      return;
    }

    const deltaX = event.clientX - pointerStartXRef.current;
    const deltaY = event.clientY - pointerStartYRef.current;
    const absDeltaX = Math.abs(deltaX);
    const absDeltaY = Math.abs(deltaY);

    if (gestureAxisRef.current === "undecided") {
      if (Math.max(absDeltaX, absDeltaY) < 12) {
        return;
      }

      const canScrub =
        !!activeVideoRef.current &&
        Number.isFinite(activeVideoRef.current.duration) &&
        activeVideoRef.current.duration > 0 &&
        absDeltaX > absDeltaY * 1.08;

      gestureAxisRef.current = canScrub ? "horizontal" : "vertical";
      suppressViewportClickRef.current = true;

      if (gestureAxisRef.current === "horizontal" && activeVideoRef.current) {
        scrubStartTimeRef.current = activeVideoRef.current.currentTime;
        scrubWasPlayingRef.current = !activeVideoRef.current.paused;

        if (scrubWasPlayingRef.current) {
          activeVideoRef.current.pause();
        }

        clearControlsHideTimer();
        clearNextClipWarmTimer();
        setFeedControlsVisible(true);
      }
    }

    if (gestureAxisRef.current === "horizontal") {
      if (!activeVideoRef.current || !Number.isFinite(activeVideoRef.current.duration) || activeVideoRef.current.duration <= 0) {
        return;
      }

      const viewportWidth = Math.max(event.currentTarget.clientWidth, 1);
      const duration = activeVideoRef.current.duration;
      const nextPositionSeconds = Math.max(
        0,
        Math.min(duration, scrubStartTimeRef.current + (deltaX / viewportWidth) * duration)
      );

      activeVideoRef.current.currentTime = nextPositionSeconds;
      progressReportedAtSecondRef.current = Math.floor(nextPositionSeconds);
      setScrubState({
        deltaSeconds: nextPositionSeconds - scrubStartTimeRef.current,
        positionSeconds: nextPositionSeconds
      });
      return;
    }

    const maxOffset = Math.min(window.innerHeight * 0.32, 220);
    const clampedOffset = Math.max(Math.min(deltaY, maxOffset), -maxOffset);

    if (Math.abs(clampedOffset) > 12) {
      suppressViewportClickRef.current = true;
    }

    setDragOffsetY(clampedOffset);
  }

  function releasePointer(event: PointerEvent<HTMLElement>) {
    if (activePointerIdRef.current !== event.pointerId) {
      return;
    }

    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }

    activePointerIdRef.current = null;
    pointerStartXRef.current = null;
    pointerStartYRef.current = null;

    if (gestureAxisRef.current === "horizontal") {
      const finalPositionSeconds = activeVideoRef.current?.currentTime ?? scrubState?.positionSeconds ?? scrubStartTimeRef.current;

      if (activeClip) {
        void apiRequest<PlaybackSnapshot>(`/videos/${activeClip.id}/progress`, {
          method: "POST",
          body: JSON.stringify({
            completed: false,
            positionSeconds: finalPositionSeconds
          })
        }).catch(() => undefined);
      }

      if (scrubWasPlayingRef.current && activeVideoRef.current) {
        void activeVideoRef.current.play().catch(() => undefined);
      }

      setScrubState(null);
      scrubWasPlayingRef.current = false;
      gestureAxisRef.current = "undecided";
      return;
    }

    gestureAxisRef.current = "undecided";

    if (Math.abs(dragOffsetY) < 72) {
      if (dragOffsetY !== 0) {
        suppressViewportClickRef.current = true;
        finishStageTransition("snap");
      }

      return;
    }

    if (clips.length < 2) {
      finishStageTransition("snap");
      return;
    }

    if (dragOffsetY < 0) {
      suppressViewportClickRef.current = true;
      goToNextClip();
      return;
    }

    suppressViewportClickRef.current = true;
    goToPreviousClip();
  }

  function handleWheel(event: WheelEvent<HTMLElement>) {
    if (stageTransition || clips.length < 2) {
      return;
    }

    if (Math.abs(event.deltaY) < 18) {
      return;
    }

    event.preventDefault();

    if (event.deltaY > 0) {
      goToNextClip();
      return;
    }

    goToPreviousClip();
  }

  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      if (showInfoCard && event.key === "Escape") {
        event.preventDefault();
        setShowInfoCard(false);
      }

      if (event.key === "ArrowDown") {
        event.preventDefault();
        goToNextClip();
      }

      if (event.key === "ArrowUp") {
        event.preventDefault();
        goToPreviousClip();
      }
    }

    window.addEventListener("keydown", handleKeyDown);

    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [clips.length, normalizedFeedIndex, showInfoCard, stageTransition]);

  useEffect(() => {
    return () => {
      clearPendingTransition();
      clearControlsHideTimer();
      clearNextClipWarmTimer();
      clearPlaybackRateCorrectionTimer();
      clearLoadingOverlayTimer();
      clearPauseHudTimer();
      clearSnackbarTimer();
    };
  }, []);

  useEffect(() => {
    if (isActiveVideoPaused && !scrubState) {
      clearPauseHudTimer();
      setIsPauseHudLeaving(false);
      setIsPauseHudVisible(true);
      return;
    }

    if (!isPauseHudVisible) {
      return;
    }

    clearPauseHudTimer();
    setIsPauseHudLeaving(true);
    pauseHudTimerRef.current = window.setTimeout(() => {
      setIsPauseHudLeaving(false);
      setIsPauseHudVisible(false);
      pauseHudTimerRef.current = null;
    }, 180);
  }, [isActiveVideoPaused, isPauseHudVisible, scrubState]);

  useEffect(() => {
    if (!activeClipDetails || !activeVideoRef.current || resumeAppliedForVideoIdRef.current === activeClipDetails.id) {
      return;
    }

    if (activeVideoRef.current.readyState >= 1) {
      handleLoadedMetadata();
    }
  }, [activeClipDetails]);

  useEffect(() => {
    const currentClipId = activeClip?.id;

    return () => {
      clearLoadingOverlayTimer();

      if (!currentClipId || !activeVideoRef.current) {
        return;
      }

      const currentTime = activeVideoRef.current.currentTime;

      if (!Number.isFinite(currentTime) || currentTime <= 0) {
        return;
      }

      setResumePositionForVideo(currentClipId, currentTime);
      void persistProgressForVideo(currentClipId, currentTime);
    };
  }, [activeClip?.id, setResumePositionForVideo]);

  useEffect(() => {
    function handlePageHide() {
      const currentClipId = activeClip?.id;
      const currentTime = activeVideoRef.current?.currentTime ?? Number.NaN;

      if (!currentClipId || !Number.isFinite(currentTime) || currentTime <= 0) {
        return;
      }

      setResumePositionForVideo(currentClipId, currentTime);
      persistProgressDuringPageHide(currentClipId, currentTime);
    }

    window.addEventListener("pagehide", handlePageHide);

    return () => {
      window.removeEventListener("pagehide", handlePageHide);
    };
  }, [activeClip?.id, setResumePositionForVideo]);

  async function requestWakeLock() {
    const wakeLockNavigator = navigator as Navigator & {
      wakeLock?: {
        request: (type: "screen") => Promise<WakeLockSentinelLike>;
      };
    };

    if (!wakeLockNavigator.wakeLock || document.visibilityState !== "visible") {
      return;
    }

    if (wakeLockRef.current && !wakeLockRef.current.released) {
      return;
    }

    try {
      wakeLockRef.current = await wakeLockNavigator.wakeLock.request("screen");
    } catch {
      wakeLockRef.current = null;
    }
  }

  async function releaseWakeLock() {
    if (!wakeLockRef.current) {
      return;
    }

    const currentWakeLock = wakeLockRef.current;
    wakeLockRef.current = null;
    await currentWakeLock.release().catch(() => undefined);
  }

  useEffect(() => {
    function handleVisibilityChange() {
      if (document.visibilityState !== "visible") {
        void releaseWakeLock();
        return;
      }

      if (activeVideoRef.current && !activeVideoRef.current.paused) {
        void requestWakeLock();
      }
    }

    document.addEventListener("visibilitychange", handleVisibilityChange);

    return () => {
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      void releaseWakeLock();
    };
  }, []);

  function handleActiveVideoPlay() {
    clearLoadingOverlayTimer();
    setIsActiveVideoLoading(false);
    setIsActiveVideoPaused(false);
    void requestWakeLock();
    scheduleControlsHide();
    scheduleNextClipWarm();

    if (!activeClip || playStartedForVideoIdRef.current === activeClip.id) {
      return;
    }

    playStartedForVideoIdRef.current = activeClip.id;

    void apiRequest<PlaybackSnapshot>(`/videos/${activeClip.id}/play`, {
      method: "POST",
      body: JSON.stringify({
        positionSeconds: activeVideoRef.current?.currentTime ?? 0
      })
    })
      .then((snapshot) => {
        setActiveClipDetails((current) =>
          current && current.id === snapshot.id
            ? {
                ...current,
                lastPlayedAt: snapshot.lastPlayedAt,
                playCount: snapshot.playCount,
                resumePositionSeconds: snapshot.resumePositionSeconds
              }
            : current
        );
      })
      .catch(() => undefined);
  }

  function handleActiveVideoPause() {
    clearLoadingOverlayTimer();
    setIsActiveVideoPaused(true);
    const currentClipId = activeClip?.id;
    const currentTime = activeVideoRef.current?.currentTime ?? Number.NaN;

    if (currentClipId && endingVideoIdRef.current === currentClipId) {
      endingVideoIdRef.current = null;
      clearControlsHideTimer();
      clearNextClipWarmTimer();
      setScrubState(null);
      setFeedControlsVisible(true);
      void releaseWakeLock();
      return;
    }

    if (currentClipId && Number.isFinite(currentTime) && currentTime > 0) {
      setCurrentPlaybackSeconds(currentTime);
      setResumePositionForVideo(currentClipId, currentTime);
      void persistProgressForVideo(currentClipId, currentTime);
    }

    clearControlsHideTimer();
    clearNextClipWarmTimer();
    setScrubState(null);
    setFeedControlsVisible(true);
    void releaseWakeLock();
  }

  function handleLoadedMetadata() {
    if (!activeClip || !activeVideoRef.current || !activeClipDetails) {
      return;
    }

    if (resumeAppliedForVideoIdRef.current === activeClip.id) {
      return;
    }

    const resumePosition = Math.max(activeClipDetails.resumePositionSeconds, activeSessionResumeSeconds);
    const duration = activeVideoRef.current.duration;

    if (!Number.isFinite(duration) || resumePosition <= 0 || resumePosition >= Math.max(duration - 1, 1)) {
      setCurrentPlaybackSeconds(Number.isFinite(activeVideoRef.current.currentTime) ? activeVideoRef.current.currentTime : 0);
      resumeAppliedForVideoIdRef.current = activeClip.id;
      return;
    }

    activeVideoRef.current.currentTime = resumePosition;
    setCurrentPlaybackSeconds(resumePosition);
    resumeAppliedForVideoIdRef.current = activeClip.id;
    progressReportedAtSecondRef.current = Math.floor(resumePosition);
  }

  function handleActiveVideoLoadStart() {
    clearLoadingOverlayTimer();
    setIsActiveVideoLoading(true);
  }

  function handleActiveVideoCanRender() {
    clearLoadingOverlayTimer();
    setIsActiveVideoLoading(false);
  }

  function scheduleLoadingOverlayIfPlaybackStalls() {
    const activeVideoElement = activeVideoRef.current;
    const currentClipId = activeClip?.id;

    clearLoadingOverlayTimer();

    if (!activeVideoElement || !currentClipId || activeVideoElement.paused || scrubState) {
      return;
    }

    const waitingPositionSeconds = Number.isFinite(activeVideoElement.currentTime) ? activeVideoElement.currentTime : 0;

    loadingOverlayTimerRef.current = window.setTimeout(() => {
      const videoElement = activeVideoRef.current;

      loadingOverlayTimerRef.current = null;

      if (!videoElement || videoElement.dataset.clipId !== currentClipId || videoElement.paused) {
        return;
      }

      const nextPositionSeconds = Number.isFinite(videoElement.currentTime) ? videoElement.currentTime : waitingPositionSeconds;

      if (
        videoElement.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA ||
        nextPositionSeconds > waitingPositionSeconds + 0.12
      ) {
        return;
      }

      setIsActiveVideoLoading(true);
    }, 420);
  }

  function handleActiveVideoWaiting() {
    if (scrubState) {
      return;
    }

    scheduleLoadingOverlayIfPlaybackStalls();
  }

  function handleActiveVideoStalled() {
    if (scrubState) {
      return;
    }

    scheduleLoadingOverlayIfPlaybackStalls();
  }

  function handleActiveVideoError() {
    clearLoadingOverlayTimer();
    setIsActiveVideoLoading(false);
  }

  function handleActiveVideoTimeUpdate() {
    if (!activeClip || !activeVideoRef.current) {
      return;
    }

    if (isActiveVideoLoading) {
      clearLoadingOverlayTimer();
      setIsActiveVideoLoading(false);
    }

    const currentSecond = Math.floor(activeVideoRef.current.currentTime);
    setCurrentPlaybackSeconds(activeVideoRef.current.currentTime);

    if (currentSecond < progressReportedAtSecondRef.current) {
      progressReportedAtSecondRef.current = currentSecond;
      return;
    }

    if (currentSecond - progressReportedAtSecondRef.current < 5) {
      return;
    }

    progressReportedAtSecondRef.current = currentSecond;

    void apiRequest<PlaybackSnapshot>(`/videos/${activeClip.id}/progress`, {
      method: "POST",
      body: JSON.stringify({
        completed: false,
        positionSeconds: currentSecond
      })
    })
      .then((snapshot) => {
        setActiveClipDetails((current) =>
          current && current.id === snapshot.id
            ? {
                ...current,
                lastPlayedAt: snapshot.lastPlayedAt,
                playCount: snapshot.playCount,
                resumePositionSeconds: snapshot.resumePositionSeconds
              }
            : current
        );
      })
      .catch(() => undefined);
  }

  function handleActiveVideoEnded() {
    if (!activeClip || !activeVideoRef.current) {
      return;
    }

    clearLoadingOverlayTimer();
    endingVideoIdRef.current = activeClip.id;
    const finalPositionSeconds = Number.isFinite(activeVideoRef.current.duration)
      ? activeVideoRef.current.duration
      : activeVideoRef.current.currentTime;

    if (Number.isFinite(finalPositionSeconds) && finalPositionSeconds > 0) {
      setCurrentPlaybackSeconds(finalPositionSeconds);
      setResumePositionForVideo(activeClip.id, 0);
      void persistProgressForVideo(activeClip.id, finalPositionSeconds, true);
    }

    clearNextClipWarmTimer();
    clearControlsHideTimer();
    setFeedControlsVisible(true);
    void releaseWakeLock();

    if (playbackCompletionMode === "next" && clips.length > 1 && !stageTransition) {
      setIsActiveVideoPaused(false);
      finishStageTransition("next");
      return;
    }

    setIsActiveVideoPaused(true);
  }

  function handleFavoriteToggle() {
    if (!activeClip) {
      return;
    }

    showControlsTemporarily();
    const willFavorite = !favoriteIds.includes(activeClip.id);
    toggleFavoriteId(activeClip.id);
    showSnackbar(willFavorite ? "已加入收藏" : "已从收藏移除");
  }

  async function handleFolderToggle(folderId: string) {
    if (!activeClip) {
      return;
    }

    showControlsTemporarily();
    const isMember = activeClip.favoriteFolderIds.includes(folderId);

    try {
      await apiRequest(`/favorite-folders/${folderId}/items/${encodeURIComponent(activeClip.id)}`, {
        method: isMember ? "DELETE" : "PUT"
      });
      updateClipInList(activeClip.id, {
        favoriteFolderIds: isMember
          ? activeClip.favoriteFolderIds.filter((id) => id !== folderId)
          : [...activeClip.favoriteFolderIds, folderId]
      });
      const folderName = favoriteFolders.find((folder) => folder.id === folderId)?.name ?? "收藏夹";
      showSnackbar(isMember ? `已移出「${folderName}」` : `已加入「${folderName}」`);
    } catch (folderError) {
      showSnackbar(folderError instanceof Error ? folderError.message : "操作收藏夹失败，请重试。");
    }
  }

  async function handleCategoryToggle(categoryId: string) {
    if (!activeClip) {
      return;
    }

    const isMember = activeClip.categoryIds.includes(categoryId);
    const nextCategoryIds = isMember
      ? activeClip.categoryIds.filter((id) => id !== categoryId)
      : [...activeClip.categoryIds, categoryId];

    try {
      const result = await apiRequest<{ id: string; categoryIds: string[] }>(
        `/videos/${encodeURIComponent(activeClip.id)}/categories`,
        {
          method: "PUT",
          body: JSON.stringify({ categoryIds: nextCategoryIds })
        }
      );
      updateClipInList(activeClip.id, { categoryIds: result.categoryIds });
      const categoryName = categories.find((category) => category.id === categoryId)?.name ?? "分类";
      showSnackbar(isMember ? `已移除分类「${categoryName}」` : `已添加分类「${categoryName}」`);
    } catch (categoryError) {
      showSnackbar(categoryError instanceof Error ? categoryError.message : "更新分类失败，请重试。");
    }
  }

  function handleAuthorOpen() {
    const authorId = activeClip?.author?.id;

    if (activeClip?.sourceType !== "mytube" || !authorId) {
      return;
    }

    showControlsTemporarily();
    startTransition(() => {
      navigate(`/authors/${encodeURIComponent(authorId)}`);
    });
  }

  function handlePlaybackRateChange(nextPlaybackRate: number) {
    showControlsTemporarily();
    clearPlaybackRateCorrectionTimer();

    const activeVideoElement = activeVideoRef.current;
    const previousTime =
      activeVideoElement && Number.isFinite(activeVideoElement.currentTime) ? activeVideoElement.currentTime : null;
    const wasPlaying = !!activeVideoElement && !activeVideoElement.paused;

    if (activeVideoElement) {
      activeVideoElement.defaultPlaybackRate = nextPlaybackRate;
      activeVideoElement.playbackRate = nextPlaybackRate;

      playbackRateCorrectionTimerRef.current = window.setTimeout(() => {
        if (activeVideoRef.current !== activeVideoElement) {
          playbackRateCorrectionTimerRef.current = null;
          return;
        }

        if (
          previousTime !== null &&
          Number.isFinite(activeVideoElement.currentTime) &&
          activeVideoElement.currentTime + 0.75 < previousTime
        ) {
          activeVideoElement.currentTime = previousTime;
        }

        if (wasPlaying && activeVideoElement.paused) {
          void activeVideoElement.play().catch(() => undefined);
        }

        playbackRateCorrectionTimerRef.current = null;
      }, 180);
    }

    setPlaybackRate(nextPlaybackRate);
    setShowPlaybackRateMenu(false);
  }

  function handleViewportClick(event: MouseEvent<HTMLElement>) {
    const target = event.target;

    if (!(target instanceof Element)) {
      return;
    }

    if (target.closest("button, a, input, textarea, select, label, .feed-panel, .feed-side-action__sheet")) {
      return;
    }

    if (suppressViewportClickRef.current) {
      suppressViewportClickRef.current = false;
      return;
    }

    if (!activeVideoRef.current) {
      return;
    }

    if (showPlaybackRateMenu) {
      setShowPlaybackRateMenu(false);
      return;
    }

    if (!feedControlsVisible) {
      showControlsTemporarily();
      return;
    }

    if (activeVideoRef.current.paused) {
      void activeVideoRef.current.play().catch(() => undefined);
      return;
    }

    activeVideoRef.current.pause();
  }

  const activeVideoProps: VideoHTMLAttributes<HTMLVideoElement> | undefined = activeClip
    ? {
        onCanPlay: handleActiveVideoCanRender,
        onCanPlayThrough: handleActiveVideoCanRender,
        onEnded: handleActiveVideoEnded,
        onError: handleActiveVideoError,
        onLoadedData: handleActiveVideoCanRender,
        onLoadedMetadata: handleLoadedMetadata,
        onLoadStart: handleActiveVideoLoadStart,
        onPause: handleActiveVideoPause,
        onPlay: handleActiveVideoPlay,
        onPlaying: handleActiveVideoCanRender,
        onSeeked: handleActiveVideoCanRender,
        onStalled: handleActiveVideoStalled,
        onTimeUpdate: handleActiveVideoTimeUpdate,
        onWaiting: handleActiveVideoWaiting
      }
    : undefined;

  if (loading) {
    return (
      <section className="feed-screen feed-screen--ember">
        <div className="feed-screen__ambient" />
        <div className="feed-screen__viewport">
          <div className="feed-screen__empty">
            <p className="eyebrow">正在加载推荐</p>
            <h1>正在扫描已挂载的视频来源</h1>
            <p>正在从已注册的文件夹中查找首个可播放的视频。</p>
          </div>
        </div>
      </section>
    );
  }

  if (error || !activeClip) {
    return (
      <section className="feed-screen feed-screen--shore">
        <div className="feed-screen__ambient" />
        <div className="feed-screen__viewport">
          <div className="feed-screen__empty">
            <p className="eyebrow">暂无可播放视频</p>
            <h1>暂时无法打开可播放的视频</h1>
            <p>{error ?? "在挂载目录中未找到受支持的视频文件。"}</p>
            <p>请打开「文件夹」添加挂载路径（例如 /mounts），再扫描入库。</p>
          </div>
        </div>
      </section>
    );
  }

  return (
    <section className={`feed-screen feed-screen--${activeAccent}`}>
      <div className="feed-screen__ambient" />
      <div
        className="feed-screen__viewport"
        onClick={handleViewportClick}
        onPointerCancel={releasePointer}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={releasePointer}
        onWheel={handleWheel}
      >
        {snackbar ? (
          <div key={snackbar.id} className="feed-screen__snackbar" role="status" aria-live="polite">
            {snackbar.message}
          </div>
        ) : null}
        {scrubState ? (
          <div className="feed-screen__scrub-hud" role="status" aria-live="off">
            <p className="feed-screen__scrub-time">
              {formatPlaybackTime(scrubState.positionSeconds)}
              {activeDurationSeconds ? ` / ${formatPlaybackTime(activeDurationSeconds)}` : ""}
            </p>
            <p className="feed-screen__scrub-delta">
              {scrubState.deltaSeconds >= 0 ? "+" : ""}
              {Math.round(scrubState.deltaSeconds)}秒
            </p>
            <div className="feed-screen__scrub-track" aria-hidden="true">
              <span
                className="feed-screen__scrub-track-fill"
                style={{
                  width: activeDurationSeconds
                    ? `${Math.min(Math.max((scrubState.positionSeconds / activeDurationSeconds) * 100, 0), 100)}%`
                    : "0%"
                }}
              />
            </div>
          </div>
        ) : null}
        {isPauseHudVisible && !scrubState ? (
          <div
            className={
              isPauseHudLeaving
                ? "feed-screen__pause-progress feed-screen__pause-progress--leaving"
                : "feed-screen__pause-progress"
            }
            role="status"
            aria-live="off"
          >
            <p className="feed-screen__pause-progress-title">{activeClip.sourceName}</p>
            <p className="feed-screen__pause-progress-time">
              {formatPlaybackTime(currentPlaybackSeconds)}
              {activeDurationSeconds ? ` / ${formatPlaybackTime(activeDurationSeconds)}` : ""}
            </p>
            <div className="feed-screen__pause-progress-track" aria-hidden="true">
              <span
                className="feed-screen__pause-progress-fill"
                style={{
                  width: activeDurationSeconds
                    ? `${Math.min(Math.max((currentPlaybackSeconds / activeDurationSeconds) * 100, 0), 100)}%`
                    : "0%"
                }}
              />
            </div>
          </div>
        ) : null}
        {isActiveVideoPaused && !scrubState ? (
          <div className="feed-screen__pause-indicator" aria-hidden="true">
            <span className="feed-screen__pause-indicator-badge">
              <PlayIcon />
            </span>
          </div>
        ) : null}
        {isActiveVideoLoading && !isActiveVideoPaused && !scrubState ? (
          <div className="feed-screen__loading-overlay" role="status" aria-live="polite">
            <div
              aria-hidden="true"
              className="feed-screen__loading-poster"
              style={{
                backgroundImage: activeClipDetails?.thumbnailUrl ?? activeClip.thumbnailSmUrl
                  ? `url("${activeClipDetails?.thumbnailUrl ?? activeClip.thumbnailSmUrl}")`
                  : undefined
              }}
            />
            <span className="feed-screen__loading-badge">
              <LoadingIcon />
            </span>
          </div>
        ) : null}
        <div className="feed-screen__visual">
          <div
            className={stageTransition ? "feed-stage feed-stage--transitioning" : "feed-stage"}
            style={{
              transform:
                stageTransition === "next"
                  ? "translateY(-200%)"
                  : stageTransition === "prev"
                    ? "translateY(0%)"
                    : stageTransition === "snap"
                      ? "translateY(-100%)"
                      : activePointerIdRef.current !== null && gestureAxisRef.current === "vertical"
                        ? `translateY(calc(-100% + ${dragOffsetY}px))`
                        : "translateY(-100%)"
            }}
          >
            {stageCards.map((card) => (
              <FeedStageCard
                accent={card.accent}
                clip={card.clip}
                isActive={card.isActive}
                isMuted={isMuted}
                key={card.key}
                playbackRate={playbackRate}
                preloadMode={card.preloadMode}
                shouldLoop={playbackCompletionMode === "repeat"}
                videoProps={card.isActive ? activeVideoProps : undefined}
                videoRef={(node) => {
                  stageVideoRefs.current[card.role] = node;

                  if (card.role === "current") {
                    activeVideoRef.current = node;
                  }
                }}
              />
            ))}
          </div>
        </div>
        <div
          className={feedControlsVisible ? "feed-screen__side-actions" : "feed-screen__side-actions feed-screen__side-actions--hidden"}
          aria-label="视频操作"
        >
          {activeClip.author ? (
            <button
              aria-label={`打开 ${activeClip.author.name} 的主页`}
              className="feed-side-action"
              onClick={handleAuthorOpen}
              type="button"
            >
              <span className="feed-side-action__badge feed-side-action__badge--avatar">
                {activeClip.author.avatarUrl ? (
                  <img alt={activeClip.author.name} className="feed-side-action__avatar" src={activeClip.author.avatarUrl} />
                ) : (
                  <span>{activeClip.author.name.slice(0, 1).toUpperCase()}</span>
                )}
              </span>
            </button>
          ) : null}
          <button
            aria-label={activeClipIsFavorite ? "取消收藏" : "加入收藏"}
            aria-pressed={activeClipIsFavorite}
            className={activeClipIsFavorite ? "feed-side-action feed-side-action--active" : "feed-side-action"}
            onClick={handleFavoriteToggle}
            type="button"
          >
            <span className="feed-side-action__badge">
              <ActionIcon name={activeClipIsFavorite ? "favoriteFilled" : "favorite"} />
            </span>
          </button>
          <div className="feed-side-action-group">
            {showFolderSheet ? (
              <div className="feed-side-action__sheet" role="menu" aria-label="收藏夹">
                {favoriteFolders.length === 0 ? (
                  <button
                    className="feed-side-action__sheet-item"
                    onClick={() => {
                      setShowFolderSheet(false);
                      navigate("/collections");
                    }}
                    type="button"
                  >
                    去创建收藏夹
                  </button>
                ) : (
                  favoriteFolders.map((folder) => {
                    const folderIsActive = activeClip.favoriteFolderIds.includes(folder.id);

                    return (
                      <button
                        aria-pressed={folderIsActive}
                        className={
                          folderIsActive
                            ? "feed-side-action__sheet-item feed-side-action__sheet-item--active"
                            : "feed-side-action__sheet-item"
                        }
                        key={folder.id}
                        onClick={() => void handleFolderToggle(folder.id)}
                        type="button"
                      >
                        {folder.name}
                      </button>
                    );
                  })
                )}
              </div>
            ) : null}
            <button
              aria-expanded={showFolderSheet}
              aria-haspopup="menu"
              aria-label="加入收藏夹"
              className={showFolderSheet ? "feed-side-action feed-side-action--active" : "feed-side-action"}
              onClick={() => {
                showControlsTemporarily();
                setShowFolderSheet((current) => !current);
              }}
              type="button"
            >
              <span className="feed-side-action__badge">
                <ActionIcon name="bookmark" />
              </span>
            </button>
          </div>
          <button
            aria-label={showInfoCard ? "隐藏视频详情" : "查看视频详情"}
            aria-pressed={showInfoCard}
            className={showInfoCard ? "feed-side-action feed-side-action--active" : "feed-side-action"}
            onClick={() => {
              showControlsTemporarily();
              setShowInfoCard((current) => !current);
            }}
            type="button"
          >
            <span className="feed-side-action__badge">
              <ActionIcon name="info" />
            </span>
          </button>
          <button
            aria-label={isMuted ? "开启声音" : "静音"}
            aria-pressed={!isMuted}
            className={!isMuted ? "feed-side-action feed-side-action--active" : "feed-side-action"}
            onClick={() => {
              showControlsTemporarily();
              toggleMute();
            }}
            type="button"
          >
            <span className="feed-side-action__badge">
              <ActionIcon name={isMuted ? "mute" : "sound"} />
            </span>
          </button>
          <div className="feed-side-action-group">
            {showPlaybackRateMenu ? (
              <div className="feed-side-action__sheet" role="menu" aria-label="播放倍速">
                {playbackRateOptions.map((rateOption) => (
                  <button
                    aria-pressed={playbackRate === rateOption}
                    className={
                      playbackRate === rateOption
                        ? "feed-side-action__sheet-item feed-side-action__sheet-item--active"
                        : "feed-side-action__sheet-item"
                    }
                    key={rateOption}
                    onClick={() => {
                      handlePlaybackRateChange(rateOption);
                    }}
                    type="button"
                  >
                    {formatPlaybackRate(rateOption)}
                  </button>
                ))}
              </div>
            ) : null}
            <button
              aria-expanded={showPlaybackRateMenu}
              aria-haspopup="menu"
              aria-label={`播放倍速 ${formatPlaybackRate(playbackRate)}`}
              className={
                showPlaybackRateMenu || playbackRate !== 1 ? "feed-side-action feed-side-action--active" : "feed-side-action"
              }
              onClick={() => {
                showControlsTemporarily();
                setShowPlaybackRateMenu((current) => !current);
              }}
              type="button"
            >
              <span className="feed-side-action__badge">
                <ActionIcon name="speed" />
              </span>
            </button>
          </div>
        </div>
        <div className="feed-screen__bottom">
          {showInfoCard ? (
            <div className="feed-panel">
              <div className="feed-panel__meta">
                <p className="eyebrow">为你推荐</p>
                <h1>{activeClip.title}</h1>
                {activeClip.author ? (
                  <button className="feed-panel__author" onClick={handleAuthorOpen} type="button">
                    <span className="feed-panel__author-avatar" aria-hidden="true">
                      {activeClip.author.avatarUrl ? (
                        <img alt={activeClip.author.name} src={activeClip.author.avatarUrl} />
                      ) : (
                        <span>{activeClip.author.name.slice(0, 1).toUpperCase()}</span>
                      )}
                    </span>
                    <span className="feed-panel__author-copy">
                      <strong>{activeClip.author.name}</strong>
                      <span>查看作者主页</span>
                    </span>
                  </button>
                ) : null}
                <div className="tag-row">
                  <span className="pill">{formatVideoSourceType(activeClip.sourceType)}</span>
                  <span className="pill">#{activeClip.folderName}</span>
                  <span className="pill">{activeClip.mimeType}</span>
                  <span className="pill">{formatFileSize(activeClip.sourceSize)}</span>
                  {activeClip.durationSeconds ? <span className="pill">{formatDuration(activeClip.durationSeconds)}</span> : null}
                  {activeClip.width && activeClip.height ? <span className="pill">{activeClip.width}×{activeClip.height}</span> : null}
                  <span className="pill">{formatPlaybackStatus(activeClip.playbackStatus)}</span>
                  <span className="pill">{formatPlaybackRate(playbackRate)}</span>
                  {activeClipIsFavorite ? <span className="pill pill--solid">已收藏</span> : null}
                  {activeClip.collections.map((collection) => (
                    <span key={collection.id} className="pill">
                      {collection.name}
                    </span>
                  ))}
                </div>
                {categories.length > 0 ? (
                  <div className="feed-panel__category-row">
                    <p className="feed-panel__category-label">分类</p>
                    <div className="tag-row">
                      {categories.map((category) => {
                        const categoryIsActive = activeClip.categoryIds.includes(category.id);

                        return (
                          <button
                            aria-pressed={categoryIsActive}
                            className={categoryIsActive ? "action-chip action-chip--active" : "action-chip"}
                            key={category.id}
                            onClick={() => void handleCategoryToggle(category.id)}
                            type="button"
                          >
                            {categoryIsActive ? "✓ " : "+ "}
                            {category.name}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ) : null}
                <p className="feed-panel__subline">
                  {activeClip.sourceName} · 更新于 {formatTimestamp(activeClip.updatedAt)}
                </p>
                <p className="feed-panel__subline">
                  {activeClipDetails
                    ? `${activeClipDetails.playCount} 次播放 · 续播 ${formatDurationSeconds(activeClipDetails.resumePositionSeconds)}${
                        activeClipDetails.videoCodec ? ` · ${activeClipDetails.videoCodec}` : ""
                      }${activeClipDetails.audioCodec ? ` / ${activeClipDetails.audioCodec}` : ""}`
                    : "正在加载播放状态..."}
                </p>
                {activeClipDetails?.folderPath ? (
                  <p className="feed-panel__subline">
                    {activeClipDetails.folderPath}
                  </p>
                ) : null}
              </div>
            </div>
          ) : null}
        </div>
      </div>
    </section>
  );
}
