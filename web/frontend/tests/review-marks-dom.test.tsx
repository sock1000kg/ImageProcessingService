// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as api from "../src/api";
import { BatchDetails } from "../src/components/BatchDetails";
import { Batch, BatchReport, Detection, Job } from "../src/types";

vi.mock("../src/hooks/usePresignedUrl", () => ({
  usePresignedUrl: vi.fn((path?: string | null) => ({
    url: path ? `http://localhost:9000/mock-${path}` : null,
    forPath: path ?? null,
    loading: false,
    error: false,
  })),
  clearPresignedUrlCache: vi.fn(),
}));

function makeDetection(overrides: Partial<Detection> = {}): Detection {
  return {
    label: "face",
    confidence: 0.62,
    box: [10, 20, 100, 120],
    redacted: true,
    whitelisted: false,
    whitelistRef: null,
    similarity: null,
    lowConfidence: true,
    needsReview: true,
    similarityNearThreshold: false,
    reviewReasons: ["Low confidence"],
    ...overrides,
  };
}

function makeJob(id: string, filename: string, overrides: Partial<Job> = {}): Job {
  return {
    id,
    batchId: "batch-1",
    originalFilename: filename,
    status: "COMPLETED",
    progress: 100,
    stage: "DONE",
    resultSummary: {
      counts: { faces: 1 },
      ...(filename.endsWith(".mp4") ? { tracksKey: `${id}/tracks.json.gz` } : {}),
    },
    error: null,
    reviewed: false,
    reviewedTrackIds: [],
    createdAt: "2026-11-09T09:00:00Z",
    updatedAt: "2026-11-09T09:01:00Z",
    ...overrides,
  };
}

function makeBatch(jobs: Job[]): Batch {
  return {
    id: "batch-1",
    name: "Review Marks Batch",
    status: "COMPLETED",
    config: { style: "blur", strength: 15 },
    whitelistKeys: [],
    whitelistDeletedAt: null,
    startedAt: "2026-11-09T09:00:00Z",
    createdAt: "2026-11-09T09:00:00Z",
    jobs,
  };
}

function makeReport(jobs: Job[], detectionsByJob: Record<string, Detection[]>): BatchReport {
  const images = jobs.map((job) => {
    const detections = detectionsByJob[job.id] ?? [];
    const hasFlags = detections.some((d) => d.reviewReasons.length > 0);
    const reviewReasons = hasFlags ? (["Low confidence"] as const) : [];
    const reviewed = Boolean(job.reviewed);
    return {
      jobId: job.id,
      originalFilename: job.originalFilename,
      status: job.status,
      counts: { faces: detections.length },
      detections,
      needsReview: reviewReasons.length > 0 && !reviewed,
      reviewReasons: [...reviewReasons],
      lowestRedactedConfidence: 0.62,
      largestReviewFaceWidth: null,
      reviewDetections: [],
      model: null,
      processingTimeMs: null,
      similarityThreshold: null,
      error: null,
    };
  });

  return {
    batchId: "batch-1",
    status: "COMPLETED",
    totals: {
      images: jobs.length,
      completed: jobs.length,
      failed: 0,
      faces: jobs.length,
      plates: 0,
      redacted: jobs.length,
      whitelisted: 0,
      lowConfidence: 1,
    },
    images,
    lowConfidenceDetections: [],
    reviewImages: images
      .filter((img) => img.needsReview)
      .map((img) => ({
        jobId: img.jobId,
        originalFilename: img.originalFilename,
        reviewReasons: img.reviewReasons,
      })),
    reviewDetections: [],
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("Instant review marks and privacy guard", () => {
  beforeEach(() => {
    vi.spyOn(api, "request").mockResolvedValue({});
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("clears row Needs review and report review list at once while save is pending, survives job switch, and does not refetch", async () => {
    const jobA = makeJob("job-a", "a.jpg");
    const jobB = makeJob("job-b", "b.jpg");
    const batch = makeBatch([jobA, jobB]);
    const report = makeReport([jobA, jobB], {
      "job-a": [makeDetection()],
      "job-b": [],
    });

    const saveDeferred = deferred<{ job: Job }>();
    const saveSpy = vi.spyOn(api, "setJobReview").mockReturnValue(saveDeferred.promise);
    const reportSpy = vi.spyOn(api, "getBatchReport").mockResolvedValue({ report });
    const onRefresh = vi.fn().mockResolvedValue(undefined);

    render(
      <MemoryRouter>
        <BatchDetails batch={batch} onRefresh={onRefresh} onDelete={vi.fn()} onMessage={vi.fn()} />
      </MemoryRouter>,
    );

    // Wait for initial report load
    const reportCard = document.querySelector(".details-report-card") as HTMLElement;
    await waitFor(() => expect(within(reportCard).getByText("a.jpg")).toBeDefined());
    expect(reportSpy).toHaveBeenCalledTimes(1);

    // Click Reviewed while save is still pending
    const tick = screen.getByRole("checkbox", { name: /^reviewed$/i }) as HTMLInputElement;
    fireEvent.click(tick);

    expect(tick.checked).toBe(true);
    const rowA = screen.getByRole("button", { name: /^a\.jpg/i });
    expect(within(rowA).queryByText(/needs review/i)).toBeNull();
    expect(within(reportCard).getByText(/no items need review/i)).toBeDefined();

    // Switch to job B and back to job A while save is still pending
    fireEvent.click(screen.getByRole("button", { name: /^b\.jpg/i }));
    fireEvent.click(screen.getByRole("button", { name: /^a\.jpg/i }));

    expect((screen.getByRole("checkbox", { name: /^reviewed$/i }) as HTMLInputElement).checked).toBe(true);
    expect(saveSpy).toHaveBeenCalledTimes(1);

    // Resolve save: no batch refresh or report refetch
    await act(async () => {
      saveDeferred.resolve({ job: { ...jobA, reviewed: true } });
      await saveDeferred.promise;
    });

    expect(onRefresh).not.toHaveBeenCalled();
    expect(reportSpy).toHaveBeenCalledTimes(1);
  });

  it("coalesces three quick track clicks into one in-flight request followed by one request with all three tracks", async () => {
    const videoJob = makeJob("job-v", "clip.mp4");
    const batch = makeBatch([videoJob]);
    const trackDetections: Detection[] = [
      makeDetection({ trackId: 1, startMs: 0, endMs: 1000 }),
      makeDetection({ trackId: 2, startMs: 1000, endMs: 2000 }),
      makeDetection({ trackId: 3, startMs: 2000, endMs: 3000 }),
    ];
    const report = makeReport([videoJob], { "job-v": trackDetections });

    const firstSave = deferred<{ job: Job }>();
    const secondSave = deferred<{ job: Job }>();
    const saveSpy = vi
      .spyOn(api, "setJobReview")
      .mockReturnValueOnce(firstSave.promise)
      .mockReturnValueOnce(secondSave.promise);
    vi.spyOn(api, "getBatchReport").mockResolvedValue({ report });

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
    const rows = within(list).getAllByRole("listitem");

    // Click Unflag on track 1, then track 2, then track 3 while first save is pending
    fireEvent.click(rows[0]);
    fireEvent.click(within(rows[0]).getByRole("button", { name: /^unflag$/i }));

    fireEvent.click(rows[1]);
    fireEvent.click(within(rows[1]).getByRole("button", { name: /^unflag$/i }));

    fireEvent.click(rows[2]);
    fireEvent.click(within(rows[2]).getByRole("button", { name: /^unflag$/i }));

    expect(saveSpy).toHaveBeenCalledTimes(1);
    expect(saveSpy).toHaveBeenNthCalledWith(1, "job-v", { reviewedTrackIds: [1] });

    // Resolve first save -> exactly one more request is sent holding all three tracks
    await act(async () => {
      firstSave.resolve({ job: { ...videoJob, reviewedTrackIds: [1] } });
      await firstSave.promise;
    });

    await waitFor(() => expect(saveSpy).toHaveBeenCalledTimes(2));
    expect(saveSpy).toHaveBeenNthCalledWith(2, "job-v", { reviewedTrackIds: [1, 2, 3] });

    await act(async () => {
      secondSave.resolve({ job: { ...videoJob, reviewedTrackIds: [1, 2, 3] } });
      await secondSave.promise;
    });

    expect(saveSpy).toHaveBeenCalledTimes(2);
  });

  it("keeps a set mark when rerendered with older batch data", async () => {
    const jobA = makeJob("job-a", "a.jpg", { reviewed: false });
    const batch = makeBatch([jobA]);
    const report = makeReport([jobA], { "job-a": [makeDetection()] });

    vi.spyOn(api, "setJobReview").mockResolvedValue({ job: { ...jobA, reviewed: true } });
    vi.spyOn(api, "getBatchReport").mockResolvedValue({ report });

    const { rerender } = render(
      <MemoryRouter>
        <BatchDetails
          batch={batch}
          onRefresh={vi.fn().mockResolvedValue(undefined)}
          onDelete={vi.fn()}
          onMessage={vi.fn()}
        />
      </MemoryRouter>,
    );

    const tick = await screen.findByRole("checkbox", { name: /^reviewed$/i });
    fireEvent.click(tick);
    await waitFor(() => expect(api.setJobReview).toHaveBeenCalledTimes(1));

    // Rerender with a fresh batch object carrying older reviewed: false
    const olderBatch = makeBatch([makeJob("job-a", "a.jpg", { reviewed: false })]);
    rerender(
      <MemoryRouter>
        <BatchDetails
          batch={olderBatch}
          onRefresh={vi.fn().mockResolvedValue(undefined)}
          onDelete={vi.fn()}
          onMessage={vi.fn()}
        />
      </MemoryRouter>,
    );

    expect((screen.getByRole("checkbox", { name: /^reviewed$/i }) as HTMLInputElement).checked).toBe(true);
  });

  it("rolls back job A on save failure after switching to job B while keeping B's mark and reporting the error", async () => {
    const jobA = makeJob("job-a", "a.jpg");
    const jobB = makeJob("job-b", "b.jpg");
    const batch = makeBatch([jobA, jobB]);
    const report = makeReport([jobA, jobB], {
      "job-a": [makeDetection()],
      "job-b": [makeDetection()],
    });

    const saveA = deferred<{ job: Job }>();
    const saveB = deferred<{ job: Job }>();
    vi.spyOn(api, "setJobReview").mockImplementation((jobId) => {
      if (jobId === "job-a") return saveA.promise;
      return saveB.promise;
    });
    vi.spyOn(api, "getBatchReport").mockResolvedValue({ report });
    const onMessage = vi.fn();

    render(
      <MemoryRouter>
        <BatchDetails
          batch={batch}
          onRefresh={vi.fn().mockResolvedValue(undefined)}
          onDelete={vi.fn()}
          onMessage={onMessage}
        />
      </MemoryRouter>,
    );

    const imageList = document.querySelector(".image-list") as HTMLElement;
    // Tick A
    fireEvent.click(await screen.findByRole("checkbox", { name: /^reviewed$/i }));
    // Switch to B and tick B
    fireEvent.click(within(imageList).getByRole("button", { name: /^b\.jpg/i }));
    fireEvent.click(screen.getByRole("checkbox", { name: /^reviewed$/i }));

    // Resolve B, fail A
    await act(async () => {
      saveB.resolve({ job: { ...jobB, reviewed: true } });
      await saveB.promise;
    });
    await act(async () => {
      saveA.reject(new Error("Save failed for A"));
      await saveA.promise.catch(() => undefined);
    });

    expect(onMessage).toHaveBeenCalledWith("Save failed for A", { variant: "error" });

    // B's mark stays
    expect((screen.getByRole("checkbox", { name: /^reviewed$/i }) as HTMLInputElement).checked).toBe(true);

    // Switch back to A -> A's mark went back
    fireEvent.click(within(imageList).getByRole("button", { name: /^a\.jpg/i }));
    expect((screen.getByRole("checkbox", { name: /^reviewed$/i }) as HTMLInputElement).checked).toBe(false);
  });

  it("disables Edit redaction until the report has loaded for both an image and a video", async () => {
    const imgJob = makeJob("job-img", "photo.jpg");
    const vidJob = makeJob("job-vid", "clip.mp4");
    const batch = makeBatch([imgJob, vidJob]);
    const report = makeReport([imgJob, vidJob], {
      "job-img": [makeDetection()],
      "job-vid": [makeDetection({ trackId: 1 })],
    });

    const reportDeferred = deferred<{ report: BatchReport }>();
    vi.spyOn(api, "getBatchReport").mockReturnValue(reportDeferred.promise);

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

    // Image Edit redaction is disabled while report is pending
    const imgEditBtn = screen.getByRole("button", { name: /edit redaction/i }) as HTMLButtonElement;
    expect(imgEditBtn.disabled).toBe(true);

    const imageList = document.querySelector(".image-list") as HTMLElement;
    // Video Edit redaction is also disabled while report is pending
    fireEvent.click(within(imageList).getByRole("button", { name: /^clip\.mp4/i }));
    const vidEditBtn = screen.getByRole("button", { name: /edit redaction/i }) as HTMLButtonElement;
    expect(vidEditBtn.disabled).toBe(true);

    // Resolve report -> Edit redaction becomes enabled for video and image
    await act(async () => {
      reportDeferred.resolve({ report });
      await reportDeferred.promise;
    });

    expect((screen.getByRole("button", { name: /edit redaction/i }) as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(within(imageList).getByRole("button", { name: /^photo\.jpg/i }));
    expect((screen.getByRole("button", { name: /edit redaction/i }) as HTMLButtonElement).disabled).toBe(false);
  });
});
