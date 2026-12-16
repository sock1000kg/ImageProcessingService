import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  ArrowSquareOutIcon,
  CaretLeftIcon,
  CaretRightIcon,
  DownloadSimpleIcon,
  PauseIcon,
  PlayIcon,
} from "@phosphor-icons/react";
import { downloadJobResult, editVideoJob, getJobTrackBoxes, openJobOriginal } from "../api";
import { Detection, Job, TrackBoxesFile } from "../types";
import { useCustomTracks } from "../hooks/useCustomTracks";
import { usePresignedUrl } from "../hooks/usePresignedUrl";
import { useStickyUrl } from "../hooks/useStickyUrl";
import { formatClock, formatJobErrorMessage } from "../utils/format";
import {
  adjacentKeyframeMs,
  customTrackBoxAt,
  DEFAULT_SHORT_TRACK_FRAMES,
  DrawKind,
  FrameBox,
  frameAtTime,
  indexTrackBoxesByFrame,
  MAX_SHORT_TRACK_FRAMES,
  MIN_DRAWN_BOX_PX,
  msAtFrame,
  PlayerKeyAction,
  playerKeyAction,
  readCustomTracks,
  seekTargetSeconds,
  SEEK_INTO_FRAME,
  trackFrameCounts,
  tracksInsideDrawnTrack,
  tracksMostlyInsideDrawnTrack,
  trackDetectionNearFrame,
  unredactMiss,
} from "../video-tracks";
import { DetectionList, formatDetectionLabel } from "./DetectionList";
import { ReviewedCheckbox } from "./ui/ReviewedCheckbox";
import { type ReviewChange, useJobReview } from "../hooks/useReview";
import { scrollIntoViewGently } from "../utils/scroll";
import { DEFAULT_FORM_CONFIG, editRedactionDefaults } from "./RedactionConfigForm";
import {
  REDACTION_STRENGTH_RANGES,
  RedactionPaddingSlider,
  RedactionStyle,
  RedactionStyleControls,
} from "./RedactionStyleControls";
import { EditableBox } from "./ui/EditableBox";
import { boxToPercent, stageCoordsToPixelBox } from "./ui/ImageStage";

/** Stable empty fallback so `activeFrameBoxes` and `visibleTrackIndices` memos do not rerun on every render. */
const NO_FRAME_BOXES: FrameBox[] = [];

/**
 * Props for `VideoResultViewer`.
 */
export interface VideoResultViewerProps {
  job: Job;
  detections?: Detection[];
  onRetry: (job: Job) => void;
  /** Batch configuration used to initialize Edit mode style, strength, and padding defaults. */
  batchConfig?: Record<string, unknown> | null;
  /** Callback invoked with the new job ID after an edited video re-render is enqueued. */
  onSelectJob?: (id: string) => void;
  /** Callback invoked after an edited video is submitted to refresh the batch state. */
  onRefresh?: () => Promise<void>;
  /** Callback invoked when the user toggles a review mark or track flag. */
  onReview?: (jobId: string, change: ReviewChange) => void;
  /** False while the report's detections are still loading, preventing editing with empty detections. */
  detectionsReady?: boolean;
  /**
   * True while an edit of this job is still rendering.
   * Why: a second edit would be refused by the backend, so the button waits for the first to finish.
   */
  editRunning?: boolean;
  /** Optional one-shot jump request (e.g. clicking a whitelist match in BatchReport). */
  jumpRequest?: { trackId: number; seq: number } | null;
  /** Callback invoked when loading track boxes or submitting an edit fails. */
  onError?: (message: string) => void;
}

/**
 * Shows one video job: the redacted video once it finishes, otherwise its processing state,
 * plus an interactive Edit mode to inspect every track frame-by-frame, toggle its redaction,
 * and draw custom keyframe boxes directly on the video.
 *
 * Top to bottom: the player (or a status box), a meta row (stage, Open original, Download, video details), the
 * "Needs review" list (or the full track list while editing), and a few counts.
 *
 * Why the shared viewer classes: `.result-viewer` / `.viewer-empty` give the pane the same height as the image
 * viewer, which keeps the file list column beside it from collapsing while the video is still processing.
 */
export function VideoResultViewer({
  job,
  detections = [],
  onRetry,
  batchConfig,
  onSelectJob,
  onRefresh,
  onReview,
  detectionsReady = true,
  editRunning = false,
  jumpRequest = null,
  onError,
}: VideoResultViewerProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const jumpSeqRef = useRef(0);
  const lastHandledJumpSeqRef = useRef<number | null>(null);
  /**
   * Keeps `videoRef` and stops the download of a <video> that leaves the page. Why: a removed <video> keeps its
   * connection to storage open until it is garbage-collected (browsers allow only 6 per host), and an open read keeps
   * MinIO from deleting the file.
   */
  const attachVideo = useCallback((element: HTMLVideoElement | null) => {
    const previous = videoRef.current;
    videoRef.current = element;
    if (!previous || previous === element) return;
    // Checked after the current render: React's dev checks detach and re-attach the same element without removing it,
    // and stripping its source then left a black player with no URL. Only an element that really left the page stops.
    queueMicrotask(() => {
      if (previous.isConnected) return;
      previous.pause?.();
      previous.removeAttribute("src");
      previous.load?.();
    });
  }, []);

  // The track box a jump landed on (see jumpToTrack), drawn over the video on that frame until playback resumes.
  const [focused, setFocused] = useState<{ box: [number, number, number, number]; frame: number } | null>(null);
  // The track row whose extra buttons (Start, Flagged part, Where it sticks out) are shown in Edit mode.
  const [selectedTrackIndex, setSelectedTrackIndex] = useState<number | null>(null);
  // Which tracks the Edit list shows: those on this frame, or every flagged track (the review to-do list).
  const [listView, setListView] = useState<"frame" | "review">("frame");
  // The N key's handler, set every render, so the key listener calls the current one (see nextFlagged).
  const nextFlaggedRef = useRef<() => void>(() => undefined);
  const review = useJobReview(job, onReview);
  // The whole viewer, scrolled back on screen when a track jump is clicked further down the page.
  const viewerRef = useRef<HTMLDivElement | null>(null);
  // Drives the Edit-mode player bar's Play/Pause button.
  const [isPlaying, setIsPlaying] = useState(false);
  // The job's per-frame track boxes, loaded once per job (Edit mode, or the first jump to a track outside it).
  const trackFileRef = useRef<{ jobId: string; file: Promise<TrackBoxesFile> } | null>(null);
  // One player shows either the redacted result or the original. Switching swaps the source of the same element and
  // puts it back at the same moment (and play state), so both versions stay in sync and a flagged track's time span
  // can be compared against the original.
  const [showOriginal, setShowOriginal] = useState(false);
  const resumeAt = useRef<{ time: number; playing: boolean } | null>(null);

  // Edit mode state
  const [isEditing, setIsEditing] = useState(false);
  const [isLoadingTracks, setIsLoadingTracks] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [frameBoxes, setFrameBoxes] = useState<Map<number, FrameBox[]> | null>(null);
  const [fps, setFps] = useState(30);
  const [currentFrame, setCurrentFrame] = useState(0);
  const [redactTrackIds, setRedactTrackIds] = useState<Set<number>>(new Set());
  // Tracks the user turned back on although an Unredact box covers them: a person's call beats the box.
  const [forcedOnIds, setForcedOnIds] = useState<ReadonlySet<number>>(new Set());
  const [editStyle, setEditStyle] = useState<RedactionStyle>("blur");
  const [editStrength, setEditStrength] = useState<number>(REDACTION_STRENGTH_RANGES.blur.default);
  const [editPadding, setEditPadding] = useState<number>(DEFAULT_FORM_CONFIG.padding);
  const [hoveredIndex, setHoveredIndex] = useState<number | null>(null);
  // Edit mode: what a drag on the picture draws, a Redact box (adds blur) or an Unredact box (turns tracks off).
  const [drawKind, setDrawKind] = useState<DrawKind>("redact");
  const [shortFrames, setShortFrames] = useState(DEFAULT_SHORT_TRACK_FRAMES);
  // The tracks "Turn off short tracks" turned off, so pressing it again turns exactly those back on; null while off.
  // Why not an Undo: an Undo of only the last action lost earlier ones.
  const [shortOffIds, setShortOffIds] = useState<Set<number> | null>(null);
  const [bulkMessage, setBulkMessage] = useState<string | null>(null);
  const [dragStart, setDragStart] = useState<{ x: number; y: number } | null>(null);
  const [dragCurrent, setDragCurrent] = useState<{ x: number; y: number } | null>(null);
  const {
    tracks: customTracks,
    selectedIndex: selectedCustomIndex,
    reset: resetCustomTracks,
    drawBox,
    setBoxAt,
    select: selectCustomTrack,
    remove: removeCustomTrack,
    endAt: endCustomTrackAt,
    removeKeyframe: removeCustomKeyframe,
  } = useCustomTracks();

  const completed = job.status === "COMPLETED";
  const canEdit = completed && typeof job.resultSummary?.tracksKey === "string";
  const resultPath = completed ? `/api/jobs/${job.id}/result-url` : null;
  const originalPath = completed && showOriginal ? `/api/jobs/${job.id}/original-url` : null;
  const result = usePresignedUrl(resultPath);
  const original = usePresignedUrl(originalPath);
  const shownPath = showOriginal ? originalPath : resultPath;
  const { url: latestUrl, forPath, loading, error } = showOriginal ? original : result;
  // Right after another video is picked, the hook still holds the previous file's URL; only a URL signed for the file
  // on screen may reach the player. The viewer is not remounted per job, so the sticky key is that file's path: only
  // refreshed signatures of the same file are ignored.
  const url = forPath === shownPath ? latestUrl : null;
  const { src: videoSrc, renew: renewVideoSrc } = useStickyUrl(url, shownPath ?? "");
  const summary = readSummary(job);

  useEffect(() => {
    setIsEditing(false);
    setIsLoadingTracks(false);
    setIsSubmitting(false);
    setFrameBoxes(null);
    setForcedOnIds(new Set());
    setCurrentFrame(0);
    setHoveredIndex(null);
    setDrawKind("redact");
    setShortOffIds(null);
    setBulkMessage(null);
    setDragStart(null);
    setDragCurrent(null);
    resetCustomTracks([]);
    setFocused(null);
    setSelectedTrackIndex(null);
    setShowOriginal(false);
    // A position saved for the previous video must not move the next one.
    resumeAt.current = null;
    jumpSeqRef.current += 1;
  }, [job.id, resetCustomTracks]);

  const initialDefaults = useMemo(() => editRedactionDefaults(batchConfig), [batchConfig]);
  const initialCustomTracks = useMemo(() => readCustomTracks(job.resultSummary?.customTracks), [job.resultSummary]);
  const initialUnredactTracks = useMemo(() => readCustomTracks(job.resultSummary?.unredactTracks), [job.resultSummary]);
  const initialRedactTrackIds = useMemo(() => {
    const ids = new Set<number>();
    for (const d of detections) {
      if (typeof d.trackId === "number" && d.redacted !== false) {
        ids.add(d.trackId);
      }
    }
    return ids;
  }, [detections]);

  const trackIndexById = useMemo(() => {
    const map = new Map<number, number>();
    detections.forEach((d, idx) => {
      if (typeof d.trackId === "number") {
        map.set(d.trackId, idx);
      }
    });
    return map;
  }, [detections]);

  // The tracks each Unredact box turns off (only those it covers for their whole life), and all of them together.
  const unredactByBox = useMemo(
    () =>
      customTracks.map((track) =>
        track.kind === "unredact" ? tracksInsideDrawnTrack(frameBoxes ?? new Map(), track, fps) : new Set<number>(),
      ),
    [customTracks, frameBoxes, fps],
  );
  // Per Unredact box: tracks that live mostly inside it but stick out somewhere, so its row can say how many it misses.
  const nearMissByBox = useMemo(
    () =>
      customTracks.map((track, index) =>
        track.kind === "unredact"
          ? new Set(
              [...tracksMostlyInsideDrawnTrack(frameBoxes ?? new Map(), track, fps)].filter(
                (id) => !unredactByBox[index].has(id),
              ),
            )
          : new Set<number>(),
      ),
    [customTracks, frameBoxes, fps, unredactByBox],
  );
  const unredactTrackIds = useMemo(() => new Set(unredactByBox.flatMap((ids) => [...ids])), [unredactByBox]);

  // What Apply sends: the checked tracks minus those under an Unredact box, unless the user turned one back on there.
  // The boxes themselves stay in the editor.
  const effectiveRedactIds = useMemo(
    () => new Set([...redactTrackIds].filter((id) => !unredactTrackIds.has(id) || forcedOnIds.has(id))),
    [redactTrackIds, unredactTrackIds, forcedOnIds],
  );
  // Redact boxes are the job's `customTracks` (Contract §2D). Unredact boxes are saved apart as `unredactTracks` only
  // so Edit mode can show them again: the tracks they turn off are already left out of redactTrackIds.
  const redactCustomTracks = useMemo(
    () => customTracks.filter((track) => track.kind === "redact").map(({ kind: _kind, ...track }) => track),
    [customTracks],
  );
  const unredactCustomTracks = useMemo(
    () => customTracks.filter((track) => track.kind === "unredact").map(({ kind: _kind, ...track }) => track),
    [customTracks],
  );

  // How many detected frames each track has, for "Turn off short tracks".
  const frameCounts = useMemo(() => trackFrameCounts(frameBoxes ?? new Map()), [frameBoxes]);

  // The redacted tracks each bulk button would turn off, so its label can say how many before it is pressed.
  const shortTrackIds = useMemo(
    () => new Set([...effectiveRedactIds].filter((id) => (frameCounts.get(id) ?? 0) <= shortFrames)),
    [effectiveRedactIds, frameCounts, shortFrames],
  );

  const redactIndices = useMemo(() => {
    const indices = new Set<number>();
    detections.forEach((d, idx) => {
      if (typeof d.trackId === "number" && effectiveRedactIds.has(d.trackId)) {
        indices.add(idx);
      }
    });
    return indices;
  }, [detections, effectiveRedactIds]);

  // Edit mode lists only the tracks whose boxes are on the current frame, because a video can have a thousand tracks.
  const activeFrameBoxes = useMemo(
    () => (isEditing ? (frameBoxes?.get(currentFrame) ?? NO_FRAME_BOXES) : NO_FRAME_BOXES),
    [isEditing, frameBoxes, currentFrame],
  );

  // Indices into `detections` for the tracks on this frame, so the list can hide every other row.
  const visibleTrackIndices = useMemo(() => {
    const indices = new Set<number>();
    for (const entry of activeFrameBoxes) {
      const index = trackIndexById.get(entry.trackId);
      if (index !== undefined) indices.add(index);
    }
    return indices;
  }, [activeFrameBoxes, trackIndexById]);

  const switchSource = (nextOriginal: boolean) => {
    if (nextOriginal !== showOriginal) {
      const video = videoRef.current;
      if (video) resumeAt.current = { time: video.currentTime, playing: !video.paused };
      setShowOriginal(nextOriginal);
    }
  };

  const toggleOriginal = () => {
    switchSource(!showOriginal);
  };

  const restorePosition = () => {
    const video = videoRef.current;
    const saved = resumeAt.current;
    if (!video || !saved) return;
    resumeAt.current = null;
    video.currentTime = saved.time;
    if (saved.playing) void video.play?.();
  };

  /**
   * Recovers from an expired signed URL without losing the viewer's place: remember the time and play state, ask the
   * sticky URL hook for a fresh URL, and let `restorePosition` put playback back when the new source is ready.
   */
  const handleVideoError = () => {
    const video = videoRef.current;
    if (!video) return;
    // Saved either way: the new URL may only arrive after this (renewVideoSrc then waits for it), and the reload it
    // triggers must still come back to this moment.
    resumeAt.current = { time: video.currentTime, playing: !video.paused };
    renewVideoSrc();
  };

  // Keep `currentFrame` synchronized with the presented video frame while Edit mode is active.
  useEffect(() => {
    if (!isEditing) return;
    const video = videoRef.current;
    if (!video) return;

    const updateFromTime = () => {
      setCurrentFrame(frameAtTime(video.currentTime, fps));
    };
    updateFromTime();

    video.addEventListener("seeked", updateFromTime);
    video.addEventListener("timeupdate", updateFromTime);

    let callbackId: number | null = null;
    let cancelled = false;
    const hasRvfc = typeof video.requestVideoFrameCallback === "function";

    const onFrame = (_now: number, metadata: VideoFrameCallbackMetadata) => {
      if (cancelled) return;
      setCurrentFrame(frameAtTime(metadata.mediaTime, fps));
      callbackId = video.requestVideoFrameCallback(onFrame);
    };

    if (hasRvfc) {
      callbackId = video.requestVideoFrameCallback(onFrame);
    }

    return () => {
      cancelled = true;
      video.removeEventListener("seeked", updateFromTime);
      video.removeEventListener("timeupdate", updateFromTime);
      if (hasRvfc && callbackId !== null && typeof video.cancelVideoFrameCallback === "function") {
        video.cancelVideoFrameCallback(callbackId);
      }
    };
  }, [isEditing, fps, videoSrc]);

  /**
   * Edit-mode keys: Escape deselects, `,`/`.` step frames, the arrows seek, and Space toggles playback.
   *
   * Why one listener and why the guards: the shortcuts only apply while editing, and the skip rules leave keys
   * alone for a focused control (sliders, checkboxes, box toggles) that uses Space or the arrows itself, plus
   * modifier chords the browser or OS owns. `preventDefault` keeps the native video controls and page scrolling
   * from acting on a handled key too.
   */
  // One place that carries out a player action, for the keys and for the Edit-mode player bar's buttons.
  const runPlayerAction = useCallback(
    (action: PlayerKeyAction) => {
      if (action.kind === "deselect") {
        selectCustomTrack(null);
        return;
      }
      if (action.kind === "next-flagged") {
        nextFlaggedRef.current();
        return;
      }
      const video = videoRef.current;
      if (!video) return;
      if (action.kind === "toggle-play") {
        video.paused ? void video.play?.() : video.pause?.();
        return;
      }
      if (action.kind === "frame") {
        video.pause?.();
      }
      video.currentTime = seekTargetSeconds(video.currentTime, action, fps, video.duration);
    },
    [fps, selectCustomTrack],
  );

  useEffect(() => {
    if (!isEditing) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      // Fields and sliders use every one of these keys themselves, so none of them reach the player there. Buttons,
      // checkboxes and the boxes on the video use only Space (to press or toggle), so the frame and seek keys still
      // work while one of them has focus.
      const target = event.target as Element | null;
      if (target?.closest?.("input, textarea, select, [contenteditable='true']")) return;
      if (event.key === " " && target?.closest?.("button, [role='checkbox'], [role='button']")) return;

      const action = playerKeyAction(event.key);
      if (!action) return;
      if (action.kind !== "deselect") event.preventDefault();
      runPlayerAction(action);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isEditing, runPlayerAction]);

  /** The job's track boxes file, fetched once per job and shared by Edit mode and track jumps. */
  const loadTrackFile = (): Promise<TrackBoxesFile> => {
    if (trackFileRef.current?.jobId !== job.id) {
      const file = getJobTrackBoxes(job.id);
      trackFileRef.current = { jobId: job.id, file };
      // A failed fetch is not kept, so the next jump or Edit retries it.
      file.catch(() => {
        if (trackFileRef.current?.file === file) trackFileRef.current = null;
      });
    }
    return trackFileRef.current.file;
  };

  const handleStartEdit = async () => {
    if (!canEdit || !detectionsReady || isLoadingTracks || editRunning) return;
    setIsLoadingTracks(true);
    try {
      const file = await loadTrackFile();
      const index = indexTrackBoxesByFrame(file);
      setFrameBoxes(index);
      setFps(file.fps);
      setRedactTrackIds(new Set(initialRedactTrackIds));
      // A track still redacted under a saved Unredact box was turned back on by the user last time.
      const underSavedBoxes = new Set(
        initialUnredactTracks.flatMap((track) => [...tracksInsideDrawnTrack(index, track, file.fps)]),
      );
      setForcedOnIds(new Set([...initialRedactTrackIds].filter((id) => underSavedBoxes.has(id))));
      setEditStyle(initialDefaults.style);
      setEditStrength(initialDefaults.strength);
      setEditPadding(initialDefaults.padding);
      resetCustomTracks(initialCustomTracks, initialUnredactTracks);
      setDrawKind("redact");
      setShortOffIds(null);
      setBulkMessage(null);
      setDragStart(null);
      setDragCurrent(null);
      setFocused(null);
      setSelectedTrackIndex(null);
      setCurrentFrame(frameAtTime(videoRef.current?.currentTime ?? 0, file.fps));
      switchSource(true);
      setIsEditing(true);
    } catch (err) {
      const message = err instanceof Error ? err.message : "Failed to load track boxes";
      onError?.(message);
    } finally {
      setIsLoadingTracks(false);
    }
  };

  const handleCancel = () => {
    setIsEditing(false);
    switchSource(false);
    setFrameBoxes(null);
    setForcedOnIds(new Set());
    setHoveredIndex(null);
    setDrawKind("redact");
    setShortOffIds(null);
    setBulkMessage(null);
    setDragStart(null);
    setDragCurrent(null);
    resetCustomTracks(initialCustomTracks, initialUnredactTracks);
  };

  const hasChanges = useMemo(() => {
    if (editStyle !== initialDefaults.style) return true;
    if (editStyle !== "blackout" && editStrength !== initialDefaults.strength) return true;
    if (Math.abs(editPadding - initialDefaults.padding) > 0.001) return true;
    if (effectiveRedactIds.size !== initialRedactTrackIds.size) return true;
    for (const id of initialRedactTrackIds) {
      if (!effectiveRedactIds.has(id)) return true;
    }
    if (JSON.stringify(redactCustomTracks) !== JSON.stringify(initialCustomTracks)) return true;
    if (JSON.stringify(unredactCustomTracks) !== JSON.stringify(initialUnredactTracks)) return true;
    return false;
  }, [
    editStyle,
    editStrength,
    editPadding,
    effectiveRedactIds,
    initialDefaults,
    initialRedactTrackIds,
    redactCustomTracks,
    initialCustomTracks,
    unredactCustomTracks,
    initialUnredactTracks,
  ]);

  const toggleTrackId = (trackId: number) => {
    setBulkMessage(null);
    setRedactTrackIds((prev) => {
      const next = new Set(prev);
      if (next.has(trackId)) {
        next.delete(trackId);
      } else {
        next.add(trackId);
      }
      return next;
    });
  };

  /**
   * One bulk toggle: when `offIds` is null, turns off the redacted tracks in `ids` and remembers them; otherwise
   * turns exactly the remembered tracks back on, leaving every other edit as it is.
   */
  const toggleBulk = (ids: Set<number>, offIds: Set<number> | null, setOffIds: (next: Set<number> | null) => void) => {
    if (offIds) {
      setRedactTrackIds((prev) => new Set([...prev, ...offIds]));
      setOffIds(null);
      return;
    }
    const changed = new Set([...ids].filter((id) => effectiveRedactIds.has(id)));
    if (changed.size === 0) return;
    setRedactTrackIds((prev) => new Set([...prev].filter((id) => !changed.has(id))));
    setOffIds(changed);
  };

  /**
   * Toggles a track from its box or list row. A track under an Unredact box is turned back on (or off again) by itself,
   * overriding the box for that track only: the user looked and decided.
   */
  const toggleUnlessUnredacted = (trackId: number) => {
    if (unredactTrackIds.has(trackId)) {
      setBulkMessage(null);
      setRedactTrackIds((prev) => new Set([...prev, trackId]));
      setForcedOnIds((prev) => {
        const next = new Set(prev);
        if (next.has(trackId)) next.delete(trackId);
        else next.add(trackId);
        return next;
      });
      return;
    }
    toggleTrackId(trackId);
    // After the toggle, which clears the message: say why the Unredact box around it did not turn it off.
    const miss = unredactMisses.get(trackId);
    if (miss) setBulkMessage(miss.text);
  };

  const handleToggleRedactIndex = (index: number) => {
    const trackId = detections[index]?.trackId;
    if (typeof trackId === "number") {
      toggleUnlessUnredacted(trackId);
    }
  };

  const handleApply = async () => {
    if (!hasChanges || isSubmitting) return;
    setIsSubmitting(true);
    try {
      const res = await editVideoJob(job.id, {
        redactTrackIds: Array.from(effectiveRedactIds).sort((a, b) => a - b),
        customTracks: redactCustomTracks,
        unredactTracks: unredactCustomTracks,
        style: editStyle,
        strength: editStyle !== "blackout" ? editStrength : undefined,
        padding: editPadding,
      });
      setIsEditing(false);
      setFrameBoxes(null);
      setForcedOnIds(new Set());
      setDrawKind("redact");
      setShortOffIds(null);
      setBulkMessage(null);
      setDragStart(null);
      setDragCurrent(null);
      switchSource(false);
      onSelectJob?.(res.job.id);
      await onRefresh?.();
    } catch (err) {
      const message = err instanceof Error ? err.message : "Failed to apply video edits";
      onError?.(message);
    } finally {
      setIsSubmitting(false);
    }
  };

  // Tracks the backend flagged for review (low confidence, or a gap where the redaction may have been lost), earliest
  // first. `detections` for a video are its tracks; trackId is only set for those, so images' detections are skipped.
  const reviewTracks = useMemo(
    () =>
      detections
        .filter((track) => track.reviewReasons.length > 0 && track.trackId !== undefined)
        .sort((a, b) => (a.startMs ?? 0) - (b.startMs ?? 0)),
    [detections],
  );
  const seekPaused = (video: HTMLVideoElement, targetSeconds: number) => {
    if (video.readyState < 1 || (videoSrc && video.currentSrc !== videoSrc)) {
      resumeAt.current = { time: targetSeconds, playing: false };
    }
    video.currentTime = targetSeconds;
  };

  /**
   * Brings the video on screen, selects the track's row in the Edit list, and pauses on the frame nearest `ms` where the
   * model saw the track, with its box outlined (see trackDetectionNearFrame: a gap lands on its last sighting).
   */
  const jumpToTrack = async (track: Detection, ms: number) => {
    const video = videoRef.current;
    if (!video) return;
    const seq = ++jumpSeqRef.current;
    video.pause?.();
    setFocused(null);
    scrollIntoViewGently(viewerRef.current, "nearest");
    const index =
      typeof track.trackId === "number" ? (trackIndexById.get(track.trackId) ?? -1) : detections.indexOf(track);
    if (index >= 0) setSelectedTrackIndex(index);
    let file: TrackBoxesFile | null = null;
    if (typeof track.trackId === "number" && canEdit) {
      try {
        file = await loadTrackFile();
      } catch {
        // No boxes: the jump still happens, just without a box drawn.
      }
    }
    if (seq !== jumpSeqRef.current || videoRef.current !== video) return;
    if (!file || !(file.fps > 0) || typeof track.trackId !== "number") {
      seekPaused(video, ms / 1000);
      return;
    }
    const hit = trackDetectionNearFrame(file, track.trackId, frameAtTime(ms / 1000, file.fps));
    const frame = hit?.frame ?? frameAtTime(ms / 1000, file.fps);
    seekPaused(video, (frame + SEEK_INTO_FRAME) / file.fps);
    if (hit) setFocused({ box: hit.box, frame });
  };

  useEffect(() => {
    if (!jumpRequest || jumpRequest.seq === lastHandledJumpSeqRef.current) return;
    if (!completed || !videoSrc || !videoRef.current) return;
    const index = trackIndexById.get(jumpRequest.trackId);
    if (index === undefined) return;
    const track = detections[index];
    lastHandledJumpSeqRef.current = jumpRequest.seq;
    void jumpToTrack(track, track.bestFrameMs ?? track.startMs ?? 0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jumpRequest, completed, videoSrc, trackIndexById, detections]);

  // Every flagged track, unflagged ones included: the list's Needs review view.
  const reviewIndices = useMemo(
    () => new Set(reviewTracks.map((track) => detections.indexOf(track))),
    [reviewTracks, detections],
  );

  /**
   * Next flagged (button and N key): jumps to the next flagged track after the selected one that the user has not
   * unflagged, in time order, wrapping round, and shows the Needs review list.
   */
  const nextFlagged = () => {
    const position = reviewTracks.findIndex((track) => detections.indexOf(track) === selectedTrackIndex);
    for (let step = 1; step <= reviewTracks.length; step++) {
      const track = reviewTracks[(position + step) % reviewTracks.length];
      if (typeof track.trackId === "number" && !review.reviewedTrackIds.has(track.trackId)) {
        setListView("review");
        void jumpToTrack(track, flaggedMs(track));
        return;
      }
    }
    setBulkMessage(reviewTracks.length > 0 ? "Every flagged track is unflagged." : "No tracks are flagged.");
  };
  nextFlaggedRef.current = nextFlagged;
  // Outside Edit mode the list only ever shows Needs review.
  const showingReview = !isEditing || listView === "review";

  // Flagged tracks the user has not unflagged yet.
  const unreviewedCount = reviewTracks.filter(
    (track) => typeof track.trackId === "number" && !review.reviewedTrackIds.has(track.trackId),
  ).length;
  // A track the user unflagged loses its warning; its notes stay, greyed, and Flagged part still goes there.
  const listDetections = useMemo(
    () =>
      detections.map((track) =>
        typeof track.trackId === "number" && review.reviewedTrackIds.has(track.trackId)
          ? { ...track, reviewReasons: [], needsReview: false, lowConfidence: false }
          : track,
      ),
    [detections, review.reviewedTrackIds],
  );

  /** Where a track's flagged stretch starts, or its start when nothing is flagged. */
  const flaggedMs = (track: Detection) => track.flaggedStartMs ?? track.startMs ?? 0;

  const currentMs = msAtFrame(currentFrame, fps);

  // Redacted tracks an Unredact box seems to hold but does not turn off, with why and the first frame that shows it:
  // those living mostly inside a box, plus any sitting fully inside one on this frame. The rule looks at a track's
  // whole life, which the frame on screen does not show, so the list and the video say it instead.
  const unredactMisses = useMemo(() => {
    const misses = new Map<number, { text: string; frame: number }>();
    if (!frameBoxes) return misses;
    customTracks.forEach((track, index) => {
      if (track.kind !== "unredact") return;
      const area = customTrackBoxAt(track, currentMs);
      const onThisFrame = activeFrameBoxes
        .filter(({ box }) => area && box[0] >= area[0] && box[1] >= area[1] && box[2] <= area[2] && box[3] <= area[3])
        .map(({ trackId }) => trackId);
      for (const trackId of new Set([...nearMissByBox[index], ...onThisFrame])) {
        if (misses.has(trackId) || unredactByBox[index].has(trackId) || !effectiveRedactIds.has(trackId)) continue;
        const miss = unredactMiss(frameBoxes, track, fps, trackId);
        if (!miss) continue;
        const text =
          miss.reason === "time"
            ? `Still redacted: also seen before or after Unredact #${index + 1}'s time.`
            : `Still redacted: sticks out of Unredact #${index + 1} on some frames.`;
        misses.set(trackId, { text, frame: miss.frame });
      }
    });
    return misses;
  }, [activeFrameBoxes, customTracks, nearMissByBox, unredactByBox, effectiveRedactIds, frameBoxes, fps, currentMs]);

  // The same, per list index, for the rows' notes.
  const missNotes = useMemo(() => {
    const notes = new Map<number, string>();
    for (const [trackId, miss] of unredactMisses) {
      const index = trackIndexById.get(trackId);
      if (index !== undefined) notes.set(index, miss.text);
    }
    return notes;
  }, [unredactMisses, trackIndexById]);

  // Edit mode lists the tracks on this frame, plus the selected one so its buttons stay reachable after a jump.
  const listedTrackIndices = useMemo(() => {
    if (selectedTrackIndex === null) return visibleTrackIndices;
    return new Set([...visibleTrackIndices, selectedTrackIndex]);
  }, [visibleTrackIndices, selectedTrackIndex]);

  /** Selects a drawn box and moves the paused player to one of its keyframes (the row's ‹ › buttons). */
  const jumpToKeyframe = (index: number, ms: number) => {
    selectCustomTrack(index);
    const video = videoRef.current;
    if (!video) return;
    video.pause?.();
    video.currentTime = ms / 1000;
  };

  /**
   * Selects a drawn box from the stage and pauses playback.
   * Why: a playing video would make the box drift under the pointer, so editing always happens on a still frame.
   */
  const selectDrawnBox = (index: number) => {
    videoRef.current?.pause?.();
    selectCustomTrack(index);
  };

  /**
   * Deselects when the pointer goes down on empty video space.
   * Why: clicking outside a box is the CVAT-style way to leave editing, while a box or track box handles its own click.
   */
  const handleFramePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest(".detection-box")) return;
    selectCustomTrack(null);
  };

  /** Starts a drag on the draw area: remembers where it began and captures the pointer so the drag survives leaving it. */
  const handleDrawPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    videoRef.current?.pause?.();
    const point = localPointerPosition(e);
    setDragStart(point);
    setDragCurrent(point);
    e.currentTarget.setPointerCapture?.(e.pointerId);
  };

  /** Follows the drag so the preview box under the pointer grows with it. */
  const handleDrawPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragStart) return;
    setDragCurrent(localPointerPosition(e));
  };

  /**
   * Ends the drag: turns it into a box in video pixels and starts a new drawn box of the current kind (Redact or
   * Unredact) at the frame on screen.
   * A drag under MIN_DRAWN_BOX_PX on either side is a click and does nothing.
   *
   * Why the stage-size fallback to the video size: an unmeasured stage (empty rect, as in happy-dom) has no size, and
   * the pointer positions are then already video pixels (see localPointerPosition), so a 1:1 scale is right.
   */
  const handleDrawPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragStart || !summary.size) {
      setDragStart(null);
      setDragCurrent(null);
      return;
    }
    // Scale against the whole video frame, the box the video picture fills.
    const rect = (e.currentTarget.parentElement ?? e.currentTarget).getBoundingClientRect();
    const end = localPointerPosition(e);
    const stageWidth = rect.width > 0 ? rect.width : summary.size.width;
    const stageHeight = rect.height > 0 ? rect.height : summary.size.height;

    const box = stageCoordsToPixelBox(dragStart, end, { width: stageWidth, height: stageHeight }, summary.size);
    if (box[2] - box[0] >= MIN_DRAWN_BOX_PX && box[3] - box[1] >= MIN_DRAWN_BOX_PX) {
      if (!isSubmitting) {
        drawBox(currentMs, box, summary.durationMs ?? currentMs, drawKind);
      }
    }
    setDragStart(null);
    setDragCurrent(null);
  };

  // The big area: the player, or why there is no player yet (processing, failed, or still loading the signed URL).
  let stage: ReactNode;
  if (completed && videoSrc) {
    stage = (
      <div className="comparison">
        {/* The frame is sized to the video's own aspect ratio so the overlay below lines up with the picture. */}
        <div
          className="video-frame"
          style={summary.size ? { aspectRatio: `${summary.size.width} / ${summary.size.height}` } : undefined}
          onPointerDown={isEditing ? handleFramePointerDown : undefined}
        >
          <video
            ref={attachVideo}
            onPlay={() => {
              setFocused(null);
              setIsPlaying(true);
            }}
            onPause={() => setIsPlaying(false)}
            onLoadedMetadata={restorePosition}
            onError={handleVideoError}
            // Edit mode has its own player bar under the video, so the picture is free to draw on edge to edge.
            controls={!isEditing}
            preload="metadata"
            src={videoSrc}
            aria-label={`${showOriginal ? "Original" : "Redacted"} ${job.originalFilename}`}
          >
            Your browser does not support video playback.
          </video>
          {isEditing && summary.size && (
            <div className="detection-overlay detection-overlay-editing" data-testid="detection-overlay">
              {activeFrameBoxes.map((entry) => {
                const index = trackIndexById.get(entry.trackId);
                if (index === undefined) return null;
                const { left, top, width, height } = boxToPercent(entry.box, summary.size!.width, summary.size!.height);
                const isChecked = effectiveRedactIds.has(entry.trackId);
                const variantClass = isChecked ? "detection-box-redacted" : "detection-box-whitelisted";
                const isHovered = hoveredIndex === index;
                const miss = unredactMisses.get(entry.trackId)?.text;

                // On a busy frame the tag and checkbox of one box covered the box under it, so nothing sits on top
                // now: the box itself is the checkbox, hovering (on the video or in the list) raises it above the
                // others, and the list's checkbox can still reach a box that is fully covered.
                return (
                  <div
                    key={`track-box-${entry.trackId}`}
                    className={`detection-box ${variantClass} ${isHovered ? "is-highlighted" : ""} ${
                      miss ? "is-unredact-miss" : ""
                    }`.trim()}
                    title={miss}
                    style={{
                      left: `${left}%`,
                      top: `${top}%`,
                      width: `${width}%`,
                      height: `${height}%`,
                    }}
                    role="checkbox"
                    aria-checked={isChecked}
                    aria-label={`Redact track #${index + 1}`}
                    tabIndex={0}
                    onMouseDown={keepFocusOnPage}
                    data-testid={`detection-box-${index}`}
                    onClick={() => toggleUnlessUnredacted(entry.trackId)}
                    onKeyDown={(e) => {
                      if (e.key === " " || e.key === "Enter") {
                        e.preventDefault();
                        toggleUnlessUnredacted(entry.trackId);
                      }
                    }}
                    onMouseEnter={() => setHoveredIndex(index)}
                    onMouseLeave={() => setHoveredIndex(null)}
                  >
                    <span className="detection-box-label">#{index + 1}</span>
                  </div>
                );
              })}
              {customTracks.map((track, index) => {
                const box = customTrackBoxAt(track, currentMs);
                if (!box) return null;
                const label = `${track.kind === "unredact" ? "Unredact " : "+"}${index + 1}`;
                if (selectedCustomIndex === index) {
                  return (
                    <EditableBox
                      key={`drawn-box-${index}`}
                      box={box}
                      naturalSize={summary.size!}
                      variant={track.kind}
                      label={label}
                      ariaLabel={`Drawn box ${index + 1}`}
                      onChange={(next) => setBoxAt(index, currentMs, next)}
                      onDelete={() => removeCustomTrack(index)}
                      deleteLabel={`Remove drawn box ${index + 1}`}
                    />
                  );
                }
                const { left, top, width, height } = boxToPercent(box, summary.size!.width, summary.size!.height);

                return (
                  <div
                    key={`drawn-box-${index}`}
                    className={`detection-box ${DRAWN_BOX_CLASS[track.kind]}`}
                    style={{
                      left: `${left}%`,
                      top: `${top}%`,
                      width: `${width}%`,
                      height: `${height}%`,
                    }}
                    role="button"
                    aria-label={`Select drawn box ${index + 1}`}
                    tabIndex={0}
                    onMouseDown={keepFocusOnPage}
                    data-testid={`drawn-box-${index}`}
                    onClick={() => selectDrawnBox(index)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        selectDrawnBox(index);
                      }
                    }}
                  >
                    <span className="detection-box-label">{label}</span>
                  </div>
                );
              })}
            </div>
          )}
          {/* Always on in Edit mode, as on images: drag on the picture to draw. It sits under the boxes so they
              stay clickable; the player's controls are in the bar under the video, so it covers the whole picture. */}
          {isEditing && (
            <div
              className={`stage-draw-area video-draw-area ${drawKind === "unredact" ? "is-unredact-mode" : ""}`.trim()}
              data-testid="stage-draw-area"
              onPointerDown={handleDrawPointerDown}
              onPointerMove={handleDrawPointerMove}
              onPointerUp={handleDrawPointerUp}
            >
              {dragStart && dragCurrent && (
                <div
                  className={`detection-box ${DRAWN_BOX_CLASS[drawKind]} stage-drag-preview`}
                  style={{
                    left: `${Math.min(dragStart.x, dragCurrent.x)}px`,
                    top: `${Math.min(dragStart.y, dragCurrent.y)}px`,
                    width: `${Math.abs(dragCurrent.x - dragStart.x)}px`,
                    height: `${Math.abs(dragCurrent.y - dragStart.y)}px`,
                  }}
                />
              )}
            </div>
          )}
          {/* Box overlay: an SVG whose coordinate system is the video's pixels, so the Engine's box (also in video
              pixels) is drawn as-is and scales with the player. */}
          {focused && summary.size && (!isEditing || currentFrame === focused.frame) && (
            <svg
              className="video-box-overlay"
              viewBox={`0 0 ${summary.size.width} ${summary.size.height}`}
              aria-hidden="true"
            >
              <rect
                x={focused.box[0]}
                y={focused.box[1]}
                width={focused.box[2] - focused.box[0]}
                height={focused.box[3] - focused.box[1]}
              />
            </svg>
          )}
        </div>
      </div>
    );
  } else if (job.status === "FAILED") {
    stage = (
      <div className="viewer-empty">
        <strong>This video failed processing.</strong>
        {job.error && (
          <p className="failure-detail">
            {job.error.code && <span className="failure-code">{job.error.code}</span>}
            {job.error.code && formatJobErrorMessage(job.error) ? ": " : ""}
            {formatJobErrorMessage(job.error)}
          </p>
        )}
      </div>
    );
  } else if (completed) {
    stage = (
      <div className="viewer-empty">
        {loading && !error
          ? `Loading ${showOriginal ? "original video" : "video result"}…`
          : `${showOriginal ? "Original video" : "Video result"} is unavailable.`}
      </div>
    );
  } else {
    stage = <div className="viewer-empty">Result will appear here when processing completes.</div>;
  }

  return (
    <div className="result-viewer" ref={viewerRef}>
      <div className="viewer-head">
        <div>
          <span className="section-kicker">VIDEO RESULT</span>
          <h3>{job.originalFilename}</h3>
        </div>
        <div className="result-actions">
          {job.status === "FAILED" && (
            <button type="button" className="secondary-button" onClick={() => onRetry(job)}>
              Retry job
            </button>
          )}
          {completed && reviewTracks.length > 0 && !isEditing && (
            <ReviewedCheckbox checked={review.reviewed} onChange={review.setReviewed} />
          )}
          {canEdit && !isEditing && (
            <button
              type="button"
              className="primary-button"
              onClick={() => void handleStartEdit()}
              disabled={isLoadingTracks || editRunning || !detectionsReady}
            >
              {editRunning ? "Rendering your last edit…" : isLoadingTracks ? "Loading tracks…" : "Edit redaction"}
            </button>
          )}
          {isEditing && (
            <>
              <button type="button" className="secondary-button" onClick={handleCancel} disabled={isSubmitting}>
                Cancel
              </button>
              <button
                type="button"
                className="primary-button"
                onClick={() => void handleApply()}
                disabled={!hasChanges || isSubmitting}
              >
                {isSubmitting ? "Applying..." : "Apply"}
              </button>
            </>
          )}
        </div>
      </div>

      {isEditing && (
        <div className="field-group edit-controls">
          <RedactionStyleControls
            style={editStyle}
            strength={editStrength}
            disabled={isSubmitting}
            onChange={(style, strength) => {
              setEditStyle(style);
              setEditStrength(strength);
            }}
          />
          <RedactionPaddingSlider
            padding={editPadding}
            disabled={isSubmitting}
            onChange={(padding) => {
              setEditPadding(padding);
            }}
          />
        </div>
      )}

      {stage}
      {isEditing && completed && videoSrc && (
        <div className="player-bar">
          <button
            type="button"
            className="ghost-button icon-button"
            aria-label={isPlaying ? "Pause" : "Play"}
            onMouseDown={keepFocusOnPage}
            onClick={() => runPlayerAction({ kind: "toggle-play" })}
          >
            {isPlaying ? <PauseIcon aria-hidden /> : <PlayIcon aria-hidden />}
          </button>
          <button
            type="button"
            className="ghost-button icon-button"
            aria-label="Previous frame"
            onMouseDown={keepFocusOnPage}
            onClick={() => runPlayerAction({ kind: "frame", delta: -1 })}
          >
            <CaretLeftIcon aria-hidden />
          </button>
          <button
            type="button"
            className="ghost-button icon-button"
            aria-label="Next frame"
            onMouseDown={keepFocusOnPage}
            onClick={() => runPlayerAction({ kind: "frame", delta: 1 })}
          >
            <CaretRightIcon aria-hidden />
          </button>
          <input
            type="range"
            aria-label="Seek"
            min={0}
            max={Math.max(0, frameAtTime((summary.durationMs ?? 0) / 1000, fps) - 1)}
            value={currentFrame}
            onChange={(e) => {
              const video = videoRef.current;
              if (!video) return;
              video.pause?.();
              video.currentTime = (Number(e.target.value) + SEEK_INTO_FRAME) / fps;
            }}
            // Hands focus back after a drag, so the frame and play keys work again (a focused slider keeps them).
            onPointerUp={(e) => e.currentTarget.blur()}
          />
          <span className="player-time">
            {formatClock(currentMs)} / {formatClock(summary.durationMs ?? 0)}
          </span>
        </div>
      )}
      {isEditing && (
        <>
          <div className="viewer-controls">
            {/* One button that names the current mode and switches it; its colour matches the boxes it draws. */}
            <button
              type="button"
              className={`secondary-button draw-kind-button is-${drawKind}`}
              disabled={isSubmitting}
              onClick={() => {
                selectCustomTrack(null);
                setDrawKind((kind) => (kind === "redact" ? "unredact" : "redact"));
              }}
            >
              {drawKind === "redact" ? "Drawing: Redact" : "Drawing: Unredact"}
            </button>
            <span className="preview-note">
              {drawKind === "redact"
                ? "Drag on the video to add blur. Moving a box on another frame adds a keyframe."
                : "Drag around tracks to turn them off. A track counts only if it stays inside the box for its whole life."}
            </span>
            <button
              type="button"
              className="secondary-button"
              disabled={reviewTracks.length === 0}
              onMouseDown={keepFocusOnPage}
              onClick={nextFlagged}
            >
              Next flagged ›
            </button>
          </div>
          <div className="viewer-controls">
            {/* One sentence: what it turns off, how many, and the button; after it, how to turn them back on. */}
            {shortOffIds === null ? (
              <label className="inline-number-field">
                Turn off tracks seen on
                <input
                  type="number"
                  min={1}
                  max={MAX_SHORT_TRACK_FRAMES}
                  value={shortFrames}
                  onChange={(e) => setShortFrames(clampInput(e.target.value, 1, MAX_SHORT_TRACK_FRAMES, shortFrames))}
                />
                frames or fewer ({shortTrackIds.size} {shortTrackIds.size === 1 ? "track" : "tracks"})
                <button
                  type="button"
                  className="secondary-button"
                  aria-label={`Turn off ${shortTrackIds.size} short tracks`}
                  disabled={isSubmitting || shortTrackIds.size === 0}
                  onClick={() => toggleBulk(shortTrackIds, shortOffIds, setShortOffIds)}
                >
                  Turn off
                </button>
              </label>
            ) : (
              <span className="inline-number-field">
                {shortOffIds.size} tracks seen on {shortFrames} frames or fewer are turned off.
                <button
                  type="button"
                  className="secondary-button"
                  aria-label={`Turn ${shortOffIds.size} short tracks back on`}
                  disabled={isSubmitting}
                  onClick={() => toggleBulk(shortTrackIds, shortOffIds, setShortOffIds)}
                >
                  Turn back on
                </button>
              </span>
            )}
            <span role="status" className="preview-note">
              {bulkMessage}
            </span>
          </div>
          <p className="preview-note">
            Keys: <kbd>,</kbd> <kbd>.</kbd> one frame · <kbd>←</kbd> <kbd>→</kbd> 1 second · <kbd>Space</kbd> play or
            pause · <kbd>N</kbd> next flagged · <kbd>Esc</kbd> deselect
          </p>
        </>
      )}

      <div className="viewer-meta">
        <span>
          {job.stage ?? "Waiting"} · {job.progress}%
        </span>
        {completed && (
          <>
            {!isEditing && (
              <button type="button" className="ghost-button" aria-pressed={showOriginal} onClick={toggleOriginal}>
                {showOriginal ? "Show redacted" : "Show original"}
              </button>
            )}
            <a
              href="#"
              className="ghost-button"
              onClick={(event) => {
                event.preventDefault();
                void openJobOriginal(job.id);
              }}
            >
              <ArrowSquareOutIcon aria-hidden="true" />
              Open original
            </a>
            <button type="button" className="ghost-button" onClick={() => void downloadJobResult(job.id)}>
              <DownloadSimpleIcon aria-hidden="true" />
              Download result
            </button>
          </>
        )}
        {summary.details && <span>{summary.details}</span>}
        {completed && !canEdit && <small>Processed before video editing existed. Rerun it to edit.</small>}
      </div>

      {/* The right-hand list. In Edit mode it shows the tracks on this frame or, as Needs review, every flagged track;
          outside Edit mode only Needs review. Both are the same list, so rows look and work the same. */}
      {(isEditing || (completed && reviewTracks.length > 0)) && (
        <div className="detection-pane">
          {isEditing ? (
            <div className="list-views">
              <button
                type="button"
                className="ghost-button"
                aria-pressed={listView === "frame"}
                onClick={() => setListView("frame")}
              >
                This frame
              </button>
              <button
                type="button"
                className="ghost-button"
                aria-pressed={listView === "review"}
                onClick={() => setListView("review")}
              >
                Needs review ({unreviewedCount})
              </button>
            </div>
          ) : (
            <h4 className="list-views">Needs review ({unreviewedCount})</h4>
          )}
          <DetectionList
            detections={listDetections}
            isEditing={isEditing}
            redactIndices={redactIndices}
            onToggleRedact={handleToggleRedactIndex}
            visibleIndices={showingReview ? reviewIndices : listedTrackIndices}
            emptyMessage={showingReview ? "No tracks are flagged." : undefined}
            hoveredIndex={hoveredIndex}
            onHoverDetection={setHoveredIndex}
            selectedIndex={selectedTrackIndex}
            onSelectDetection={(index) => setSelectedTrackIndex((current) => (current === index ? null : index))}
            extraNotes={missNotes}
            renderDetectionActions={(index) => {
              const track = detections[index];
              if (!track) return null;
              const trackId = track.trackId;
              const miss = typeof trackId === "number" ? unredactMisses.get(trackId) : undefined;
              const isFlagged = typeof trackId === "number" && track.reviewReasons.length > 0;
              return (
                <>
                  <button type="button" className="ghost-button" onClick={() => jumpToTrack(track, track.startMs ?? 0)}>
                    Start
                  </button>
                  {track.flaggedStartMs !== undefined && (
                    <button type="button" className="ghost-button" onClick={() => jumpToTrack(track, flaggedMs(track))}>
                      Flagged part
                    </button>
                  )}
                  {miss && (
                    <button
                      type="button"
                      className="ghost-button"
                      onClick={() => jumpToTrack(track, msAtFrame(miss.frame, fps))}
                    >
                      Where it sticks out
                    </button>
                  )}
                  {isFlagged && (
                    <button type="button" className="ghost-button" onClick={() => review.toggleTrack(trackId)}>
                      {review.reviewedTrackIds.has(trackId) ? "Flag" : "Unflag"}
                    </button>
                  )}
                </>
              );
            }}
            addedBoxes={
              showingReview
                ? undefined
                : customTracks.map((track, index) => {
                    const firstMs = track.keyframes[0]?.ms ?? 0;
                    const span = `${formatClock(firstMs)}–${formatClock(track.endMs)} · ${track.keyframes.length} keyframes`;
                    const covered = [...unredactByBox[index]].filter(
                      (id) => redactTrackIds.has(id) && !forcedOnIds.has(id),
                    ).length;
                    return {
                      box: track.keyframes[0]?.box ?? [0, 0, 0, 0],
                      kind: track.kind,
                      detail:
                        track.kind === "unredact"
                          ? `${span} · turns off ${covered} ${covered === 1 ? "track" : "tracks"}`
                          : span,
                    };
                  })
            }
            onRemoveAddedBox={removeCustomTrack}
            selectedAddedIndex={selectedCustomIndex}
            onSelectAddedBox={(index) => {
              if (index === null) {
                selectCustomTrack(null);
                return;
              }
              selectCustomTrack(index);
              // Seek only when the box is not on this frame. Why: seeking a large video decodes from the previous
              // key frame of the encoding, which is the slow part of Select, and is pointless if the box is visible.
              const track = customTracks[index];
              const video = videoRef.current;
              if (track && video && !customTrackBoxAt(track, currentMs)) {
                video.pause?.();
                video.currentTime = (track.keyframes[0]?.ms ?? 0) / 1000;
              }
            }}
            keepFocusOnPage
            renderAddedActions={(index) => {
              const track = customTracks[index];
              if (!track) return null;
              const lastMs = track.keyframes[track.keyframes.length - 1]?.ms ?? 0;
              const hasKeyframeHere = track.keyframes.some((kf) => kf.ms === currentMs);
              const previousMs = adjacentKeyframeMs(track, currentMs, -1);
              const nextMs = adjacentKeyframeMs(track, currentMs, 1);
              const endsHere = track.endMs === currentMs;
              return (
                <>
                  <button
                    type="button"
                    className="ghost-button icon-button"
                    aria-label="Previous keyframe"
                    disabled={previousMs === null}
                    onClick={() => previousMs !== null && jumpToKeyframe(index, previousMs)}
                  >
                    <CaretLeftIcon aria-hidden />
                  </button>
                  <button
                    type="button"
                    className="ghost-button icon-button"
                    aria-label="Next keyframe"
                    disabled={nextMs === null}
                    onClick={() => nextMs !== null && jumpToKeyframe(index, nextMs)}
                  >
                    <CaretRightIcon aria-hidden />
                  </button>
                  {/* Says when it already ends on this frame, and why it can't before the last keyframe. */}
                  <button
                    type="button"
                    className="ghost-button"
                    aria-pressed={endsHere}
                    disabled={currentMs < lastMs || endsHere}
                    title={currentMs < lastMs ? "Step past the box's last keyframe to end it here." : undefined}
                    onClick={() => endCustomTrackAt(index, currentMs)}
                  >
                    {endsHere ? `Ends here (${formatClock(currentMs)})` : "End here"}
                  </button>
                  {selectedCustomIndex === index && hasKeyframeHere && track.keyframes.length > 1 && (
                    <button
                      type="button"
                      className="ghost-button"
                      onClick={() => removeCustomKeyframe(index, currentMs)}
                    >
                      Remove keyframe here
                    </button>
                  )}
                </>
              );
            }}
          />
        </div>
      )}

      {/* Totals from the Engine's summary, plus how many flagged tracks are still flagged. */}
      {summary.counts.length > 0 && (
        <div className="report-metrics">
          {[...summary.counts, ...(completed ? [["Needs review", unreviewedCount] as [string, number]] : [])].map(
            ([label, value]) => (
              <div key={label}>
                <span>{label}</span>
                <strong>{value}</strong>
              </div>
            ),
          )}
        </div>
      )}
    </div>
  );
}

const COUNT_LABELS: Array<[string, string]> = [
  ["faceTracks", "Face tracks"],
  ["plateTracks", "Plate tracks"],
  ["redactedTracks", "Redacted"],
  ["whitelistedFaceTracks", "Allow-listed faces"],
  ["whitelistedPlateTracks", "Allow-listed plates"],
];

/**
 * The pointer's position relative to the draw area's top-left corner, in screen pixels.
 *
 * Why the fallback to clientX / clientY: an unmeasured stage (empty rect, as in happy-dom tests) has no offset to
 * subtract, so the raw position is used, the same rule as the image editor's draw handlers.
 */
/** Box style per drawn kind: dashed (drawn by the user, unlike the model's solid boxes), blue Redact or amber Unredact. */
const DRAWN_BOX_CLASS: Record<DrawKind, string> = {
  redact: "detection-box-redacted detection-box-drawn",
  unredact: "detection-box-unredact detection-box-drawn",
};

/**
 * Reads a number input as a whole number within [min, max]. Why the fallback: while the field is being retyped it is
 * briefly empty, and keeping the last value avoids a count of 0 flashing on the buttons.
 */
function clampInput(raw: string, min: number, max: number, fallback: number): number {
  const value = Math.round(Number(raw));
  if (raw.trim() === "" || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

function localPointerPosition(e: React.PointerEvent<HTMLElement>): { x: number; y: number } {
  const rect = e.currentTarget.getBoundingClientRect();
  return {
    x: rect.width > 0 ? e.clientX - rect.left : e.clientX,
    y: rect.height > 0 ? e.clientY - rect.top : e.clientY,
  };
}

/**
 * Turns the Engine's video summary into one line of video details and a few labelled counts. The per-track list
 * stays out of the page: a street video easily has hundreds of tracks and it is not readable as raw data.
 */
function readSummary(job: Job): {
  details: string;
  size: { width: number; height: number } | null;
  durationMs: number | null;
  counts: Array<[string, number]>;
} {
  const summary = job.resultSummary ?? {};
  const video = (summary.video ?? {}) as Record<string, unknown>;
  const counts = (summary.counts ?? {}) as Record<string, unknown>;

  const parts: string[] = [];
  if (typeof video.width === "number" && typeof video.height === "number") parts.push(`${video.width}×${video.height}`);
  if (typeof video.fps === "number") parts.push(`${Math.round(video.fps * 100) / 100} fps`);
  if (typeof video.durationMs === "number") parts.push(`${(video.durationMs / 1000).toFixed(1)} s`);

  const size =
    typeof video.width === "number" && typeof video.height === "number"
      ? { width: video.width, height: video.height }
      : null;

  const durationMs = typeof video.durationMs === "number" ? video.durationMs : null;

  return {
    size,
    durationMs,
    details: parts.join(" · "),
    counts: COUNT_LABELS.flatMap(([key, label]): Array<[string, number]> =>
      typeof counts[key] === "number" ? [[label, counts[key] as number]] : [],
    ),
  };
}

/**
 * Stops a mouse click from focusing a box on the video. Why: a focused box takes Space for itself, so after clicking
 * a box Space would toggle that box again instead of playing the video. Keyboard users still reach boxes with Tab.
 */
function keepFocusOnPage(e: React.MouseEvent) {
  e.preventDefault();
}
