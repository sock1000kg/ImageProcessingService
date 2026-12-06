/**
 * State hook managing user-drawn CVAT-style keyframe tracks during video Edit mode.
 */
import { useCallback, useState } from "react";
import { CustomTrack } from "../types";
import {
  DrawKind,
  DrawnTrack,
  MAX_CUSTOM_TRACKS,
  MAX_KEYFRAMES_PER_TRACK,
  withKeyframe,
  withoutKeyframe,
} from "../video-tracks";

export interface UseCustomTracksResult {
  /** The user's drawn boxes, each with its keyframes, end time and kind (redact ones are Contract §2D `customTracks`). */
  tracks: DrawnTrack[];
  /** The drawn box being edited; null when none is selected. New drags always start a new box, not a keyframe here. */
  selectedIndex: number | null;
  /** Replaces every drawn box with the job's saved Redact and Unredact boxes and clears the selection (Edit mode opening or Cancel). */
  reset: (initial: CustomTrack[], initialUnredact?: CustomTrack[]) => void;
  /** Starts a new drawn box held to `durationMs` and selects it; never touches the previously selected box. */
  drawBox: (ms: number, box: [number, number, number, number], durationMs: number, kind?: DrawKind) => void;
  /** Puts `box` as a keyframe at `ms` on an existing drawn box, which is how moving a box on another frame works. */
  setBoxAt: (index: number, ms: number, box: [number, number, number, number]) => void;
  /** Selects a drawn box, or clears the selection with null. */
  select: (index: number | null) => void;
  /** Deletes a drawn box and keeps the selection pointing at the same box (or clears it). */
  remove: (index: number) => void;
  /** Ends a drawn box at `ms`, unless that is before its last keyframe. */
  endAt: (index: number, ms: number) => void;
  /** Deletes the keyframe at `ms` from a drawn box, unless it is the box's only keyframe. */
  removeKeyframe: (index: number, ms: number) => void;
}

/**
 * Manages the list of user-drawn keyframe tracks and the active track selection.
 *
 * Why: Isolates track limit enforcement, keyframe ordering, and selection adjustments from
 * `VideoResultViewer` so the component only wires user events to UI state.
 */
export function useCustomTracks(): UseCustomTracksResult {
  const [tracks, setTracks] = useState<DrawnTrack[]>([]);
  const [selectedIndex, setSelectedIndex] = useState<number | null>(null);

  /**
   * Replaces all drawn tracks with `initial` and clears the current selection.
   *
   * Why: Called when Edit mode opens or cancels to restore the job's saved tracks without stale selection.
   */
  const reset = useCallback((initial: CustomTrack[], initialUnredact: CustomTrack[] = []) => {
    setTracks([
      ...initial.map((track): DrawnTrack => ({ ...track, kind: "redact" })),
      ...initialUnredact.map((track): DrawnTrack => ({ ...track, kind: "unredact" })),
    ]);
    setSelectedIndex(null);
  }, []);

  /**
   * Starts a new drawn track held to `durationMs` and selects it.
   *
   * Why: In CVAT-style editing a drag always draws a new box; extra keyframes come from moving an existing
   * selected box on another frame. Refuses a new track when `tracks.length >= MAX_CUSTOM_TRACKS` because the
   * backend rejects requests exceeding that limit.
   */
  const drawBox = useCallback(
    (ms: number, box: [number, number, number, number], durationMs: number, kind: DrawKind = "redact") => {
      if (tracks.length >= MAX_CUSTOM_TRACKS) {
        return;
      }

      const nextIndex = tracks.length;
      setTracks((prev) => [...prev, { keyframes: [{ ms, box }], endMs: Math.max(ms, durationMs), kind }]);
      setSelectedIndex(nextIndex);
    },
    [tracks.length],
  );

  /**
   * Puts `box` as a keyframe at `ms` on track `index`, replacing any keyframe already there.
   *
   * Why: Moving or resizing a selected box on another frame is how a keyframe is added. Refuses an
   * out-of-range index and a new timestamp once the track has `MAX_KEYFRAMES_PER_TRACK` keyframes, because
   * the backend rejects requests exceeding that limit; replacing an existing timestamp stays allowed.
   */
  const setBoxAt = useCallback((index: number, ms: number, box: [number, number, number, number]) => {
    setTracks((prev) => {
      const target = prev[index];
      if (!target) return prev;
      const isNewTimestamp = !target.keyframes.some((kf) => kf.ms === ms);
      if (isNewTimestamp && target.keyframes.length >= MAX_KEYFRAMES_PER_TRACK) {
        return prev;
      }
      return prev.map((track, idx) => (idx === index ? withKeyframe(track, ms, box) : track));
    });
  }, []);

  /**
   * Sets the selected drawn track index, or clears selection when passed `null` or an out-of-range index.
   *
   * Why: Refuses out-of-range indices by normalizing them to `null` so selection never points at a missing track.
   */
  const select = useCallback(
    (index: number | null) => {
      if (index === null || index < 0 || index >= tracks.length) {
        setSelectedIndex(null);
        return;
      }
      setSelectedIndex(index);
    },
    [tracks.length],
  );

  /**
   * Removes the drawn track at `index` and updates `selectedIndex` to stay consistent.
   *
   * Why: Refuses out-of-range indices; clears selection if the removed track was selected, or shifts
   * `selectedIndex` down by one if an earlier track was removed.
   */
  const remove = useCallback((index: number) => {
    setTracks((prev) => {
      if (index < 0 || index >= prev.length) return prev;
      return prev.filter((_, idx) => idx !== index);
    });
    setSelectedIndex((prev) => {
      if (prev === null) return null;
      if (prev === index) return null;
      if (prev > index) return prev - 1;
      return prev;
    });
  }, []);

  /**
   * Sets `endMs` on track `index` to `ms`.
   *
   * Why: Refuses out-of-range indices or timestamps before the track's last keyframe so `endMs`
   * never falls earlier than the final keyframe.
   */
  const endAt = useCallback((index: number, ms: number) => {
    setTracks((prev) => {
      const target = prev[index];
      if (!target || target.keyframes.length === 0) return prev;
      const lastMs = target.keyframes[target.keyframes.length - 1].ms;
      if (ms < lastMs) return prev;
      return prev.map((track, idx) => (idx === index ? { ...track, endMs: ms } : track));
    });
  }, []);

  /**
   * Removes the keyframe at `ms` from track `index`.
   *
   * Why: Refuses out-of-range indices or tracks with only one keyframe so a drawn track is never
   * left with zero keyframes (use `remove` to delete the whole track instead).
   */
  const removeKeyframe = useCallback((index: number, ms: number) => {
    setTracks((prev) => {
      const target = prev[index];
      if (!target || target.keyframes.length <= 1) return prev;
      return prev.map((track, idx) => (idx === index ? withoutKeyframe(track, ms) : track));
    });
  }, []);

  return {
    tracks,
    selectedIndex,
    reset,
    drawBox,
    setBoxAt,
    select,
    remove,
    endAt,
    removeKeyframe,
  };
}
