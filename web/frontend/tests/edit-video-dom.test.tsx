// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as api from "../src/api";
import { BatchDetails } from "../src/components/BatchDetails";
import { VideoResultViewer } from "../src/components/VideoResultViewer";
import { clearPresignedUrlCache } from "../src/hooks/usePresignedUrl";
import { Detection, Job, TrackBoxesFile } from "../src/types";

function makeTrackBoxesFile(): TrackBoxesFile {
  const track1Boxes: number[][] = [];
  for (let f = 0; f <= 60; f++) {
    track1Boxes.push([f, 100, 100, 220, 220]);
  }
  const track2Boxes: number[][] = [];
  for (let f = 30; f <= 90; f++) {
    track2Boxes.push([f, 500, 180, 620, 300]);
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

describe("VideoResultViewer Edit mode", () => {
  const baseJob: Job = {
    id: "video-job-1",
    batchId: "batch-1",
    originalFilename: "clip.mp4",
    status: "COMPLETED",
    progress: 100,
    stage: "DONE",
    resultSummary: {
      tracksKey: "batches/batch-1/tracks/video-job-1.json.gz",
      video: { width: 1280, height: 720, fps: 30, durationMs: 3000 },
      counts: { faceTracks: 2, redactedTracks: 1, whitelistedFaceTracks: 1 },
    },
    error: null,
    createdAt: "2026-12-01T10:00:00Z",
    updatedAt: "2026-12-01T10:01:00Z",
  };

  const detections: Detection[] = [
    {
      label: "face",
      confidence: 0.94,
      box: [100, 100, 220, 220],
      redacted: true,
      whitelisted: false,
      whitelistRef: null,
      similarity: null,
      lowConfidence: false,
      needsReview: false,
      similarityNearThreshold: false,
      reviewReasons: [],
      trackId: 1,
      startMs: 0,
      endMs: 2000,
      bestFrameMs: 500,
    },
    {
      label: "face",
      confidence: 0.89,
      box: [500, 180, 620, 300],
      redacted: false,
      whitelisted: true,
      whitelistRef: 0,
      similarity: 0.85,
      lowConfidence: false,
      needsReview: false,
      similarityNearThreshold: false,
      reviewReasons: [],
      trackId: 2,
      startMs: 1000,
      endMs: 3000,
      bestFrameMs: 1500,
    },
  ];

  beforeEach(() => {
    clearPresignedUrlCache();
    vi.spyOn(api, "request").mockImplementation(async (url: string) => {
      if (url.includes("/original-url")) {
        return { url: "https://example.com/original.mp4", expiresAt: "2026-12-01T11:00:00Z" };
      }
      if (url.includes("/result-url")) {
        return { url: "https://example.com/result.mp4", expiresAt: "2026-12-01T11:00:00Z" };
      }
      return {};
    });
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("hides Edit redaction without tracksKey and shows it when tracksKey is present", () => {
    const legacyJob: Job = {
      ...baseJob,
      id: "video-job-legacy",
      resultSummary: {
        video: { width: 1280, height: 720, fps: 30, durationMs: 3000 },
      },
    };
    const { rerender } = render(<VideoResultViewer job={legacyJob} detections={detections} onRetry={vi.fn()} />);

    expect(screen.queryByRole("button", { name: /edit redaction/i })).toBeNull();

    rerender(<VideoResultViewer job={baseJob} detections={detections} onRetry={vi.fn()} />);
    expect(screen.getByRole("button", { name: /edit redaction/i })).toBeDefined();
  });

  it("disables the edit button while an edit is rendering and enables it otherwise", () => {
    const { rerender } = render(
      <VideoResultViewer job={baseJob} detections={detections} onRetry={vi.fn()} editRunning />,
    );
    const running = screen.getByRole("button", { name: /rendering|edit/i }) as HTMLButtonElement;
    expect(running.disabled).toBe(true);

    rerender(<VideoResultViewer job={baseJob} detections={detections} onRetry={vi.fn()} editRunning={false} />);
    const idle = screen.getByRole("button", { name: /rendering|edit/i }) as HTMLButtonElement;
    expect(idle.disabled).toBe(false);
  });

  it("loads tracks once, shows track 1 on frame 0, and shows track 2 after seeking to 1.5s", async () => {
    const tracksSpy = vi.spyOn(api, "getJobTrackBoxes").mockResolvedValue(makeTrackBoxesFile());

    render(<VideoResultViewer job={baseJob} detections={detections} onRetry={vi.fn()} />);

    fireEvent.click(screen.getByRole("button", { name: /edit redaction/i }));

    await waitFor(() => {
      expect(tracksSpy).toHaveBeenCalledTimes(1);
      expect(tracksSpy).toHaveBeenCalledWith("video-job-1");
    });

    const track1Checkbox = await screen.findByRole("checkbox", { name: /redact track #1/i });
    expect(track1Checkbox.getAttribute("aria-checked")).toBe("true");
    expect(screen.queryByRole("checkbox", { name: /redact track #2/i })).toBeNull();

    const video = screen.getByLabelText(/original clip\.mp4/i) as HTMLVideoElement;
    Object.defineProperty(video, "currentTime", { value: 1.5, writable: true, configurable: true });
    fireEvent(video, new Event("seeked"));

    const track2Checkbox = await screen.findByRole("checkbox", { name: /redact track #2/i });
    expect(track2Checkbox.getAttribute("aria-checked")).toBe("false");
  });

  it("lists only the tracks whose boxes are on the current frame", async () => {
    vi.spyOn(api, "getJobTrackBoxes").mockResolvedValue(makeTrackBoxesFile());

    render(<VideoResultViewer job={baseJob} detections={detections} onRetry={vi.fn()} />);

    fireEvent.click(screen.getByRole("button", { name: /edit redaction/i }));
    await screen.findByRole("checkbox", { name: /redact track #1/i });

    const list = screen.getByRole("list", { name: /detection list/i });
    const hasRowFor = (index: number) =>
      within(list)
        .getAllByRole("listitem")
        .some((row) => new RegExp(`#${index}\\b`).test(row.textContent ?? ""));

    expect(hasRowFor(1)).toBe(true);
    expect(hasRowFor(2)).toBe(false);

    const video = screen.getByLabelText(/original clip\.mp4/i) as HTMLVideoElement;
    Object.defineProperty(video, "currentTime", { value: 2.5, writable: true, configurable: true });
    fireEvent(video, new Event("seeked"));

    await waitFor(() => {
      expect(hasRowFor(1)).toBe(false);
      expect(hasRowFor(2)).toBe(true);
    });
  });

  it("toggles a track from its box on the video and mirrors the state in the list", async () => {
    vi.spyOn(api, "getJobTrackBoxes").mockResolvedValue(makeTrackBoxesFile());

    render(<VideoResultViewer job={baseJob} detections={detections} onRetry={vi.fn()} />);

    fireEvent.click(screen.getByRole("button", { name: /edit redaction/i }));
    await screen.findByRole("checkbox", { name: /redact track #1/i });

    const list = screen.getByRole("list", { name: /detection list/i });
    const listCheckbox = within(list).getByRole("checkbox", {
      name: /redact detection #1/i,
    }) as HTMLInputElement;
    const videoBox = screen.getByRole("checkbox", { name: /redact track #1/i });

    expect(videoBox.getAttribute("aria-checked")).toBe("true");
    expect(listCheckbox.checked).toBe(true);

    fireEvent.click(videoBox);

    expect(videoBox.getAttribute("aria-checked")).toBe("false");
    expect(listCheckbox.checked).toBe(false);
  });

  it("keeps the original video on its first signed URL and renews it only after a playback error", async () => {
    let originalCalls = 0;
    vi.spyOn(api, "request").mockImplementation(async (url: string) => {
      if (url.includes("/original-url")) {
        originalCalls += 1;
        return {
          url: `https://example.com/original-${originalCalls}.mp4`,
          expiresAt: new Date(Date.now() + 60_000).toISOString(),
        };
      }
      if (url.includes("/result-url")) {
        return { url: "https://example.com/result.mp4", expiresAt: new Date(Date.now() + 3_600_000).toISOString() };
      }
      return {};
    });
    vi.spyOn(api, "getJobTrackBoxes").mockResolvedValue(makeTrackBoxesFile());

    vi.useFakeTimers();
    const flush = async () => {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
    };

    render(<VideoResultViewer job={baseJob} detections={detections} onRetry={vi.fn()} />);
    await flush();
    fireEvent.click(screen.getByRole("button", { name: /edit redaction/i }));
    for (let i = 0; i < 5; i++) await flush();

    const video = screen.getByLabelText(/original clip\.mp4/i) as HTMLVideoElement;
    expect(originalCalls).toBe(1);
    expect(video.src).toBe("https://example.com/original-1.mp4");

    await act(async () => {
      await vi.advanceTimersByTimeAsync(31_000);
    });
    expect(originalCalls).toBe(2);
    expect(video.src).toBe("https://example.com/original-1.mp4");

    fireEvent.error(video);
    await flush();

    expect(video.src).toBe("https://example.com/original-2.mp4");
  });

  it("plays the newly selected video's own result, not the previous video's", async () => {
    vi.spyOn(api, "request").mockImplementation(async (url: string) => {
      const id = url.includes("other-job") ? "other" : "first";
      return { url: `https://example.com/${id}-result.mp4`, expiresAt: new Date(Date.now() + 3_600_000).toISOString() };
    });
    const { rerender } = render(<VideoResultViewer job={baseJob} detections={detections} onRetry={vi.fn()} />);
    await waitFor(() =>
      expect(screen.getByLabelText(/clip\.mp4/i)).toHaveProperty("src", "https://example.com/first-result.mp4"),
    );

    rerender(<VideoResultViewer job={{ ...baseJob, id: "other-job" }} detections={detections} onRetry={vi.fn()} />);

    await waitFor(() =>
      expect(screen.getByLabelText(/clip\.mp4/i)).toHaveProperty("src", "https://example.com/other-result.mp4"),
    );
  });

  it("submits editVideoJob with updated track IDs and batch style, then selects new job and refreshes", async () => {
    vi.spyOn(api, "getJobTrackBoxes").mockResolvedValue(makeTrackBoxesFile());
    const editSpy = vi.spyOn(api, "editVideoJob").mockResolvedValue({
      job: { ...baseJob, id: "video-job-2", status: "QUEUED" },
    });
    const onSelectJob = vi.fn();
    const onRefresh = vi.fn().mockResolvedValue(undefined);

    render(
      <VideoResultViewer
        job={baseJob}
        detections={detections}
        batchConfig={{ style: "pixelate", strength: 16, padding: 0.2 }}
        onRetry={vi.fn()}
        onSelectJob={onSelectJob}
        onRefresh={onRefresh}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /edit redaction/i }));

    await screen.findByRole("checkbox", { name: /redact track #1/i });

    const video = screen.getByLabelText(/original clip\.mp4/i) as HTMLVideoElement;
    Object.defineProperty(video, "currentTime", { value: 1.5, writable: true, configurable: true });
    fireEvent(video, new Event("seeked"));

    const track2Checkbox = await screen.findByRole("checkbox", { name: /redact track #2/i });
    fireEvent.click(track2Checkbox);

    const applyButton = screen.getByRole("button", { name: /apply/i }) as HTMLButtonElement;
    expect(applyButton.disabled).toBe(false);
    fireEvent.click(applyButton);

    await waitFor(() => {
      expect(editSpy).toHaveBeenCalledWith("video-job-1", {
        redactTrackIds: [1, 2],
        customTracks: [],
        unredactTracks: [],
        style: "pixelate",
        strength: 16,
        padding: 0.2,
      });
    });

    await waitFor(() => {
      expect(onSelectJob).toHaveBeenCalledWith("video-job-2");
      expect(onRefresh).toHaveBeenCalledTimes(1);
    });
  });

  it("keeps Apply disabled until something changes, and Cancel exits Edit mode and hides boxes", async () => {
    vi.spyOn(api, "getJobTrackBoxes").mockResolvedValue(makeTrackBoxesFile());

    render(<VideoResultViewer job={baseJob} detections={detections} onRetry={vi.fn()} />);

    fireEvent.click(screen.getByRole("button", { name: /edit redaction/i }));

    await screen.findByRole("checkbox", { name: /redact track #1/i });
    const applyButton = screen.getByRole("button", { name: /apply/i }) as HTMLButtonElement;
    expect(applyButton.disabled).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: /cancel/i }));

    expect(screen.queryByRole("checkbox", { name: /redact track #1/i })).toBeNull();
    expect(screen.getByRole("button", { name: /edit redaction/i })).toBeDefined();
  });

  it("calls onError and stays out of Edit mode when loading tracks fails", async () => {
    vi.spyOn(api, "getJobTrackBoxes").mockRejectedValue(new Error("Tracks missing"));
    const onError = vi.fn();

    render(<VideoResultViewer job={baseJob} detections={detections} onRetry={vi.fn()} onError={onError} />);

    fireEvent.click(screen.getByRole("button", { name: /edit redaction/i }));

    await waitFor(() => {
      expect(onError).toHaveBeenCalledWith("Tracks missing");
    });

    expect(screen.getByRole("button", { name: /edit redaction/i })).toBeDefined();
    expect(screen.queryByRole("button", { name: /apply/i })).toBeNull();
  });

  it("selecting a track row shows its Start button, which jumps to the track's first frame and outlines it", async () => {
    vi.spyOn(api, "getJobTrackBoxes").mockResolvedValue(makeTrackBoxesFile());
    const { container } = render(<VideoResultViewer job={baseJob} detections={detections} onRetry={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: /edit redaction/i }));
    await screen.findByRole("checkbox", { name: /redact track #1/i });

    const video = screen.getByLabelText(/original clip\.mp4/i) as HTMLVideoElement;
    Object.defineProperty(video, "currentTime", { value: 1.0, writable: true, configurable: true });
    fireEvent(video, new Event("seeked"));

    const list = screen.getByRole("list", { name: /detection list/i });
    const row = within(list)
      .getByText(/#2 face/i)
      .closest("li")!;
    expect(within(row).queryByRole("button", { name: /^start$/i })).toBeNull();
    fireEvent.click(row);
    // Selecting does not move the video; its buttons do.
    expect(video.currentTime).toBe(1.0);

    fireEvent.click(within(row).getByRole("button", { name: /^start$/i }));
    await waitFor(() => expect(video.currentTime).toBeCloseTo(1.0, 1));
    fireEvent(video, new Event("seeked"));
    await waitFor(() => expect(container.querySelector("svg rect")).not.toBeNull());
  });

  it("puts the player controls under the video in Edit mode", async () => {
    vi.spyOn(api, "getJobTrackBoxes").mockResolvedValue(makeTrackBoxesFile());
    render(<VideoResultViewer job={baseJob} detections={detections} onRetry={vi.fn()} />);
    const redacted = (await screen.findByLabelText(/redacted clip\.mp4/i)) as HTMLVideoElement;
    expect(redacted.controls).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: /edit redaction/i }));
    await screen.findByRole("checkbox", { name: /redact track #1/i });
    const video = screen.getByLabelText(/original clip\.mp4/i) as HTMLVideoElement;
    expect(video.controls).toBe(false);

    const play = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(video, "play", { value: play, configurable: true });
    Object.defineProperty(video, "paused", { value: true, configurable: true });
    fireEvent.click(screen.getByRole("button", { name: /^play$/i }));
    expect(play).toHaveBeenCalled();

    fireEvent.change(screen.getByRole("slider", { name: /seek/i }), { target: { value: "30" } });
    expect(video.currentTime).toBeCloseTo(1.0, 1);
  });

  it("draws a box, moves it on another frame to add a keyframe, and Escape/Select toggle the selection", async () => {
    vi.spyOn(api, "getJobTrackBoxes").mockResolvedValue(makeTrackBoxesFile());
    const editSpy = vi.spyOn(api, "editVideoJob").mockResolvedValue({
      job: { ...baseJob, id: "video-job-2", status: "QUEUED" },
    });

    render(<VideoResultViewer job={baseJob} detections={detections} onRetry={vi.fn()} />);

    fireEvent.click(screen.getByRole("button", { name: /edit redaction/i }));
    await screen.findByRole("checkbox", { name: /redact track #1/i });

    const drawArea = screen.getByTestId("stage-draw-area");
    fireEvent.pointerDown(drawArea, { clientX: 100, clientY: 100, pointerId: 1 });
    fireEvent.pointerMove(drawArea, { clientX: 200, clientY: 200, pointerId: 1 });
    fireEvent.pointerUp(drawArea, { clientX: 200, clientY: 200, pointerId: 1 });

    // The new box is selected and editable straight away.
    expect(screen.getByRole("group", { name: /drawn box/i })).toBeDefined();

    // The drawn row and the track rows share the one detection list.
    const list = screen.getByRole("list", { name: /detection list/i });
    expect(within(list).getByText(/custom #1/i)).toBeDefined();
    expect(within(list).getByText(/#1 face/i)).toBeDefined();
    expect(within(list).getByText(/1 keyframes/i)).toBeDefined();

    const video = screen.getByLabelText(/original clip\.mp4/i) as HTMLVideoElement;
    Object.defineProperty(video, "currentTime", { value: 1.0, writable: true, configurable: true });
    fireEvent(video, new Event("seeked"));

    // Dragging the selected box body on another frame adds a keyframe there.
    const group = screen.getByRole("group", { name: /drawn box/i });
    fireEvent.pointerDown(group, { clientX: 150, clientY: 150, pointerId: 2 });
    fireEvent.pointerMove(group, { clientX: 250, clientY: 250, pointerId: 2 });
    fireEvent.pointerUp(group, { clientX: 250, clientY: 250, pointerId: 2 });

    await waitFor(() => {
      expect(within(list).getByText(/2 keyframes/i)).toBeDefined();
    });

    // Escape clears the selection and the row's Select button is no longer pressed.
    const selectButton = within(list).getByRole("button", { name: /^select$/i });
    expect(selectButton.getAttribute("aria-pressed")).toBe("true");
    fireEvent.keyDown(window, { key: "Escape" });
    expect(selectButton.getAttribute("aria-pressed")).toBe("false");

    // Selecting twice selects then deselects again.
    fireEvent.click(selectButton);
    expect(selectButton.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(selectButton);
    expect(selectButton.getAttribute("aria-pressed")).toBe("false");

    fireEvent.click(screen.getByRole("button", { name: /apply/i }));

    await waitFor(() => {
      expect(editSpy).toHaveBeenCalledWith(
        "video-job-1",
        expect.objectContaining({
          customTracks: [
            {
              keyframes: [
                { ms: 0, box: [100, 100, 200, 200] },
                { ms: 1000, box: [200, 200, 300, 300] },
              ],
              endMs: 3000,
            },
          ],
        }),
      );
    });
  });

  it("sets endMs with End here, interpolates at 0.5s, and hides the drawn box after endMs", async () => {
    vi.spyOn(api, "getJobTrackBoxes").mockResolvedValue(makeTrackBoxesFile());
    const editSpy = vi.spyOn(api, "editVideoJob").mockResolvedValue({
      job: { ...baseJob, id: "video-job-2", status: "QUEUED" },
    });

    render(<VideoResultViewer job={baseJob} detections={detections} onRetry={vi.fn()} />);

    fireEvent.click(screen.getByRole("button", { name: /edit redaction/i }));
    await screen.findByRole("checkbox", { name: /redact track #1/i });

    const drawArea = screen.getByTestId("stage-draw-area");
    fireEvent.pointerDown(drawArea, { clientX: 128, clientY: 100, pointerId: 1 });
    fireEvent.pointerUp(drawArea, { clientX: 256, clientY: 200, pointerId: 1 });

    const video = screen.getByLabelText(/original clip\.mp4/i) as HTMLVideoElement;
    Object.defineProperty(video, "currentTime", { value: 1.0, writable: true, configurable: true });
    fireEvent(video, new Event("seeked"));

    // Moving the box on the later frame adds the second keyframe.
    const group = await screen.findByRole("group", { name: /drawn box/i });
    fireEvent.pointerDown(group, { clientX: 128, clientY: 100, pointerId: 2 });
    fireEvent.pointerMove(group, { clientX: 384, clientY: 100, pointerId: 2 });
    fireEvent.pointerUp(group, { clientX: 384, clientY: 100, pointerId: 2 });

    fireEvent.click(screen.getByRole("button", { name: /end here/i }));

    Object.defineProperty(video, "currentTime", { value: 0.5, writable: true, configurable: true });
    fireEvent(video, new Event("seeked"));

    const midBox = await screen.findByRole("group", { name: /drawn box/i });
    const leftPct = parseFloat(midBox.style.left);
    expect(leftPct).toBeGreaterThan(10);
    expect(leftPct).toBeLessThan(30);

    Object.defineProperty(video, "currentTime", { value: 1.5, writable: true, configurable: true });
    fireEvent(video, new Event("seeked"));
    expect(screen.queryByRole("group", { name: /drawn box/i })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /apply/i }));
    await waitFor(() => {
      expect(editSpy).toHaveBeenCalledWith(
        "video-job-1",
        expect.objectContaining({
          customTracks: [
            {
              keyframes: [
                { ms: 0, box: [128, 100, 256, 200] },
                { ms: 1000, box: [384, 100, 512, 200] },
              ],
              endMs: 1000,
            },
          ],
        }),
      );
    });
  });

  it("ignores drags smaller than 5px and removes a drawn box with the trash button", async () => {
    vi.spyOn(api, "getJobTrackBoxes").mockResolvedValue(makeTrackBoxesFile());

    render(<VideoResultViewer job={baseJob} detections={detections} onRetry={vi.fn()} />);

    fireEvent.click(screen.getByRole("button", { name: /edit redaction/i }));
    await screen.findByRole("checkbox", { name: /redact track #1/i });

    const tinyDraw = screen.getByTestId("stage-draw-area");
    fireEvent.pointerDown(tinyDraw, { clientX: 100, clientY: 100, pointerId: 1 });
    fireEvent.pointerUp(tinyDraw, { clientX: 103, clientY: 103, pointerId: 1 });

    expect(screen.queryByRole("group", { name: /drawn box/i })).toBeNull();
    expect((screen.getByRole("button", { name: /apply/i }) as HTMLButtonElement).disabled).toBe(true);

    const validDraw = screen.getByTestId("stage-draw-area");
    fireEvent.pointerDown(validDraw, { clientX: 100, clientY: 100, pointerId: 2 });
    fireEvent.pointerUp(validDraw, { clientX: 200, clientY: 200, pointerId: 2 });

    expect(screen.getByRole("group", { name: /drawn box/i })).toBeDefined();
    expect((screen.getByRole("button", { name: /apply/i }) as HTMLButtonElement).disabled).toBe(false);

    const list = screen.getByRole("list", { name: /detection list/i });
    fireEvent.click(within(list).getByRole("button", { name: /remove drawn box 1/i }));
    expect(screen.queryByRole("group", { name: /drawn box/i })).toBeNull();
    expect((screen.getByRole("button", { name: /apply/i }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("steps one frame forward and pauses on '.' in Edit mode", async () => {
    vi.spyOn(api, "getJobTrackBoxes").mockResolvedValue(makeTrackBoxesFile());

    render(<VideoResultViewer job={baseJob} detections={detections} onRetry={vi.fn()} />);

    fireEvent.click(screen.getByRole("button", { name: /edit redaction/i }));
    await screen.findByRole("checkbox", { name: /redact track #1/i });

    const video = screen.getByLabelText(/original clip\.mp4/i) as HTMLVideoElement;
    Object.defineProperty(video, "duration", { value: 3, configurable: true });
    Object.defineProperty(video, "currentTime", { value: 0, writable: true, configurable: true });
    const pause = vi.fn();
    video.pause = pause;

    fireEvent.keyDown(window, { key: "." });

    expect(video.currentTime).toBeCloseTo(1 / 30);
    expect(pause).toHaveBeenCalled();
  });

  it("still steps and seeks with a box on the video focused, while Space there toggles the box", async () => {
    vi.spyOn(api, "getJobTrackBoxes").mockResolvedValue(makeTrackBoxesFile());

    render(<VideoResultViewer job={baseJob} detections={detections} onRetry={vi.fn()} />);

    fireEvent.click(screen.getByRole("button", { name: /edit redaction/i }));
    const box = await screen.findByRole("checkbox", { name: /redact track #1/i });

    const video = screen.getByLabelText(/original clip\.mp4/i) as HTMLVideoElement;
    Object.defineProperty(video, "duration", { value: 3, configurable: true });
    Object.defineProperty(video, "currentTime", { value: 0, writable: true, configurable: true });
    video.pause = vi.fn();
    const play = vi.fn();
    video.play = play;

    box.focus();
    fireEvent.keyDown(box, { key: "." });
    expect(video.currentTime).toBeCloseTo(1 / 30);
    fireEvent.keyDown(box, { key: "ArrowRight" });
    expect(video.currentTime).toBeCloseTo(1 + 1 / 30);

    const checkedBefore = box.getAttribute("aria-checked");
    fireEvent.keyDown(box, { key: " " });
    expect(box.getAttribute("aria-checked")).not.toBe(checkedBefore);
    expect(play).not.toHaveBeenCalled();
  });

  it("seeks forward one second on ArrowRight in Edit mode", async () => {
    vi.spyOn(api, "getJobTrackBoxes").mockResolvedValue(makeTrackBoxesFile());

    render(<VideoResultViewer job={baseJob} detections={detections} onRetry={vi.fn()} />);

    fireEvent.click(screen.getByRole("button", { name: /edit redaction/i }));
    await screen.findByRole("checkbox", { name: /redact track #1/i });

    const video = screen.getByLabelText(/original clip\.mp4/i) as HTMLVideoElement;
    Object.defineProperty(video, "duration", { value: 3, configurable: true });
    Object.defineProperty(video, "currentTime", { value: 0, writable: true, configurable: true });

    fireEvent.keyDown(window, { key: "ArrowRight" });

    expect(video.currentTime).toBe(1);
  });

  it("ignores the frame and seek keys while a range input in the edit controls has focus", async () => {
    vi.spyOn(api, "getJobTrackBoxes").mockResolvedValue(makeTrackBoxesFile());

    render(<VideoResultViewer job={baseJob} detections={detections} onRetry={vi.fn()} />);

    fireEvent.click(screen.getByRole("button", { name: /edit redaction/i }));
    await screen.findByRole("checkbox", { name: /redact track #1/i });

    const video = screen.getByLabelText(/original clip\.mp4/i) as HTMLVideoElement;
    Object.defineProperty(video, "duration", { value: 3, configurable: true });
    Object.defineProperty(video, "currentTime", { value: 0.5, writable: true, configurable: true });
    const slider = screen.getAllByRole("slider")[0];

    fireEvent.keyDown(slider, { key: "." });
    fireEvent.keyDown(slider, { key: "ArrowRight" });

    expect(video.currentTime).toBe(0.5);
  });

  it("loads saved customTracks when opening Edit mode and keeps Apply disabled until something changes", async () => {
    vi.spyOn(api, "getJobTrackBoxes").mockResolvedValue(makeTrackBoxesFile());
    const jobWithCustom: Job = {
      ...baseJob,
      resultSummary: {
        ...baseJob.resultSummary,
        customTracks: [
          {
            keyframes: [{ ms: 0, box: [50, 50, 150, 150] }],
            endMs: 2500,
          },
        ],
      },
    };

    render(<VideoResultViewer job={jobWithCustom} detections={detections} onRetry={vi.fn()} />);

    fireEvent.click(screen.getByRole("button", { name: /edit redaction/i }));
    await screen.findByRole("checkbox", { name: /redact track #1/i });

    const list = screen.getByRole("list", { name: /detection list/i });
    expect(within(list).getByText(/custom #1/i)).toBeDefined();
    expect(screen.getByRole("button", { name: /select drawn box 1/i })).toBeDefined();
    expect((screen.getByRole("button", { name: /apply/i }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("a drawn box keeps the size and place it was dragged at, though the draw area stops above the controls", async () => {
    vi.spyOn(api, "getJobTrackBoxes").mockResolvedValue(makeTrackBoxesFile());
    const editSpy = vi.spyOn(api, "editVideoJob").mockResolvedValue({
      job: { ...baseJob, id: "video-job-2", status: "QUEUED" },
    });
    render(<VideoResultViewer job={baseJob} detections={detections} onRetry={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: /edit redaction/i }));
    await screen.findByRole("checkbox", { name: /redact track #1/i });

    // The frame shows the 1280x720 video at full size; the draw area is 56px shorter, as in the browser.
    const drawArea = screen.getByTestId("stage-draw-area");
    const rect = (width: number, height: number) =>
      ({ left: 0, top: 0, right: width, bottom: height, width, height, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
    vi.spyOn(drawArea, "getBoundingClientRect").mockReturnValue(rect(1280, 664));
    vi.spyOn(drawArea.parentElement!, "getBoundingClientRect").mockReturnValue(rect(1280, 720));

    fireEvent.pointerDown(drawArea, { clientX: 100, clientY: 100, pointerId: 1 });
    fireEvent.pointerUp(drawArea, { clientX: 200, clientY: 200, pointerId: 1 });
    fireEvent.click(screen.getByRole("button", { name: /apply/i }));

    await waitFor(() => {
      expect(editSpy).toHaveBeenCalledWith(
        "video-job-1",
        expect.objectContaining({ customTracks: [{ keyframes: [{ ms: 0, box: [100, 100, 200, 200] }], endMs: 3000 }] }),
      );
    });
  });

  it("lists every flagged track as Needs review beside the video, outside Edit mode too", async () => {
    vi.spyOn(api, "getJobTrackBoxes").mockResolvedValue(makeTrackBoxesFile());
    const flagged = [{ ...detections[0], reviewReasons: ["lowConfidence"], flaggedStartMs: 1200 }, detections[1]];
    const { container } = render(<VideoResultViewer job={baseJob} detections={flagged} onRetry={vi.fn()} />);
    const video = (await screen.findByLabelText(/redacted clip\.mp4/i)) as HTMLVideoElement;
    expect(screen.getByText(/needs review \(1\)/i)).toBeDefined();

    const list = screen.getByRole("list", { name: /detection list/i });
    expect(within(list).queryByText(/#2 face/i)).toBeNull();
    const row = within(list)
      .getByText(/#1 face/i)
      .closest("li")!;
    fireEvent.click(row);

    fireEvent.click(within(row).getByRole("button", { name: /flagged part/i }));
    await waitFor(() => expect(video.currentTime).toBeCloseTo(1.2, 1));
    // The track's box is outlined where the jump landed.
    await waitFor(() => expect(container.querySelector("svg rect")).not.toBeNull());

    fireEvent.click(within(row).getByRole("button", { name: /^start$/i }));
    await waitFor(() => expect(video.currentTime).toBeLessThan(0.05));
  });

  it("Unflag saves the track, drops its warning and the count but keeps its reason; Flag brings it back", async () => {
    const save = vi.spyOn(api, "setJobReview").mockResolvedValue({ job: baseJob });
    const flagged = [
      {
        ...detections[0],
        reviewReasons: ["Low confidence" as const],
        reviewNotes: ["low confidence at 0:00.5"],
        flaggedStartMs: 1200,
      },
      detections[1],
    ];
    vi.spyOn(api, "getBatchReport").mockResolvedValue({
      report: {
        batchId: "batch-1",
        status: "COMPLETED",
        totals: {
          images: 1,
          completed: 1,
          failed: 0,
          faces: 2,
          plates: 0,
          redacted: 1,
          whitelisted: 1,
          lowConfidence: 1,
        },
        images: [
          {
            jobId: baseJob.id,
            originalFilename: baseJob.originalFilename,
            status: "COMPLETED",
            counts: null,
            detections: flagged,
            needsReview: true,
            reviewReasons: ["Low confidence"],
            lowestRedactedConfidence: 0.94,
            largestReviewFaceWidth: null,
            reviewDetections: [],
            model: null,
            processingTimeMs: null,
            similarityThreshold: null,
            error: null,
          },
        ],
        lowConfidenceDetections: [],
        reviewImages: [
          {
            jobId: baseJob.id,
            originalFilename: baseJob.originalFilename,
            reviewReasons: ["Low confidence"],
          },
        ],
        reviewDetections: [],
      },
    });
    const batch = {
      id: "batch-1",
      name: "Video Batch",
      status: "COMPLETED",
      config: { style: "blur", strength: 15 },
      whitelistKeys: [],
      whitelistDeletedAt: null,
      createdAt: "2026-11-09T09:00:00Z",
      jobs: [baseJob],
    };
    render(
      <MemoryRouter>
        <BatchDetails
          batch={batch}
          onRefresh={vi.fn().mockResolvedValue(undefined)}
          onDelete={vi.fn()}
          onMessage={vi.fn()}
        />
      </MemoryRouter>,
    );
    const list = await screen.findByRole("list", { name: /detection list/i });
    const row = within(list)
      .getByText(/#1 face/i)
      .closest("li")!;
    fireEvent.click(row);

    fireEvent.click(within(row).getByRole("button", { name: /^unflag$/i }));
    await waitFor(() => expect(save).toHaveBeenCalledWith(baseJob.id, { reviewedTrackIds: [1] }));
    expect(within(row).queryByText(/needs review/i)).toBeNull();
    expect(within(row).getByText(/low confidence at 0:00\.5/i)).toBeDefined();
    expect(screen.getByText(/needs review \(0\)/i)).toBeDefined();

    fireEvent.click(within(row).getByRole("button", { name: /^flag$/i }));
    expect(within(row).getByText(/needs review/i)).toBeDefined();

    // The whole job can be marked reviewed too.
    fireEvent.click(screen.getByRole("checkbox", { name: /^reviewed$/i }));
    await waitFor(() => expect(save).toHaveBeenCalledWith(baseJob.id, expect.objectContaining({ reviewed: true })));
  });

  it("a track unflagged on the job shows unflagged in the Edit list", async () => {
    vi.spyOn(api, "getJobTrackBoxes").mockResolvedValue(makeTrackBoxesFile());
    const flagged = [
      { ...detections[0], lowConfidence: true, reviewReasons: ["lowConfidence"], flaggedStartMs: 1200 },
      detections[1],
    ];
    render(<VideoResultViewer job={{ ...baseJob, reviewedTrackIds: [1] }} detections={flagged} onRetry={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: /edit redaction/i }));
    await screen.findByRole("checkbox", { name: /redact track #1/i });

    const list = screen.getByRole("list", { name: /detection list/i });
    const row = within(list)
      .getByText(/#1 face/i)
      .closest("li")!;
    expect(within(row).queryByText(/needs review/i)).toBeNull();
    fireEvent.click(row);
    expect(within(row).getByRole("button", { name: /^flag$/i })).toBeDefined();
  });

  it("in Edit mode the list switches to Needs review, and Next flagged and N step through the flagged tracks", async () => {
    vi.spyOn(api, "getJobTrackBoxes").mockResolvedValue(makeTrackBoxesFile());
    const flagged = [
      { ...detections[0], reviewReasons: ["lowConfidence"], flaggedStartMs: 300 },
      { ...detections[1], reviewReasons: ["lowConfidence"], flaggedStartMs: 1200 },
    ];
    render(<VideoResultViewer job={{ ...baseJob, reviewedTrackIds: [] }} detections={flagged} onRetry={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: /edit redaction/i }));
    await screen.findByRole("checkbox", { name: /redact track #1/i });
    const video = screen.getByLabelText(/original clip\.mp4/i) as HTMLVideoElement;

    const selectedRow = () =>
      within(screen.getByRole("list", { name: /detection list/i }))
        .getAllByRole("listitem")
        .find((row) => row.getAttribute("aria-current") === "true");

    fireEvent.click(screen.getByRole("button", { name: /next flagged/i }));
    expect(screen.getByRole("button", { name: /needs review/i }).getAttribute("aria-pressed")).toBe("true");
    await waitFor(() => expect(selectedRow()?.textContent).toMatch(/#1 face/i));

    fireEvent.keyDown(window, { key: "n" });
    await waitFor(() => expect(selectedRow()?.textContent).toMatch(/#2 face/i));
    await waitFor(() => expect(video.currentTime).toBeCloseTo(1.2, 1));

    fireEvent.click(screen.getByRole("button", { name: /this frame/i }));
    expect(screen.getByRole("button", { name: /this frame/i }).getAttribute("aria-pressed")).toBe("true");
  });

  describe("bulk turn-off", () => {
    // Track 3 is a one-frame blip at 50 % confidence; track 4 lasts frames 0-60 at 10 %. Both start redacted.
    function busyTrackFile(): TrackBoxesFile {
      const file = makeTrackBoxesFile();
      const track4Boxes: number[][] = [];
      for (let f = 0; f <= 60; f++) track4Boxes.push([f, 900, 500, 960, 560]);
      file.tracks.push({ trackId: 3, label: "plate", boxes: [[0, 700, 100, 760, 130]] });
      file.tracks.push({ trackId: 4, label: "plate", boxes: track4Boxes });
      return file;
    }
    const busyDetections: Detection[] = [
      ...detections,
      { ...detections[0], label: "plate", confidence: 0.5, box: [700, 100, 760, 130], trackId: 3, endMs: 0 },
      { ...detections[0], label: "plate", confidence: 0.1, box: [900, 500, 960, 560], trackId: 4 },
    ];

    async function openEditor(job: Job = baseJob) {
      vi.spyOn(api, "getJobTrackBoxes").mockResolvedValue(busyTrackFile());
      const editSpy = vi.spyOn(api, "editVideoJob").mockResolvedValue({
        job: { ...baseJob, id: "video-job-2", status: "QUEUED" },
      });
      render(<VideoResultViewer job={job} detections={busyDetections} onRetry={vi.fn()} />);
      fireEvent.click(screen.getByRole("button", { name: /edit redaction/i }));
      await screen.findByRole("checkbox", { name: /redact track #1/i });
      return editSpy;
    }

    const isRedacted = (n: number) =>
      screen.getByRole("checkbox", { name: new RegExp(`redact track #${n}\\b`, "i") }).getAttribute("aria-checked");

    function drawOverTrack1() {
      const drawArea = screen.getByTestId("stage-draw-area");
      fireEvent.pointerDown(drawArea, { clientX: 80, clientY: 80, pointerId: 1 });
      fireEvent.pointerUp(drawArea, { clientX: 240, clientY: 240, pointerId: 1 });
    }

    it("an Unredact box turns off the track inside it, keeps it off, and is not saved as a redaction", async () => {
      const editSpy = await openEditor();

      fireEvent.click(screen.getByRole("button", { name: /drawing: redact/i }));
      expect(screen.getByRole("button", { name: /drawing: unredact/i })).toBeDefined();
      drawOverTrack1();

      expect(isRedacted(1)).toBe("false");
      expect(isRedacted(3)).toBe("true");
      expect(screen.getByText(/turns off 1 track/i)).toBeDefined();

      fireEvent.click(screen.getByRole("button", { name: /apply/i }));
      await waitFor(() => {
        expect(editSpy).toHaveBeenCalledWith(
          "video-job-1",
          expect.objectContaining({ redactTrackIds: [3, 4], customTracks: [], unredactTracks: [expect.anything()] }),
        );
      });
    });

    it("a track under an Unredact box can still be turned back on by itself, and stays on when reopened", async () => {
      const editSpy = await openEditor();
      fireEvent.click(screen.getByRole("button", { name: /drawing: redact/i }));
      drawOverTrack1();
      expect(isRedacted(1)).toBe("false");

      fireEvent.click(screen.getByRole("checkbox", { name: /redact track #1\b/i }));
      expect(isRedacted(1)).toBe("true");
      fireEvent.click(screen.getByRole("checkbox", { name: /redact track #1\b/i }));
      expect(isRedacted(1)).toBe("false");
      fireEvent.click(screen.getByRole("checkbox", { name: /redact track #1\b/i }));

      fireEvent.click(screen.getByRole("button", { name: /apply/i }));
      await waitFor(() =>
        expect(editSpy).toHaveBeenCalledWith("video-job-1", expect.objectContaining({ redactTrackIds: [1, 3, 4] })),
      );
      const saved = editSpy.mock.calls[0][1].unredactTracks;
      cleanup();

      // The edited job: track 1 still redacted, under the saved Unredact box. The override is kept.
      await openEditor({ ...baseJob, resultSummary: { ...baseJob.resultSummary, unredactTracks: saved } });
      expect(isRedacted(1)).toBe("true");
    });

    it("an Unredact box that ends before the track does leaves the track redacted", async () => {
      await openEditor();

      fireEvent.click(screen.getByRole("button", { name: /drawing: redact/i }));
      drawOverTrack1();
      expect(isRedacted(1)).toBe("false");

      // Track 1 lasts until 2 s; ending the box at 1 s means it no longer covers the whole track.
      const video = screen.getByLabelText(/original clip\.mp4/i) as HTMLVideoElement;
      Object.defineProperty(video, "currentTime", { value: 1.0, writable: true, configurable: true });
      fireEvent(video, new Event("seeked"));
      const list = screen.getByRole("list", { name: /detection list/i });
      fireEvent.click(within(list).getByRole("button", { name: /end here/i }));

      expect(isRedacted(1)).toBe("true");
    });

    it("an Unredact box leaves a track redacted when the track's box sticks out of it", async () => {
      await openEditor();

      fireEvent.click(screen.getByRole("button", { name: /drawing: redact/i }));
      // Track 1's box is [100, 100, 220, 220]; this box ends at 200, so the centre is inside but the box is not.
      const drawArea = screen.getByTestId("stage-draw-area");
      fireEvent.pointerDown(drawArea, { clientX: 80, clientY: 80, pointerId: 1 });
      fireEvent.pointerUp(drawArea, { clientX: 200, clientY: 200, pointerId: 1 });

      expect(isRedacted(1)).toBe("true");
      expect(screen.getByText(/turns off 0 tracks/i)).toBeDefined();
    });

    it("saves Unredact boxes with the edit and shows them again when Edit opens", async () => {
      const saved = [{ keyframes: [{ ms: 0, box: [80, 80, 240, 240] }], endMs: 3000 }];
      vi.spyOn(api, "getJobTrackBoxes").mockResolvedValue(busyTrackFile());
      const editSpy = vi.spyOn(api, "editVideoJob").mockResolvedValue({
        job: { ...baseJob, id: "video-job-2", status: "QUEUED" },
      });
      const job = { ...baseJob, resultSummary: { ...baseJob.resultSummary, unredactTracks: saved } };
      // As the edit saved it: the track the box covers was rendered unredacted.
      const edited = busyDetections.map((d) => (d.trackId === 1 ? { ...d, redacted: false } : d));
      render(<VideoResultViewer job={job} detections={edited} onRetry={vi.fn()} />);
      fireEvent.click(screen.getByRole("button", { name: /edit redaction/i }));
      await screen.findByRole("checkbox", { name: /redact track #1/i });

      expect(screen.getByText(/unredact #1/i)).toBeDefined();
      expect(isRedacted(1)).toBe("false");

      // Turning another track off changes the edit; Apply sends the box back so it stays saved.
      fireEvent.click(screen.getByRole("checkbox", { name: /redact track #3\b/i }));
      fireEvent.click(screen.getByRole("button", { name: /apply/i }));
      await waitFor(() => {
        expect(editSpy).toHaveBeenCalledWith(
          "video-job-1",
          expect.objectContaining({ redactTrackIds: [4], customTracks: [], unredactTracks: saved }),
        );
      });
    });

    it("says why a track inside an Unredact box on this frame is still redacted", async () => {
      await openEditor();

      // Track 1 is seen from 0 s to 2 s; a box drawn at 1 s does not cover its first second.
      const video = screen.getByLabelText(/original clip\.mp4/i) as HTMLVideoElement;
      Object.defineProperty(video, "currentTime", { value: 1.0, writable: true, configurable: true });
      fireEvent(video, new Event("seeked"));
      fireEvent.click(screen.getByRole("button", { name: /drawing: redact/i }));
      drawOverTrack1();

      const box = screen.getByRole("checkbox", { name: /redact track #1\b/i });
      expect(box.getAttribute("aria-checked")).toBe("true");
      expect(box.getAttribute("title")).toMatch(/before or after/i);
    });

    it("notes on a track that it sticks out of an Unredact box, with a button to where it does", async () => {
      await openEditor();

      fireEvent.click(screen.getByRole("button", { name: /drawing: redact/i }));
      // Track 1's box is [100, 100, 220, 220]: its centre is inside this box on every frame, but it sticks out.
      const drawArea = screen.getByTestId("stage-draw-area");
      fireEvent.pointerDown(drawArea, { clientX: 80, clientY: 80, pointerId: 1 });
      fireEvent.pointerUp(drawArea, { clientX: 200, clientY: 200, pointerId: 1 });

      const list = screen.getByRole("list", { name: /detection list/i });
      const row = within(list)
        .getByText(/sticks out of unredact #1/i)
        .closest("li")!;
      fireEvent.click(row);
      expect(within(row).getByRole("button", { name: /where it sticks out/i })).toBeDefined();
    });

    it("removing an Unredact box redacts its tracks again", async () => {
      await openEditor();

      fireEvent.click(screen.getByRole("button", { name: /drawing: redact/i }));
      drawOverTrack1();
      expect(isRedacted(1)).toBe("false");

      const list = screen.getByRole("list", { name: /detection list/i });
      fireEvent.click(within(list).getByRole("button", { name: /remove drawn box 1/i }));
      expect(isRedacted(1)).toBe("true");
    });

    it("turns off only the short tracks and Apply sends the rest", async () => {
      const editSpy = await openEditor();

      const shortButton = screen.getByRole("button", { name: /turn off 1 short track/i });
      fireEvent.click(shortButton);
      expect(isRedacted(3)).toBe("false");
      expect(isRedacted(4)).toBe("true");

      fireEvent.click(screen.getByRole("button", { name: /apply/i }));
      await waitFor(() => {
        expect(editSpy).toHaveBeenCalledWith(
          "video-job-1",
          expect.objectContaining({ redactTrackIds: expect.not.arrayContaining([3]) }),
        );
      });
      const sent = editSpy.mock.calls[0][1].redactTrackIds;
      expect(sent).toEqual(expect.arrayContaining([1, 4]));
    });

    it("pressing the short-tracks button again turns exactly those tracks back on", async () => {
      await openEditor();

      fireEvent.click(screen.getByRole("button", { name: /turn off 1 short track/i }));
      expect(isRedacted(3)).toBe("false");

      fireEvent.click(screen.getByRole("button", { name: /turn 1 short tracks? back on/i }));
      expect(isRedacted(3)).toBe("true");
      expect(isRedacted(4)).toBe("true");
      expect(screen.queryByRole("button", { name: /undo|weak/i })).toBeNull();
    });

    it("steps between a drawn box's keyframes, shows where it ends, and keeps focus off its buttons", async () => {
      await openEditor();

      const drawArea = screen.getByTestId("stage-draw-area");
      fireEvent.pointerDown(drawArea, { clientX: 300, clientY: 300, pointerId: 1 });
      fireEvent.pointerUp(drawArea, { clientX: 400, clientY: 400, pointerId: 1 });

      const video = screen.getByLabelText(/original clip\.mp4/i) as HTMLVideoElement;
      Object.defineProperty(video, "currentTime", { value: 1.0, writable: true, configurable: true });
      fireEvent(video, new Event("seeked"));
      const group = screen.getByRole("group", { name: /drawn box/i });
      fireEvent.pointerDown(group, { clientX: 350, clientY: 350, pointerId: 2 });
      fireEvent.pointerMove(group, { clientX: 450, clientY: 350, pointerId: 2 });
      fireEvent.pointerUp(group, { clientX: 450, clientY: 350, pointerId: 2 });

      const list = screen.getByRole("list", { name: /detection list/i });
      fireEvent.click(within(list).getByRole("button", { name: /previous keyframe/i }));
      expect(video.currentTime).toBe(0);
      fireEvent(video, new Event("seeked"));
      fireEvent.click(within(list).getByRole("button", { name: /next keyframe/i }));
      expect(video.currentTime).toBe(1);
      fireEvent(video, new Event("seeked"));

      const endHere = within(list).getByRole("button", { name: /end here/i });
      // Pressing a list button must not focus it, or Space would press it again instead of playing.
      const mouseDown = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
      endHere.dispatchEvent(mouseDown);
      expect(mouseDown.defaultPrevented).toBe(true);
      fireEvent.click(endHere);
      expect(
        within(list)
          .getByRole("button", { name: /ends here/i })
          .getAttribute("aria-pressed"),
      ).toBe("true");
    });

    it("seeks, pauses, and highlights the matched track on an external jumpRequest", async () => {
      vi.spyOn(api, "getJobTrackBoxes").mockResolvedValue(makeTrackBoxesFile());
      const { container, rerender } = render(
        <VideoResultViewer
          job={baseJob}
          detections={detections}
          onRetry={vi.fn()}
          jumpRequest={{ trackId: 2, seq: 1 }}
        />,
      );

      const video = (await screen.findByLabelText(/redacted clip\.mp4/i)) as HTMLVideoElement;
      const pauseSpy = vi.spyOn(video, "pause").mockImplementation(() => {});

      await waitFor(() => {
        expect(video.currentTime).toBeGreaterThan(0);
      });
      const landedAt = video.currentTime;
      expect(container.querySelector(".video-box-overlay rect")).toBeTruthy();

      // Re-rendering with the same seq does not re-jump after the user scrubs elsewhere.
      video.currentTime = 0;
      rerender(
        <VideoResultViewer
          job={baseJob}
          detections={detections}
          onRetry={vi.fn()}
          jumpRequest={{ trackId: 2, seq: 1 }}
        />,
      );
      expect(video.currentTime).toBe(0);

      // A new seq jumps again.
      rerender(
        <VideoResultViewer
          job={baseJob}
          detections={detections}
          onRetry={vi.fn()}
          jumpRequest={{ trackId: 2, seq: 2 }}
        />,
      );
      await waitFor(() => {
        expect(video.currentTime).toBeCloseTo(landedAt, 3);
      });
      expect(pauseSpy).toHaveBeenCalled();
    });
  });
});
