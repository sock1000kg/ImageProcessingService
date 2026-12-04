import { describe, expect, it } from "vitest";
import { CustomTrack, TrackBoxesFile } from "../src/types";
import {
  customTrackBoxAt,
  frameAtTime,
  indexTrackBoxesByFrame,
  msAtFrame,
  playerKeyAction,
  readCustomTracks,
  seekTargetSeconds,
  SEEK_STEP_SECONDS,
  trackFrameCounts,
  tracksInsideDrawnTrack,
  unredactMiss,
  trackDetectionNearFrame,
  withKeyframe,
  withoutKeyframe,
} from "../src/video-tracks";

function makeTrackFile(): TrackBoxesFile {
  const track1Boxes: number[][] = [];
  for (let f = 0; f <= 60; f++) {
    track1Boxes.push([f, 100, 100, 200, 200]);
  }
  const track2Boxes: number[][] = [];
  for (let f = 30; f <= 90; f++) {
    track2Boxes.push([f, 400, 150, 520, 270]);
  }
  return {
    version: 1,
    fps: 30,
    width: 1280,
    height: 720,
    tracks: [
      { trackId: 1, label: "face", boxes: track1Boxes },
      { trackId: 2, label: "face", boxes: track2Boxes },
    ],
  };
}

describe("video-tracks helpers", () => {
  it("indexTrackBoxesByFrame lists both tracks on frame 45 and only track 1 on frame 0", () => {
    const indexed = indexTrackBoxesByFrame(makeTrackFile());

    const frame0 = indexed.get(0) ?? [];
    expect(frame0.map((b) => b.trackId)).toEqual([1]);

    const frame45 = indexed.get(45) ?? [];
    expect(frame45.map((b) => b.trackId)).toEqual([1, 2]);
  });

  it("drops boxes held before and after a track's detected range", () => {
    const file: TrackBoxesFile = {
      version: 1,
      fps: 30,
      width: 1280,
      height: 720,
      tracks: [
        {
          trackId: 7,
          label: "face",
          startMs: 1000,
          endMs: 2000,
          boxes: [
            [25, 10, 10, 20, 20],
            [30, 10, 10, 20, 20],
            [45, 10, 10, 20, 20],
            [60, 10, 10, 20, 20],
            [65, 10, 10, 20, 20],
          ],
        },
      ],
    };

    const indexed = indexTrackBoxesByFrame(file);
    expect(indexed.get(25)).toBeUndefined();
    expect(indexed.get(30)?.map((b) => b.trackId)).toEqual([7]);
    expect(indexed.get(45)?.map((b) => b.trackId)).toEqual([7]);
    expect(indexed.get(60)?.map((b) => b.trackId)).toEqual([7]);
    expect(indexed.get(65)).toBeUndefined();
  });

  it("drops boxes inside a track's gap range but keeps boxes on both sides", () => {
    const file: TrackBoxesFile = {
      version: 1,
      fps: 30,
      width: 1280,
      height: 720,
      tracks: [
        {
          trackId: 3,
          label: "face",
          startMs: 0,
          endMs: 2000,
          gapRanges: [[500, 1000]],
          boxes: [
            [10, 10, 10, 20, 20],
            [20, 10, 10, 20, 20],
            [25, 10, 10, 20, 20],
            [35, 10, 10, 20, 20],
          ],
        },
      ],
    };

    const indexed = indexTrackBoxesByFrame(file);
    expect(indexed.get(10)?.map((b) => b.trackId)).toEqual([3]);
    expect(indexed.get(20)).toBeUndefined();
    expect(indexed.get(25)).toBeUndefined();
    expect(indexed.get(35)?.map((b) => b.trackId)).toEqual([3]);
  });

  it("frameAtTime maps seconds to the nearest 0-based frame index", () => {
    expect(frameAtTime(1.0, 30)).toBe(30);
    expect(frameAtTime(0.016, 30)).toBe(0);
  });

  it("customTrackBoxAt interpolates between keyframes, holds until endMs, and returns null outside", () => {
    const track: CustomTrack = {
      keyframes: [
        { ms: 0, box: [0, 0, 100, 100] },
        { ms: 1000, box: [200, 0, 300, 100] },
      ],
      endMs: 2000,
    };
    expect(customTrackBoxAt(track, 500)).toEqual([100, 0, 200, 100]);
    expect(customTrackBoxAt(track, 1500)).toEqual([200, 0, 300, 100]);
    expect(customTrackBoxAt(track, 2001)).toBeNull();

    const lateStart: CustomTrack = {
      keyframes: [{ ms: 500, box: [10, 20, 30, 40] }],
      endMs: 1000,
    };
    expect(customTrackBoxAt(lateStart, 400)).toBeNull();
  });

  it("withKeyframe keeps time order, replaces same ms, and raises endMs; withoutKeyframe keeps endMs valid", () => {
    const initial: CustomTrack = {
      keyframes: [{ ms: 0, box: [0, 0, 50, 50] }],
      endMs: 500,
    };
    const added = withKeyframe(initial, 1000, [100, 100, 150, 150]);
    expect(added.keyframes.map((k) => k.ms)).toEqual([0, 1000]);
    expect(added.endMs).toBe(1000);

    const inserted = withKeyframe(added, 500, [50, 50, 100, 100]);
    expect(inserted.keyframes.map((k) => k.ms)).toEqual([0, 500, 1000]);

    const replaced = withKeyframe(inserted, 500, [60, 60, 110, 110]);
    expect(replaced.keyframes).toEqual([
      { ms: 0, box: [0, 0, 50, 50] },
      { ms: 500, box: [60, 60, 110, 110] },
      { ms: 1000, box: [100, 100, 150, 150] },
    ]);

    const removedLast = withoutKeyframe(replaced, 1000);
    expect(removedLast.keyframes.map((k) => k.ms)).toEqual([0, 500]);
    expect(removedLast.endMs).toBe(1000);
  });

  it("msAtFrame round-trips with frameAtTime across 29.97 fps", () => {
    expect(msAtFrame(45, 30)).toBe(1500);
    for (let f = 0; f <= 300; f++) {
      expect(frameAtTime(msAtFrame(f, 29.97) / 1000, 29.97)).toBe(f);
    }
  });

  it("playerKeyAction maps the player keys and ignores others", () => {
    expect(playerKeyAction(",")).toEqual({ kind: "frame", delta: -1 });
    expect(playerKeyAction("n")).toEqual({ kind: "next-flagged" });
    expect(playerKeyAction(".")).toEqual({ kind: "frame", delta: 1 });
    expect(playerKeyAction("ArrowLeft")).toEqual({ kind: "seek", seconds: -SEEK_STEP_SECONDS });
    expect(playerKeyAction("ArrowRight")).toEqual({ kind: "seek", seconds: SEEK_STEP_SECONDS });
    expect(playerKeyAction(" ")).toEqual({ kind: "toggle-play" });
    expect(playerKeyAction("Escape")).toEqual({ kind: "deselect" });
    expect(playerKeyAction("a")).toBeNull();
  });

  it("seekTargetSeconds steps one frame forward and back at 25 fps", () => {
    expect(seekTargetSeconds(1, { kind: "frame", delta: 1 }, 25, 4)).toBeCloseTo(26 / 25);
    expect(seekTargetSeconds(1, { kind: "frame", delta: -1 }, 25, 4)).toBeCloseTo(24 / 25);
  });

  it("seekTargetSeconds clamps at 0 and at the duration", () => {
    expect(seekTargetSeconds(0, { kind: "frame", delta: -1 }, 25, 4)).toBe(0);
    expect(seekTargetSeconds(0.1, { kind: "seek", seconds: -1 }, 25, 4)).toBe(0);
    expect(seekTargetSeconds(3.98, { kind: "seek", seconds: 1 }, 25, 4)).toBe(4);
    expect(seekTargetSeconds(4, { kind: "frame", delta: 1 }, 25, 4)).toBe(4);
  });

  it("seekTargetSeconds only clamps at 0 when the duration is not a finite positive number", () => {
    expect(seekTargetSeconds(0.1, { kind: "seek", seconds: -1 }, 25, Number.NaN)).toBe(0);
    expect(seekTargetSeconds(0.1, { kind: "seek", seconds: -1 }, 25, 0)).toBe(0);
    expect(seekTargetSeconds(5, { kind: "seek", seconds: 1 }, 25, Number.NaN)).toBe(6);
  });

  it("readCustomTracks keeps valid entries and drops malformed ones and non-arrays", () => {
    expect(readCustomTracks("not-an-array")).toEqual([]);
    expect(readCustomTracks(null)).toEqual([]);

    const valid: CustomTrack = {
      keyframes: [{ ms: 0, box: [10, 20, 30, 40] }],
      endMs: 2000,
    };
    const parsed = readCustomTracks([
      valid,
      { keyframes: [], endMs: 1000 },
      { keyframes: [{ ms: 0, box: [1, 2, 3] }], endMs: 1000 },
      { keyframes: [{ ms: "0", box: [1, 2, 3, 4] }], endMs: 1000 },
      { keyframes: [{ ms: 0, box: [1, 2, 3, 4] }], endMs: "1000" },
      null,
    ]);
    expect(parsed).toEqual([valid]);
  });
});

describe("bulk turn-off helpers", () => {
  // Track 1 sits on frames 0-4; its centre is inside [0,0,100,100] on frames 0-3 (80 %).
  // Track 2 sits on frames 0-3; its centre is inside on frames 0-1 only (50 %).
  // Track 3 is one box whose centre lies exactly on the area's right edge.
  function index(): Map<number, { trackId: number; box: [number, number, number, number] }[]> {
    const map = new Map<number, { trackId: number; box: [number, number, number, number] }[]>();
    const add = (frame: number, trackId: number, box: [number, number, number, number]) =>
      map.set(frame, [...(map.get(frame) ?? []), { trackId, box }]);
    for (let f = 0; f < 4; f++) add(f, 1, [10, 10, 30, 30]);
    add(4, 1, [300, 300, 320, 320]);
    for (let f = 0; f < 2; f++) add(f, 2, [40, 40, 60, 60]);
    for (let f = 2; f < 4; f++) add(f, 2, [400, 400, 420, 420]);
    add(0, 3, [90, 40, 110, 60]);
    return map;
  }

  it("counts the frames each track has a box on", () => {
    const counts = trackFrameCounts(index());
    expect(counts.get(1)).toBe(5);
    expect(counts.get(2)).toBe(4);
    expect(counts.get(3)).toBe(1);
  });

  it("an Unredact box covers only tracks that live inside it for their whole life", () => {
    // fps 10: frame f is at f * 100 ms. The box lives 0-300 ms (frames 0-3) over [0, 0, 100, 100].
    const drawn = { keyframes: [{ ms: 0, box: [0, 0, 100, 100] as [number, number, number, number] }], endMs: 300 };
    const map = new Map<number, { trackId: number; box: [number, number, number, number] }[]>();
    const add = (frame: number, trackId: number, box: [number, number, number, number]) =>
      map.set(frame, [...(map.get(frame) ?? []), { trackId, box }]);
    for (let f = 0; f <= 3; f++) add(f, 1, [10, 10, 30, 30]); // inside, within the lifetime
    for (let f = 0; f <= 4; f++) add(f, 2, [10, 10, 30, 30]); // inside, but goes on after the box ends
    for (let f = 0; f <= 3; f++) add(f, 3, [90, 40, 110, 60]); // centre inside, but the box sticks out
    for (let f = 0; f <= 3; f++) add(f, 4, [0, 0, 100, 100]); // exactly the box: edges count as inside
    const ids = tracksInsideDrawnTrack(map, drawn, 10);
    expect(ids.has(1)).toBe(true);
    expect(ids.has(2)).toBe(false);
    expect(ids.has(3)).toBe(false);
    expect(ids.has(4)).toBe(true);
  });
});

describe("unredactMiss", () => {
  // fps 10: frame f is at f * 100 ms. The box lives 100-300 ms (frames 1-3) over [0, 0, 100, 100].
  const drawn = { keyframes: [{ ms: 100, box: [0, 0, 100, 100] as [number, number, number, number] }], endMs: 300 };
  const index = (rows: Array<[number, number, [number, number, number, number]]>) => {
    const map = new Map<number, { trackId: number; box: [number, number, number, number] }[]>();
    for (const [frame, trackId, box] of rows) map.set(frame, [...(map.get(frame) ?? []), { trackId, box }]);
    return map;
  };

  it("says time when the track is seen outside the box's lifetime", () => {
    const map = index([
      [0, 1, [10, 10, 20, 20]],
      [1, 1, [10, 10, 20, 20]],
    ]);
    expect(unredactMiss(map, drawn, 10, 1)).toEqual({ reason: "time", frame: 0 });
  });

  it("says area when the track leaves the box within its lifetime, and null when it is covered", () => {
    const map = index([
      [1, 1, [10, 10, 20, 20]],
      [2, 1, [90, 90, 120, 120]],
      [1, 2, [10, 10, 20, 20]],
    ]);
    expect(unredactMiss(map, drawn, 10, 1)).toEqual({ reason: "area", frame: 2 });
    expect(unredactMiss(map, drawn, 10, 2)).toBeNull();
  });
});

describe("trackDetectionNearFrame", () => {
  // Seen from frame 10 to 30 at 10 fps, lost (a gap) for frames 15-25; boxes on 5 and 35 are padding.
  const file: TrackBoxesFile = {
    version: 1,
    fps: 10,
    width: 100,
    height: 100,
    tracks: [
      {
        trackId: 7,
        label: "face",
        startMs: 1000,
        endMs: 3000,
        gapRanges: [[1500, 2500]],
        boxes: [5, 10, 12, 14, 15, 20, 25, 26, 30, 35].map((f) => [f, f, 0, f + 5, 5]),
      },
    ],
  };

  it("stays on a frame the track was seen on, such as a low-confidence one", () => {
    expect(trackDetectionNearFrame(file, 7, 12)).toEqual({ frame: 12, box: [12, 0, 17, 5] });
  });

  it("goes from a gap to the nearest sighting, the earlier one on a tie", () => {
    expect(trackDetectionNearFrame(file, 7, 15)?.frame).toBe(14);
    expect(trackDetectionNearFrame(file, 7, 25)?.frame).toBe(26);
  });

  it("never lands on padding before the track appears", () => {
    expect(trackDetectionNearFrame(file, 7, 5)?.frame).toBe(10);
    expect(trackDetectionNearFrame(file, 8, 5)).toBeNull();
  });
});
