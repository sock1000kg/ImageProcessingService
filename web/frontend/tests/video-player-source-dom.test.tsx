// @vitest-environment happy-dom
import { StrictMode } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as api from "../src/api";
import { VideoResultViewer } from "../src/components/VideoResultViewer";
import { clearPresignedUrlCache } from "../src/hooks/usePresignedUrl";

const job = (id: string) =>
  ({
    id,
    batchId: "b",
    originalFilename: "clip.mp4",
    status: "COMPLETED",
    progress: 100,
    stage: "DONE",
    resultSummary: { video: { width: 640, height: 360, fps: 30, durationMs: 3000 }, tracksKey: "k", tracks: [] },
    error: null,
    createdAt: "",
    updatedAt: "",
  }) as never;

describe("Video player source", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    clearPresignedUrlCache();
  });
  it("plays the newly selected video after leaving another video in Edit mode", async () => {
    vi.spyOn(api, "request").mockImplementation(async (url: string) => ({
      url: `https://x${url}`,
      expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
    }));
    vi.spyOn(api, "getJobTrackBoxes").mockResolvedValue({ version: 1, fps: 30, width: 640, height: 360, tracks: [] });
    const { rerender, container } = render(<VideoResultViewer job={job("A")} detections={[]} onRetry={vi.fn()} />);
    await waitFor(() => expect(container.querySelector("video")?.getAttribute("src")).toContain("/A/result"));
    fireEvent.click(screen.getByRole("button", { name: /edit redaction/i }));
    await waitFor(() => expect(container.querySelector("video")?.getAttribute("src")).toContain("/A/original"));
    rerender(<VideoResultViewer job={job("B")} detections={[]} onRetry={vi.fn()} />);
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50));
    });
    expect(container.querySelector("video")?.getAttribute("src") ?? "NO VIDEO").toContain("/B/result");
  });

  it("reloads the video with a fresh URL when it fails to load before any refresh", async () => {
    let calls = 0;
    vi.spyOn(api, "request").mockImplementation(async () => {
      calls += 1;
      return { url: `https://x/result-${calls}.mp4`, expiresAt: new Date(Date.now() + 3_600_000).toISOString() };
    });
    const { container } = render(<VideoResultViewer job={job("A")} detections={[]} onRetry={vi.fn()} />);
    await waitFor(() => expect(container.querySelector("video")?.getAttribute("src")).toContain("result-1"));

    fireEvent.error(container.querySelector("video")!);

    await waitFor(() => expect(container.querySelector("video")?.getAttribute("src")).toContain("result-2"));
  });

  it("stops the video download when the player leaves the page", async () => {
    vi.spyOn(api, "request").mockImplementation(async (url: string) => ({
      url: `https://x${url}`,
      expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
    }));
    const { container, unmount } = render(<VideoResultViewer job={job("A")} detections={[]} onRetry={vi.fn()} />);
    await waitFor(() => expect(container.querySelector("video")?.getAttribute("src")).toContain("/A/result"));
    const video = container.querySelector("video")!;

    unmount();

    await waitFor(() => expect(video.getAttribute("src")).toBeNull());
  });

  it("keeps the video's source when React checks the player by mounting it twice", async () => {
    vi.spyOn(api, "request").mockImplementation(async (url: string) => ({
      url: `https://x${url}`,
      expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
    }));
    // A first visit caches the signed URL, so the second visit renders the player on its very first render.
    const first = render(<VideoResultViewer job={job("A")} detections={[]} onRetry={vi.fn()} />);
    await waitFor(() => expect(first.container.querySelector("video")?.getAttribute("src")).toContain("/A/result"));
    first.unmount();

    const { container } = render(
      <StrictMode>
        <VideoResultViewer job={job("A")} detections={[]} onRetry={vi.fn()} />
      </StrictMode>,
    );
    await waitFor(() => expect(container.querySelector("video")).not.toBeNull());
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(container.querySelector("video")?.getAttribute("src")).toContain("/A/result");
  });
});
