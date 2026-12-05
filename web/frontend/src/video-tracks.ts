/**
 * Helpers for indexing per-frame video track boxes, mapping player timestamps to frame indices,
 * and manipulating user-drawn CVAT-style keyframe tracks.
 */
import { CustomTrack, TrackBoxesFile } from "./types";

/**
 * Maximum number of user-drawn tracks allowed per video edit request.
 *
 * Why: Mirrors the backend's `MAX_CUSTOM_TRACKS` limit, which rejects anything larger.
 */
export const MAX_CUSTOM_TRACKS = 50;

/**
 * Maximum number of keyframes allowed on a single user-drawn track.
 *
 * Why: Mirrors the backend's `MAX_KEYFRAMES_PER_TRACK` limit, which rejects anything larger.
 */
export const MAX_KEYFRAMES_PER_TRACK = 200;

/**
 * Minimum width and height in video pixels for a pointer drag to count as a drawn box.
 *
 * Why: A drag smaller than this on either side is treated as an accidental click rather than a box
 * (matches the image editor's check in `handleAddBox`).
 */
export const MIN_DRAWN_BOX_PX = 5;

/**
 * Distance in seconds the arrow keys seek.
 *
 * Why: A short jump is quicker to reach than dragging the timeline, while `,`/`.` keep the fine frame step.
 */
export const SEEK_STEP_SECONDS = 1;

/**
 * What a player key does in video Edit mode.
 *
 * Why: A small value type keeps the key mapping pure and unit-testable, away from the DOM event handler.
 */
export type PlayerKeyAction =
  | { kind: "frame"; delta: -1 | 1 }
  | { kind: "seek"; seconds: number }
  | { kind: "toggle-play" }
  | { kind: "deselect" }
  | { kind: "next-flagged" };

/**
 * Maps a keyboard key to its Edit-mode player action, or `null` for keys the viewer ignores.
 *
 * Why: The actions are the user-approved shortcuts for stepping frames, seeking, toggling playback and
 * deselecting, and returning `null` leaves every other key to the browser.
 */
export function playerKeyAction(key: string): PlayerKeyAction | null {
  switch (key) {
    case ",":
      return { kind: "frame", delta: -1 };
    case ".":
      return { kind: "frame", delta: 1 };
    case "ArrowLeft":
      return { kind: "seek", seconds: -SEEK_STEP_SECONDS };
    case "ArrowRight":
      return { kind: "seek", seconds: SEEK_STEP_SECONDS };
    case " ":
      return { kind: "toggle-play" };
    case "Escape":
      return { kind: "deselect" };
    case "n":
    case "N":
      return { kind: "next-flagged" };
    default:
      return null;
  }
}

/**
 * Target player time in seconds for a frame-step or seek action, clamped to the video's bounds.
 *
 * Why: a frame step lands on the frame's own start time, which `frameAtTime` maps back to that same
 * frame, so the overlay shows that frame's boxes. A missing or invalid duration means only the lower
 * bound is known, so clamping at 0 is all that can be done.
 */
export function seekTargetSeconds(
  currentSeconds: number,
  action: PlayerKeyAction,
  fps: number,
  durationSeconds: number,
): number {
  let target = currentSeconds;
  if (action.kind === "frame") {
    target = (frameAtTime(currentSeconds, fps) + action.delta) / fps;
  } else if (action.kind === "seek") {
    target = currentSeconds + action.seconds;
  }
  const lowerBounded = Math.max(0, target);
  return Number.isFinite(durationSeconds) && durationSeconds > 0
    ? Math.min(lowerBounded, durationSeconds)
    : lowerBounded;
}

/**
 * Single track bounding box on a specific video frame, in video pixel coordinates.
 */
export type FrameBox = {
  trackId: number;
  box: [number, number, number, number];
};

/**
 * Indexes a `TrackBoxesFile` by frame index so rendering each video frame is an O(1) map lookup.
 *
 * Why: Built once when Edit mode opens so playback and seeking never scan every track's box list per frame.
 * Held boxes (drawn by the Engine around detections) are skipped so the editor shows only detected and
 * interpolated frames; see `isDetectedFrame`.
 */
export function indexTrackBoxesByFrame(file: TrackBoxesFile): Map<number, FrameBox[]> {
  const byFrame = new Map<number, FrameBox[]>();
  for (const track of file.tracks) {
    for (const row of track.boxes) {
      if (row.length < 5) continue;
      const [frameIdx, x1, y1, x2, y2] = row;
      if (!isDetectedFrame(track, frameIdx, file.fps)) continue;
      let list = byFrame.get(frameIdx);
      if (!list) {
        list = [];
        byFrame.set(frameIdx, list);
      }
      list.push({ trackId: track.trackId, box: [x1, y1, x2, y2] });
    }
  }
  return byFrame;
}

/**
 * True when `frameIdx` is between a track's detected-frame range and outside its gap ranges.
 *
 * Why: The Engine draws held boxes ~200 ms around each run of detections (more of them than real ones on busy
 * footage); they are still redacted, but showing them in the editor buries the real detections. `startMs`, `endMs`
 * and `gapRanges` cover detected frames only, so this keeps detected and interpolated frames (gaps up to ~400 ms
 * bridged by the Engine) and drops held frames. Older files without `startMs` have nothing to tell held frames
 * apart, so every box is kept.
 */
export function isDetectedFrame(
  track: { startMs?: number; endMs?: number; gapRanges?: number[][] },
  frameIdx: number,
  fps: number,
): boolean {
  if (typeof track.startMs !== "number" || typeof track.endMs !== "number") return true;
  const first = frameAtTime(track.startMs / 1000, fps);
  const last = frameAtTime(track.endMs / 1000, fps);
  if (frameIdx < first || frameIdx > last) return false;
  for (const gap of track.gapRanges ?? []) {
    if (gap.length < 2 || typeof gap[0] !== "number" || typeof gap[1] !== "number") continue;
    const gapFirst = frameAtTime(gap[0] / 1000, fps);
    const gapLast = frameAtTime(gap[1] / 1000, fps);
    if (frameIdx >= gapFirst && frameIdx <= gapLast) return false;
  }
  return true;
}

/**
 * Converts a player timestamp in seconds to a 0-based video frame index.
 *
 * Why: The Engine numbers frames from 0 at `1 / fps` steps, so rounding the player time picks the frame on screen.
 */
export function frameAtTime(seconds: number, fps: number): number {
  return Math.max(0, Math.round(seconds * fps));
}

/**
 * How far into a frame a jump seeks, in frames. Why: seeking to exactly a frame's start time can show the frame before
 * it (timestamp rounding in the file), and a one-frame track is then not on screen at all; a quarter frame in lands
 * on the frame itself and still rounds back to it in frameAtTime.
 */
export const SEEK_INTO_FRAME = 0.25;

/**
 * Converts a 0-based video frame index to its timestamp in milliseconds.
 *
 * Why: The Engine maps `ms` back with `round(ms * fps / 1000)`, so this lands on the same frame.
 */
export function msAtFrame(frame: number, fps: number): number {
  if (fps <= 0) return 0;
  return Math.round((frame * 1000) / fps);
}

/**
 * Computes the bounding box of a `CustomTrack` at timestamp `ms`, or `null` if inactive.
 *
 * Why: Uses the same linear interpolation and hold-until-`endMs` rule as the Engine's `numpy.interp`
 * so the player preview matches the rendered video.
 */
export function customTrackBoxAt(track: CustomTrack, ms: number): [number, number, number, number] | null {
  const { keyframes, endMs } = track;
  if (keyframes.length === 0) return null;
  if (ms < keyframes[0].ms || ms > endMs) return null;

  const last = keyframes[keyframes.length - 1];
  if (ms >= last.ms) {
    return last.box;
  }

  for (let i = 0; i < keyframes.length - 1; i++) {
    const prev = keyframes[i];
    const next = keyframes[i + 1];
    if (ms >= prev.ms && ms <= next.ms) {
      if (ms === prev.ms || next.ms === prev.ms) {
        return prev.box;
      }
      const t = (ms - prev.ms) / (next.ms - prev.ms);
      return [
        Math.round(prev.box[0] + (next.box[0] - prev.box[0]) * t),
        Math.round(prev.box[1] + (next.box[1] - prev.box[1]) * t),
        Math.round(prev.box[2] + (next.box[2] - prev.box[2]) * t),
        Math.round(prev.box[3] + (next.box[3] - prev.box[3]) * t),
      ];
    }
  }

  return null;
}

/**
 * Returns a new `CustomTrack` with a keyframe at `ms` inserted in time order.
 *
 * Why: Replaces any existing keyframe at the exact same `ms` and raises `endMs` if it was
 * lower than `ms`, keeping the track's invariants valid.
 */
export function withKeyframe<T extends CustomTrack>(track: T, ms: number, box: [number, number, number, number]): T {
  const keyframes = track.keyframes.filter((kf) => kf.ms !== ms);
  keyframes.push({ ms, box });
  keyframes.sort((a, b) => a.ms - b.ms);
  return {
    ...track,
    keyframes,
    endMs: Math.max(track.endMs, ms),
  };
}

/**
 * Returns a new `CustomTrack` without the keyframe at `ms`.
 *
 * Why: Keeps `endMs` at least as large as the new last keyframe's `ms`. The caller never removes
 * the last remaining keyframe.
 */
export function withoutKeyframe<T extends CustomTrack>(track: T, ms: number): T {
  const keyframes = track.keyframes.filter((kf) => kf.ms !== ms);
  if (keyframes.length === 0) return track;
  const lastMs = keyframes[keyframes.length - 1].ms;
  return {
    ...track,
    keyframes,
    endMs: Math.max(track.endMs, lastMs),
  };
}

/**
 * True for a box of 4 finite numbers. Why: saved `customTracks` come back from the database and may be stale or
 * hand-edited, so each box is checked before it is drawn or sent again.
 */
function isValidBox(value: unknown): value is [number, number, number, number] {
  return (
    Array.isArray(value) &&
    value.length === 4 &&
    value.every((coord) => typeof coord === "number" && Number.isFinite(coord))
  );
}

/**
 * Parses saved `resultSummary.customTracks` into a validated `CustomTrack[]` array.
 *
 * Why: Keeps only entries with a non-empty `keyframes` array of `{ ms, box }` and a numeric
 * `endMs`, returning `[]` for anything malformed or missing so re-editing never crashes on stale data.
 */
export function readCustomTracks(value: unknown): CustomTrack[] {
  if (!Array.isArray(value)) return [];
  const result: CustomTrack[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object") continue;
    const record = item as Record<string, unknown>;
    if (typeof record.endMs !== "number" || !Number.isFinite(record.endMs)) continue;
    if (!Array.isArray(record.keyframes) || record.keyframes.length === 0) continue;

    const keyframes: Array<{ ms: number; box: [number, number, number, number] }> = [];
    let valid = true;
    for (const kf of record.keyframes) {
      if (!kf || typeof kf !== "object") {
        valid = false;
        break;
      }
      const kfRecord = kf as Record<string, unknown>;
      if (typeof kfRecord.ms !== "number" || !Number.isFinite(kfRecord.ms) || !isValidBox(kfRecord.box)) {
        valid = false;
        break;
      }
      keyframes.push({ ms: kfRecord.ms, box: kfRecord.box });
    }
    if (valid) {
      result.push({ keyframes, endMs: record.endMs });
    }
  }
  return result;
}

/** Which kind of box a drag draws in video Edit mode: one that adds blur, or one that turns tracks under it off. */
export type DrawKind = "redact" | "unredact";

/** A drawn box in the editor. Only "redact" ones are sent as `customTracks`; "unredact" ones turn tracks off. */
export type DrawnTrack = CustomTrack & { kind: DrawKind };

/** Default for "Turn off short tracks". Why: noise flickers for 1-2 frames, while real faces and plates last longer. */
export const DEFAULT_SHORT_TRACK_FRAMES = 2;

/** Upper limit of the short-track input: past ~1 s at 50 fps a track is no longer a flicker. */
export const MAX_SHORT_TRACK_FRAMES = 50;

/**
 * On how many frames each track has a box in the frame index. The index holds detected frames only (held frames are
 * dropped when it is built), so this is how long the model actually saw the track.
 */
export function trackFrameCounts(frameBoxes: Map<number, FrameBox[]>): Map<number, number> {
  const counts = new Map<number, number>();
  for (const entries of frameBoxes.values()) {
    for (const entry of entries) {
      counts.set(entry.trackId, (counts.get(entry.trackId) ?? 0) + 1);
    }
  }
  return counts;
}

/** True when `box` lies fully inside `area`, edges included (both in video pixels). */
function boxFullyInside(box: [number, number, number, number], area: [number, number, number, number]): boolean {
  return box[0] >= area[0] && box[1] >= area[1] && box[2] <= area[2] && box[3] <= area[3];
}

/**
 * Ids of the tracks an Unredact box covers: on every frame the track was detected, the box exists (the frame is within
 * its lifetime) and the track's box lies fully inside it (edges included). Why this strict: a track that sticks out of
 * the box, or goes on before or after it, may be a real face or plate passing by, so it keeps its blur.
 */
export function tracksInsideDrawnTrack(
  frameBoxes: Map<number, FrameBox[]>,
  drawn: CustomTrack,
  fps: number,
): Set<number> {
  const seen = new Set<number>();
  const outside = new Set<number>();
  for (const [frame, entries] of frameBoxes) {
    const area = customTrackBoxAt(drawn, msAtFrame(frame, fps));
    for (const { trackId, box } of entries) {
      seen.add(trackId);
      if (area === null || !boxFullyInside(box, area)) outside.add(trackId);
    }
  }
  return new Set([...seen].filter((id) => !outside.has(id)));
}

/**
 * Share of a track's detected frames its box centre must be inside an Unredact box for the track to count as "mostly
 * inside" (only reported, never turned off). Why: it shows how many tracks a too-tight box misses.
 */
export const MOSTLY_INSIDE_SHARE = 0.8;

/**
 * Ids of the tracks whose box centre is inside `drawn` (and within its lifetime) on at least `MOSTLY_INSIDE_SHARE` of
 * their detected frames. Those not also in tracksInsideDrawnTrack stick out somewhere and keep their blur.
 */
export function tracksMostlyInsideDrawnTrack(
  frameBoxes: Map<number, FrameBox[]>,
  drawn: CustomTrack,
  fps: number,
): Set<number> {
  const total = new Map<number, number>();
  const inside = new Map<number, number>();
  for (const [frame, entries] of frameBoxes) {
    const area = customTrackBoxAt(drawn, msAtFrame(frame, fps));
    for (const { trackId, box } of entries) {
      total.set(trackId, (total.get(trackId) ?? 0) + 1);
      const cx = (box[0] + box[2]) / 2;
      const cy = (box[1] + box[3]) / 2;
      if (area && cx >= area[0] && cx <= area[2] && cy >= area[1] && cy <= area[3]) {
        inside.set(trackId, (inside.get(trackId) ?? 0) + 1);
      }
    }
  }
  return new Set(
    [...total].filter(([id, count]) => (inside.get(id) ?? 0) / count >= MOSTLY_INSIDE_SHARE).map(([id]) => id),
  );
}

/** Why an Unredact box does not turn a track off: it is seen outside the box's time, or outside its area. */
export type UnredactMiss = { reason: "time" | "area"; frame: number };

/**
 * Why `trackId` is not covered by `drawn` (see tracksInsideDrawnTrack) and the first frame where that shows, or null
 * when it is covered. "time" wins over "area" because extending the box's time is the first fix to try. Used to tell
 * the user why a track that looks inside the box is still redacted, and to jump to the frame where it sticks out.
 */
export function unredactMiss(
  frameBoxes: Map<number, FrameBox[]>,
  drawn: CustomTrack,
  fps: number,
  trackId: number,
): UnredactMiss | null {
  let timeFrame: number | null = null;
  let areaFrame: number | null = null;
  for (const [frame, entries] of frameBoxes) {
    const entry = entries.find((item) => item.trackId === trackId);
    if (!entry) continue;
    const area = customTrackBoxAt(drawn, msAtFrame(frame, fps));
    if (area === null) {
      if (timeFrame === null || frame < timeFrame) timeFrame = frame;
    } else if (!boxFullyInside(entry.box, area)) {
      if (areaFrame === null || frame < areaFrame) areaFrame = frame;
    }
  }
  if (timeFrame !== null) return { reason: "time", frame: timeFrame };
  if (areaFrame !== null) return { reason: "area", frame: areaFrame };
  return null;
}

/**
 * The frame nearest `frame` on which the model saw `trackId` (see `isDetectedFrame`), with the track's box there, or
 * null when the track has none. A tie goes to the earlier frame.
 *
 * Why detected frames only: a jump must land where the track's box is on screen. A low-confidence stretch is detected,
 * so the jump lands on it; a gap is not, so the jump lands on the last sighting before it (or the first after it,
 * when that is nearer), which shows which track it is and where it was lost.
 */
export function trackDetectionNearFrame(
  file: TrackBoxesFile,
  trackId: number,
  frame: number,
): { frame: number; box: [number, number, number, number] } | null {
  const track = file.tracks.find((item) => item.trackId === trackId);
  if (!track) return null;
  let best: number[] | null = null;
  for (const row of track.boxes) {
    if (row.length < 5 || !isDetectedFrame(track, row[0], file.fps)) continue;
    const distance = Math.abs(row[0] - frame);
    const bestDistance = best === null ? Infinity : Math.abs(best[0] - frame);
    if (distance < bestDistance || (distance === bestDistance && best !== null && row[0] < best[0])) best = row;
  }
  return best ? { frame: best[0], box: [best[1], best[2], best[3], best[4]] } : null;
}

/**
 * The ms of the drawn box's keyframe just before (`direction` -1) or after (+1) `ms`, or null when there is none.
 * Used by the list row's ‹ › buttons to step the player between a box's keyframes.
 */
export function adjacentKeyframeMs(track: CustomTrack, ms: number, direction: -1 | 1): number | null {
  const times = track.keyframes.map((kf) => kf.ms);
  if (direction < 0) {
    const before = times.filter((t) => t < ms);
    return before.length > 0 ? before[before.length - 1] : null;
  }
  return times.find((t) => t > ms) ?? null;
}
