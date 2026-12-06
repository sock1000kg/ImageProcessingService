import { beforeEach, describe, expect, it, vi } from "vitest";
import { Readable } from "node:stream";
import { gzipSync } from "node:zlib";
import { applyJobEvent } from "../../src/services/job-events.service";
import * as jobRepository from "../../src/repositories/job.repository";
import { RESULTS_BUCKET, storage, UPLOADS_BUCKET } from "../../src/storage";
import { JobStatus } from "../../src/generated/prisma/client";

describe("Job Event Redelivery & Video Track List Unit Tests", () => {
  const batchId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const jobId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  const oldJobId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
  const tracksKey = `${batchId}/${jobId}/tracks.json.gz`;

  const sampleTracks = [
    {
      trackId: 1,
      label: "face",
      startMs: 0,
      endMs: 4200,
      maxConfidence: 0.93,
      meanConfidence: 0.81,
      redacted: true,
      whitelisted: false,
      bestFrameMs: 1200,
      box: [34, 12, 120, 250],
      lowConfidenceRanges: [],
      gapRanges: [],
      boxes: [
        [0, 34, 12, 120, 250],
        [1, 36, 12, 122, 251],
      ],
    },
    {
      trackId: 2,
      label: "plate",
      startMs: 1000,
      endMs: 3000,
      maxConfidence: 0.88,
      meanConfidence: 0.79,
      redacted: true,
      whitelisted: false,
      bestFrameMs: 2000,
      box: [200, 300, 400, 380],
      lowConfidenceRanges: [],
      gapRanges: [],
      boxes: [[30, 200, 300, 400, 380]],
    },
  ];

  const sampleCounts = {
    faceTracks: 1,
    plateTracks: 1,
    whitelistedFaceTracks: 0,
    whitelistedPlateTracks: 0,
    redactedTracks: 2,
    lowConfidenceTracks: 0,
  };

  const sampleVideoMeta = {
    width: 1920,
    height: 1080,
    fps: 30,
    durationMs: 5000,
    frames: 150,
    hasAudio: true,
  };

  const processingVideoJob = {
    id: jobId,
    batchId,
    originalFilename: "dashcam.mp4",
    inputKey: `${batchId}/${jobId}/input.mp4`,
    outputKey: `${batchId}/${jobId}/result.mp4`,
    inputBytes: 500000,
    resultBytes: null,
    status: JobStatus.PROCESSING,
    progress: 90,
    stage: "RENDERING",
    resultSummary: null,
    error: null,
    whitelistRefs: [],
    replacesJobId: null,
    createdAt: new Date("2026-12-01T09:00:00Z"),
    updatedAt: new Date("2026-12-01T09:01:00Z"),
  };

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("reads tracks from tracks.json.gz on video COMPLETED, strips boxes, and preserves counts", async () => {
    vi.spyOn(jobRepository, "getJob").mockResolvedValue(processingVideoJob as any);
    vi.spyOn(storage, "statObject").mockResolvedValue(420000);

    const gz = gzipSync(
      Buffer.from(
        JSON.stringify({
          version: 1,
          fps: 30,
          width: 1920,
          height: 1080,
          tracks: sampleTracks,
        }),
      ),
    );
    const getStreamSpy = vi.spyOn(storage, "getObjectStream").mockResolvedValue({
      stream: Readable.from([gz]),
      contentType: "application/gzip",
    });

    let savedState: any = null;
    vi.spyOn(jobRepository, "updateJobState").mockImplementation(async (_id, state) => {
      savedState = state;
    });

    await applyJobEvent({
      jobId,
      status: "COMPLETED",
      progress: 100,
      stage: "DONE",
      resultSummary: {
        video: sampleVideoMeta,
        counts: sampleCounts,
        redaction: { style: "blur", strength: 15, padding: 0.1 },
        model: "yolov8n-oiv7",
        tracker: "bytetrack",
        tracksKey,
        processingTimeMs: 9500,
      } as any,
      timestamp: new Date().toISOString(),
    });

    expect(getStreamSpy).toHaveBeenCalledWith(RESULTS_BUCKET, tracksKey);
    expect(savedState.status).toBe(JobStatus.COMPLETED);
    expect(savedState.resultSummary.counts).toEqual(sampleCounts);
    expect(savedState.resultSummary.tracks).toHaveLength(2);
    for (const track of savedState.resultSummary.tracks) {
      expect(track).not.toHaveProperty("boxes");
    }
    expect(savedState.resultSummary.tracks[0].trackId).toBe(1);
    expect(savedState.resultSummary.tracks[1].trackId).toBe(2);
  });

  it("skips getObjectStream and preserves stored summary when job is already COMPLETED", async () => {
    const storedSummary = {
      video: sampleVideoMeta,
      counts: sampleCounts,
      tracks: sampleTracks.map(({ boxes: _boxes, ...t }) => t),
      tracksKey,
      processingTimeMs: 9500,
    };
    const completedJob = {
      ...processingVideoJob,
      status: JobStatus.COMPLETED,
      progress: 100,
      stage: "DONE",
      resultBytes: 420000,
      resultSummary: storedSummary,
    };

    vi.spyOn(jobRepository, "getJob").mockResolvedValue(completedJob as any);
    vi.spyOn(storage, "statObject").mockResolvedValue(420000);
    const getStreamSpy = vi.spyOn(storage, "getObjectStream");
    const updateSpy = vi.spyOn(jobRepository, "updateJobState").mockResolvedValue();

    await applyJobEvent({
      jobId,
      status: "COMPLETED",
      progress: 100,
      stage: "DONE",
      resultSummary: {
        video: sampleVideoMeta,
        counts: sampleCounts,
        tracksKey,
        processingTimeMs: 9500,
      } as any,
      timestamp: new Date().toISOString(),
    });

    expect(getStreamSpy).not.toHaveBeenCalled();
    if (updateSpy.mock.calls.length > 0) {
      expect(updateSpy.mock.calls[0][1].resultSummary).toEqual(storedSummary);
    }
  });

  it("saves COMPLETED with tracks: [] when getObjectStream returns null", async () => {
    vi.spyOn(jobRepository, "getJob").mockResolvedValue(processingVideoJob as any);
    vi.spyOn(storage, "getObjectStream").mockResolvedValue(null);
    vi.spyOn(storage, "statObject").mockResolvedValue(420000);
    vi.spyOn(console, "error").mockImplementation(() => {});
    let savedState: any = null;
    const updateSpy = vi.spyOn(jobRepository, "updateJobState").mockImplementation(async (_id, state) => {
      savedState = state;
    });

    await applyJobEvent({
      jobId,
      status: "COMPLETED",
      progress: 100,
      stage: "DONE",
      resultSummary: {
        video: sampleVideoMeta,
        counts: sampleCounts,
        tracksKey,
        processingTimeMs: 9500,
      } as any,
      timestamp: new Date().toISOString(),
    });

    expect(updateSpy).toHaveBeenCalled();
    expect(savedState.status).toBe(JobStatus.COMPLETED);
    expect(savedState.resultSummary.tracks).toEqual([]);
  });

  it("rejects and does not call updateJobState when getObjectStream throws", async () => {
    vi.spyOn(jobRepository, "getJob").mockResolvedValue(processingVideoJob as any);
    vi.spyOn(storage, "getObjectStream").mockRejectedValue(new Error("MinIO down"));
    const updateSpy = vi.spyOn(jobRepository, "updateJobState").mockResolvedValue();

    await expect(
      applyJobEvent({
        jobId,
        status: "COMPLETED",
        progress: 100,
        stage: "DONE",
        resultSummary: {
          video: sampleVideoMeta,
          counts: sampleCounts,
          tracksKey,
          processingTimeMs: 9500,
        } as any,
        timestamp: new Date().toISOString(),
      }),
    ).rejects.toThrow("MinIO down");

    expect(updateSpy).not.toHaveBeenCalled();
  });

  it("saves COMPLETED with tracks: [] when tracks.json.gz contains invalid JSON", async () => {
    vi.spyOn(jobRepository, "getJob").mockResolvedValue(processingVideoJob as any);
    vi.spyOn(storage, "statObject").mockResolvedValue(420000);

    const badGz = gzipSync(Buffer.from("{not-valid-json"));
    vi.spyOn(storage, "getObjectStream").mockResolvedValue({
      stream: Readable.from([badGz]),
      contentType: "application/gzip",
    });
    vi.spyOn(console, "error").mockImplementation(() => {});

    let savedState: any = null;
    vi.spyOn(jobRepository, "updateJobState").mockImplementation(async (_id, state) => {
      savedState = state;
    });

    await applyJobEvent({
      jobId,
      status: "COMPLETED",
      progress: 100,
      stage: "DONE",
      resultSummary: {
        video: sampleVideoMeta,
        counts: sampleCounts,
        tracksKey,
        processingTimeMs: 9500,
      } as any,
      timestamp: new Date().toISOString(),
    });

    expect(savedState.status).toBe(JobStatus.COMPLETED);
    expect(savedState.resultSummary.tracks).toEqual([]);
  });

  it("does not read tracks.json.gz and keeps stored tracks on video-render edit COMPLETED", async () => {
    const storedTracks = sampleTracks.map(({ boxes: _boxes, ...t }) => t);
    const editJob = {
      ...processingVideoJob,
      replacesJobId: oldJobId,
      resultSummary: {
        video: sampleVideoMeta,
        counts: sampleCounts,
        tracks: storedTracks,
        tracksKey,
      },
    };
    const oldJob = {
      ...processingVideoJob,
      id: oldJobId,
      inputKey: `${batchId}/${oldJobId}/input.mp4`,
      outputKey: `${batchId}/${oldJobId}/result.mp4`,
      status: JobStatus.COMPLETED,
    };

    vi.spyOn(jobRepository, "getJob").mockImplementation(async (id) => {
      if (id === jobId) return editJob as any;
      if (id === oldJobId) return oldJob as any;
      return null;
    });
    vi.spyOn(storage, "statObject").mockResolvedValue(430000);
    const getStreamSpy = vi.spyOn(storage, "getObjectStream");
    vi.spyOn(storage, "deleteObject").mockResolvedValue();
    vi.spyOn(jobRepository, "deleteJob").mockResolvedValue();
    vi.spyOn(jobRepository, "clearJobReplacesJobId").mockResolvedValue();

    let savedState: any = null;
    vi.spyOn(jobRepository, "updateJobState").mockImplementation(async (_id, state) => {
      savedState = state;
    });

    await applyJobEvent({
      jobId,
      status: "COMPLETED",
      progress: 100,
      stage: "DONE",
      resultSummary: {
        video: sampleVideoMeta,
        tracksKey,
        redactTrackIds: [1],
        customTracks: [],
        redaction: { style: "blur", strength: 15, padding: 0.1 },
        processingTimeMs: 3000,
      } as any,
      timestamp: new Date().toISOString(),
    });

    expect(getStreamSpy).not.toHaveBeenCalled();
    expect(savedState.resultSummary.tracks).toEqual(storedTracks);
  });

  it("completes old job deletion and clears replacesJobId on redelivery after deleteJob failure", async () => {
    const storedTracks = sampleTracks.map(({ boxes: _boxes, ...t }) => t);
    const editJobRow = {
      ...processingVideoJob,
      replacesJobId: oldJobId,
      resultSummary: {
        video: sampleVideoMeta,
        counts: sampleCounts,
        tracks: storedTracks,
        tracksKey,
      },
    };
    const oldJob = {
      ...processingVideoJob,
      id: oldJobId,
      inputKey: `${batchId}/${oldJobId}/input.mp4`,
      outputKey: `${batchId}/${oldJobId}/result.mp4`,
      status: JobStatus.COMPLETED,
    };

    const event = {
      jobId,
      status: "COMPLETED" as const,
      progress: 100,
      stage: "DONE",
      resultSummary: {
        video: sampleVideoMeta,
        tracksKey,
        redactTrackIds: [1],
        customTracks: [],
        redaction: { style: "blur", strength: 15, padding: 0.1 },
        processingTimeMs: 3000,
      } as any,
      timestamp: new Date().toISOString(),
    };

    // First delivery: row is PROCESSING, deleteJob(old) throws
    vi.spyOn(jobRepository, "getJob").mockImplementation(async (id) => {
      if (id === jobId) return editJobRow as any;
      if (id === oldJobId) return oldJob as any;
      return null;
    });
    vi.spyOn(storage, "statObject").mockResolvedValue(430000);
    vi.spyOn(jobRepository, "updateJobState").mockResolvedValue();
    const deleteObjSpy = vi.spyOn(storage, "deleteObject").mockResolvedValue();
    const deleteJobSpy = vi.spyOn(jobRepository, "deleteJob").mockRejectedValueOnce(new Error("DB timeout"));
    const clearSpy = vi.spyOn(jobRepository, "clearJobReplacesJobId").mockResolvedValue();

    await expect(applyJobEvent(event)).rejects.toThrow("DB timeout");
    expect(clearSpy).not.toHaveBeenCalled();

    // Redelivery: row is now COMPLETED, replacesJobId still set
    editJobRow.status = JobStatus.COMPLETED;
    deleteObjSpy.mockClear();
    deleteJobSpy.mockResolvedValueOnce();

    await applyJobEvent(event);

    expect(deleteObjSpy).toHaveBeenCalledWith(RESULTS_BUCKET, oldJob.outputKey);
    expect(deleteObjSpy).toHaveBeenCalledWith(UPLOADS_BUCKET, oldJob.inputKey);
    expect(deleteJobSpy).toHaveBeenCalledWith(oldJobId);
    expect(clearSpy).toHaveBeenCalledWith(jobId);
  });
});
