import { PassThrough, Readable } from "node:stream";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextFunction, Request, Response } from "express";
import { applyJobEvent } from "../../src/services/job-events.service";
import { deleteJobById, editJob, editVideoJob } from "../../src/services/job.service";
import * as jobRepository from "../../src/repositories/job.repository";
import * as messaging from "../../src/messaging";
import * as retentionService from "../../src/services/retention.service";
import { RESULTS_BUCKET, storage, UPLOADS_BUCKET } from "../../src/storage";
import { JobStatus } from "../../src/generated/prisma/client";
import { buildVideoRenderCommand, VideoRenderCommand } from "../../src/domain";
import { editVideoBodySchema } from "../../src/dto";
import { getJobTracksHandler } from "../../src/controllers/jobs.controller";

describe("Video Edit Unit Tests (Task 12)", () => {
  const userId = "123e4567-e89b-42d3-a456-426614174000";
  const batchId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const jobId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  const tracksKey = `${batchId}/${jobId}/tracks.json.gz`;

  const defaultBatch = {
    id: batchId,
    userId,
    name: "Video Batch",
    config: {
      targets: ["face", "plate"],
      style: "blur",
      strength: 15,
      padding: 0.1,
      quality: "high",
      format: "original",
      faceConfidenceThreshold: 0.17,
      plateConfidenceThreshold: 0.11,
      reviewThreshold: 0.25,
      similarityThreshold: 0.45,
    },
    whitelistKeys: [],
    whitelistNames: {},
    whitelistDeletedAt: new Date("2026-11-09T10:00:00Z"),
    startedAt: new Date("2026-11-09T09:00:00Z"),
    createdAt: new Date("2026-11-09T08:00:00Z"),
  };

  const completedVideoJob = {
    id: jobId,
    batchId,
    originalFilename: "clip.mp4",
    inputKey: `${batchId}/${jobId}/input.mp4`,
    outputKey: `${batchId}/${jobId}/result.mp4`,
    inputBytes: 500000,
    resultBytes: 450000,
    status: JobStatus.COMPLETED,
    progress: 100,
    stage: "DONE",
    resultSummary: {
      video: { width: 1920, height: 1080, fps: 30, durationMs: 10000, frames: 300, hasAudio: true },
      counts: { faceTracks: 2, plateTracks: 0, whitelistedFaceTracks: 1, redactedTracks: 1, lowConfidenceTracks: 0 },
      tracks: [
        { trackId: 1, label: "face", startMs: 0, endMs: 5000, redacted: true, whitelisted: false },
        { trackId: 2, label: "face", startMs: 1000, endMs: 6000, redacted: false, whitelisted: true },
      ],
      tracksKey,
      sourceKey: `${batchId}/${jobId}/source.mp4`,
      processingTimeMs: 4200,
    },
    error: null,
    whitelistRefs: [],
    replacesJobId: null,
    reviewedAt: new Date("2026-11-09T09:03:00Z"),
    reviewedTrackIds: [1],
    createdAt: new Date("2026-11-09T09:01:00Z"),
    updatedAt: new Date("2026-11-09T09:02:00Z"),
  };

  const completedImageJob = {
    ...completedVideoJob,
    id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
    originalFilename: "photo.jpg",
    inputKey: `${batchId}/cccccccc-cccc-4ccc-8ccc-cccccccccccc/input.jpg`,
    outputKey: `${batchId}/cccccccc-cccc-4ccc-8ccc-cccccccccccc/result.jpg`,
    resultSummary: {
      imageSize: [1920, 1080],
      detections: [{ label: "face", box: [10, 10, 50, 50], redacted: true }],
    },
  };

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  describe("1. buildVideoRenderCommand (§2D Contract)", () => {
    it("builds exact §2D command shape and omits strength for blackout", () => {
      const customTracks = [
        { keyframes: [{ ms: 1000, box: [10, 20, 30, 40] as [number, number, number, number] }], endMs: 2500 },
      ];
      const command = buildVideoRenderCommand({
        jobId: "render-vid-1",
        batchId,
        inputKey: `${batchId}/render-vid-1/input.mp4`,
        outputKey: `${batchId}/render-vid-1/result.mp4`,
        redaction: { style: "blur", strength: 15, padding: 0.1 },
        quality: "high",
        tracksKey,
        redactTrackIds: [1, 3],
        customTracks,
        sourceKey: null,
      });

      expect(command).toEqual({
        jobId: "render-vid-1",
        batchId,
        type: "video-render",
        input: { bucket: "uploads", key: `${batchId}/render-vid-1/input.mp4` },
        output: { bucket: "results", key: `${batchId}/render-vid-1/result.mp4` },
        params: {
          redaction: { style: "blur", strength: 15, padding: 0.1 },
          output: { quality: "high" },
          tracks: { bucket: "results", key: tracksKey },
          redactTrackIds: [1, 3],
          customTracks,
        },
      });

      const blackoutCommand = buildVideoRenderCommand({
        jobId: "render-vid-2",
        batchId,
        inputKey: `${batchId}/render-vid-2/input.mp4`,
        outputKey: `${batchId}/render-vid-2/result.mp4`,
        redaction: { style: "blackout", padding: 0.05 },
        quality: "high",
        tracksKey,
        redactTrackIds: [],
        customTracks: [],
        sourceKey: null,
      });
      expect("strength" in blackoutCommand.params.redaction).toBe(false);
    });

    it("reads the CFR source copy when sourceKey is set and the upload when it is null", () => {
      const sourceKey = `${batchId}/${jobId}/source.mp4`;
      const fromCopy = buildVideoRenderCommand({
        jobId: "render-vid-3",
        batchId,
        inputKey: `${batchId}/render-vid-3/input.mp4`,
        outputKey: `${batchId}/render-vid-3/result.mp4`,
        redaction: { style: "blur", strength: 15, padding: 0.1 },
        quality: "high",
        tracksKey,
        redactTrackIds: [],
        customTracks: [],
        sourceKey,
      });
      expect(fromCopy.input).toEqual({ bucket: "results", key: sourceKey });

      const fromUpload = buildVideoRenderCommand({
        jobId: "render-vid-4",
        batchId,
        inputKey: `${batchId}/render-vid-4/input.mp4`,
        outputKey: `${batchId}/render-vid-4/result.mp4`,
        redaction: { style: "blur", strength: 15, padding: 0.1 },
        quality: "high",
        tracksKey,
        redactTrackIds: [],
        customTracks: [],
        sourceKey: null,
      });
      expect(fromUpload.input).toEqual({ bucket: "uploads", key: `${batchId}/render-vid-4/input.mp4` });
    });
  });

  describe("2. Service: editVideoJob creation, chaining, and guards", () => {
    it("deduplicates redactTrackIds, updates tracks summary, and publishes video-render on jobs.video", async () => {
      vi.spyOn(jobRepository, "getJobOwnedByUser").mockResolvedValue(completedVideoJob as any);
      vi.spyOn(jobRepository, "getActiveEditJob").mockResolvedValue(null);
      vi.spyOn(storage, "objectExists").mockResolvedValue(true);
      vi.spyOn(jobRepository, "getBatch").mockResolvedValue(defaultBatch as any);
      vi.spyOn(storage, "copyObject").mockResolvedValue();

      let insertedData: any = null;
      vi.spyOn(jobRepository, "insertEditJob").mockImplementation(async (data) => {
        insertedData = data;
        return { ...completedVideoJob, ...data, status: JobStatus.PENDING } as any;
      });
      vi.spyOn(jobRepository, "updateJobQueued").mockResolvedValue();
      vi.spyOn(jobRepository, "getJob").mockImplementation(async (id) => ({
        ...completedVideoJob,
        ...insertedData,
        id,
        status: JobStatus.QUEUED,
      }));

      let publishedSubject = "";
      let publishedCommand: VideoRenderCommand | null = null;
      vi.spyOn(messaging, "publishJob").mockImplementation(async (subject, payload) => {
        publishedSubject = subject;
        publishedCommand = payload as unknown as VideoRenderCommand;
      });

      const customTracks = [
        { keyframes: [{ ms: 500, box: [100, 100, 200, 200] as [number, number, number, number] }], endMs: 1500 },
      ];
      const unredactTracks = [
        { keyframes: [{ ms: 0, box: [0, 600, 300, 720] as [number, number, number, number] }], endMs: 3000 },
      ];
      const result = await editVideoJob(jobId, userId, {
        redactTrackIds: [2, 2],
        customTracks,
        unredactTracks,
      });

      // Ticked tracks keep their ticks on the edited version; the job-level reviewed mark is not copied.
      expect(insertedData.reviewedTrackIds).toEqual([1]);
      expect("reviewedAt" in insertedData).toBe(false);

      expect(publishedSubject).toBe("jobs.video");
      expect(publishedCommand?.type).toBe("video-render");
      expect(publishedCommand?.input).toEqual({
        bucket: "results",
        key: `${batchId}/${jobId}/source.mp4`,
      });
      expect(publishedCommand?.params.tracks).toEqual({ bucket: "results", key: tracksKey });
      expect(publishedCommand?.params.redactTrackIds).toEqual([2]);
      expect(publishedCommand?.params.customTracks).toEqual(customTracks);
      expect(publishedCommand?.output.key).toMatch(/result\.mp4$/);

      expect(insertedData.replacesJobId).toBe(jobId);
      expect(insertedData.resultSummary.sourceKey).toBe(`${batchId}/${jobId}/source.mp4`);
      expect(insertedData.resultSummary.tracks).toEqual([
        expect.objectContaining({ trackId: 1, redacted: false }),
        expect.objectContaining({ trackId: 2, redacted: true }),
      ]);
      expect(insertedData.resultSummary.counts.redactedTracks).toBe(1);
      expect(insertedData.resultSummary.customTracks).toEqual(customTracks);
      // Unredact boxes are kept for the editor only; the Engine gets just the track ids they leave out.
      expect(insertedData.resultSummary.unredactTracks).toEqual(unredactTracks);
      expect(publishedCommand?.params).not.toHaveProperty("unredactTracks");
      expect(result.status).toBe(JobStatus.QUEUED);
    });

    it("reuses the original tracksKey when editing an already-edited video job", async () => {
      const editedVideoJob = {
        ...completedVideoJob,
        id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
        inputKey: `${batchId}/dddddddd-dddd-4ddd-8ddd-dddddddddddd/input.mp4`,
        outputKey: `${batchId}/dddddddd-dddd-4ddd-8ddd-dddddddddddd/result.mp4`,
      };
      vi.spyOn(jobRepository, "getJobOwnedByUser").mockResolvedValue(editedVideoJob as any);
      vi.spyOn(jobRepository, "getActiveEditJob").mockResolvedValue(null);
      vi.spyOn(storage, "objectExists").mockResolvedValue(true);
      vi.spyOn(jobRepository, "getBatch").mockResolvedValue(defaultBatch as any);
      vi.spyOn(storage, "copyObject").mockResolvedValue();
      vi.spyOn(jobRepository, "insertEditJob").mockImplementation(
        async (data) => ({ ...editedVideoJob, ...data }) as any,
      );
      vi.spyOn(jobRepository, "updateJobQueued").mockResolvedValue();
      vi.spyOn(jobRepository, "getJob").mockImplementation(
        async (id) => ({ ...editedVideoJob, id, status: JobStatus.QUEUED }) as any,
      );

      let publishedCommand: VideoRenderCommand | null = null;
      vi.spyOn(messaging, "publishJob").mockImplementation(async (_subject, payload) => {
        publishedCommand = payload as unknown as VideoRenderCommand;
      });

      await editVideoJob(editedVideoJob.id, userId, { redactTrackIds: [1], customTracks: [] });
      expect(publishedCommand?.params.tracks.key).toBe(tracksKey);
    });

    it("enforces tracksKey, media kind, track existence, and refuses a second edit while one runs", async () => {
      const jobWithoutTracksKey = {
        ...completedVideoJob,
        resultSummary: { video: completedVideoJob.resultSummary.video, counts: { redactedTracks: 0 }, tracks: [] },
      };
      vi.spyOn(jobRepository, "getJobOwnedByUser").mockResolvedValue(jobWithoutTracksKey as any);
      vi.spyOn(jobRepository, "getActiveEditJob").mockResolvedValue(null);
      vi.spyOn(storage, "objectExists").mockResolvedValue(true);
      vi.spyOn(jobRepository, "getBatch").mockResolvedValue(defaultBatch as any);

      await expect(editVideoJob(jobId, userId, { redactTrackIds: [], customTracks: [] })).rejects.toMatchObject({
        status: 409,
        code: "JOB_NOT_EDITABLE",
      });

      // Video on editJob -> 409 JOB_NOT_EDITABLE
      vi.spyOn(jobRepository, "getJobOwnedByUser").mockResolvedValue(completedVideoJob as any);
      await expect(editJob(jobId, userId, { redactIndices: [0], addedBoxes: [] })).rejects.toMatchObject({
        status: 409,
        code: "JOB_NOT_EDITABLE",
      });

      // Image on editVideoJob -> 409 JOB_NOT_EDITABLE
      vi.spyOn(jobRepository, "getJobOwnedByUser").mockResolvedValue(completedImageJob as any);
      await expect(
        editVideoJob(completedImageJob.id, userId, { redactTrackIds: [], customTracks: [] }),
      ).rejects.toMatchObject({
        status: 409,
        code: "JOB_NOT_EDITABLE",
      });

      // Unknown track id -> 400 TRACK_NOT_FOUND
      vi.spyOn(jobRepository, "getJobOwnedByUser").mockResolvedValue(completedVideoJob as any);
      await expect(editVideoJob(jobId, userId, { redactTrackIds: [999], customTracks: [] })).rejects.toMatchObject({
        status: 400,
        code: "TRACK_NOT_FOUND",
      });

      // Active edit -> 409 JOB_ACTIVE, not the running row, and nothing published
      const activeEdit = {
        ...completedVideoJob,
        id: "active-edit-1",
        status: JobStatus.PROCESSING,
        replacesJobId: jobId,
      };
      vi.spyOn(jobRepository, "getActiveEditJob").mockResolvedValue(activeEdit as any);
      const publishSpy = vi.spyOn(messaging, "publishJob").mockResolvedValue();

      await expect(editVideoJob(jobId, userId, { redactTrackIds: [1], customTracks: [] })).rejects.toMatchObject({
        status: 409,
        code: "JOB_ACTIVE",
      });
      expect(publishSpy).not.toHaveBeenCalled();
    });
  });

  describe("3. DTO: editVideoBodySchema validation", () => {
    it("rejects equal keyframe ms, endMs < last keyframe, unknown fields, and blur strength 60; accepts omitted customTracks", () => {
      const equalMs = editVideoBodySchema.safeParse({
        redactTrackIds: [1],
        customTracks: [
          {
            keyframes: [
              { ms: 1000, box: [0, 0, 10, 10] },
              { ms: 1000, box: [5, 5, 15, 15] },
            ],
            endMs: 2000,
          },
        ],
      });
      expect(equalMs.success).toBe(false);

      const badEndMs = editVideoBodySchema.safeParse({
        redactTrackIds: [1],
        customTracks: [{ keyframes: [{ ms: 1000, box: [0, 0, 10, 10] }], endMs: 900 }],
      });
      expect(badEndMs.success).toBe(false);

      const unknownField = editVideoBodySchema.safeParse({
        redactTrackIds: [1],
        extra: true,
      });
      expect(unknownField.success).toBe(false);

      const badStrength = editVideoBodySchema.safeParse({
        redactTrackIds: [1],
        style: "blur",
        strength: 60,
      });
      expect(badStrength.success).toBe(false);

      const noCustomTracks = editVideoBodySchema.safeParse({
        redactTrackIds: [1],
      });
      expect(noCustomTracks.success).toBe(true);
      if (noCustomTracks.success) {
        expect(noCustomTracks.data.customTracks).toEqual([]);
      }
    });
  });

  describe("4. Completion: applyJobEvent with B4 COMPLETED event", () => {
    it("preserves tracks, adopts clamped customTracks, deletes old result/input, and never deletes tracksKey", async () => {
      const editRowId = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
      const oldRow = {
        ...completedVideoJob,
        id: jobId,
        inputKey: `${batchId}/${jobId}/input.mp4`,
        outputKey: `${batchId}/${jobId}/result.mp4`,
      };
      const editRow = {
        ...completedVideoJob,
        id: editRowId,
        inputKey: `${batchId}/${editRowId}/input.mp4`,
        outputKey: `${batchId}/${editRowId}/result.mp4`,
        status: JobStatus.PROCESSING,
        replacesJobId: jobId,
        resultSummary: {
          ...completedVideoJob.resultSummary,
          tracks: [
            { trackId: 1, label: "face", startMs: 0, endMs: 5000, redacted: false, whitelisted: false },
            { trackId: 2, label: "face", startMs: 1000, endMs: 6000, redacted: true, whitelisted: true },
          ],
          counts: { ...completedVideoJob.resultSummary.counts, redactedTracks: 1 },
          customTracks: [{ keyframes: [{ ms: 500, box: [-10, 10, 100, 100] }], endMs: 1500 }],
        },
      };

      vi.spyOn(jobRepository, "getJob").mockImplementation(async (id) => {
        if (id === editRowId) return editRow as any;
        if (id === jobId) return oldRow as any;
        return null;
      });
      vi.spyOn(storage, "statObject").mockResolvedValue(460000);

      let savedSummary: any = null;
      vi.spyOn(jobRepository, "updateJobState").mockImplementation(async (_id, state) => {
        savedSummary = state.resultSummary;
      });
      vi.spyOn(jobRepository, "deleteJob").mockResolvedValue();
      vi.spyOn(jobRepository, "clearJobReplacesJobId").mockResolvedValue();
      const deleteObjSpy = vi.spyOn(storage, "deleteObject").mockResolvedValue();

      const clampedCustomTracks = [{ keyframes: [{ ms: 500, box: [0, 10, 100, 100] }], endMs: 1500 }];
      await applyJobEvent({
        jobId: editRowId,
        status: "COMPLETED",
        progress: 100,
        stage: "DONE",
        resultSummary: {
          video: completedVideoJob.resultSummary.video,
          tracksKey,
          redactTrackIds: [2],
          customTracks: clampedCustomTracks,
          redaction: { style: "blur", strength: 15, padding: 0.1 },
          processingTimeMs: 3000,
        } as any,
        timestamp: new Date().toISOString(),
      });

      expect(savedSummary.tracks).toHaveLength(2);
      expect(savedSummary.customTracks).toEqual(clampedCustomTracks);
      expect(deleteObjSpy).toHaveBeenCalledWith(RESULTS_BUCKET, oldRow.outputKey);
      expect(deleteObjSpy).toHaveBeenCalledWith(UPLOADS_BUCKET, oldRow.inputKey);
      expect(deleteObjSpy).not.toHaveBeenCalledWith(RESULTS_BUCKET, tracksKey);
      expect(deleteObjSpy).not.toHaveBeenCalledWith(RESULTS_BUCKET, `${batchId}/${jobId}/source.mp4`);
    });
  });

  describe("5. Deletion: deleteJobById tracksKey cleanup and active edit guard", () => {
    it("deletes tracksKey and sourceKey when count is 0, keeps both when count is 1, and throws 409 JOB_ACTIVE when edit is active", async () => {
      const sourceKey = `${batchId}/${jobId}/source.mp4`;
      vi.spyOn(jobRepository, "getJobOwnedByUser").mockResolvedValue(completedVideoJob as any);
      vi.spyOn(jobRepository, "countOtherJobsWithInput").mockResolvedValue(0);
      vi.spyOn(jobRepository, "countJobsByBatchId").mockResolvedValue(2);
      vi.spyOn(jobRepository, "deleteJob").mockResolvedValue();
      vi.spyOn(retentionService, "checkAndCleanBatchWhitelist").mockResolvedValue();

      // Active edit -> 409 JOB_ACTIVE, no deletes
      vi.spyOn(jobRepository, "getActiveEditJob").mockResolvedValue({ id: "active-edit" } as any);
      const deleteObjSpy = vi.spyOn(storage, "deleteObject").mockResolvedValue();

      await expect(deleteJobById(jobId, userId)).rejects.toMatchObject({ status: 409, code: "JOB_ACTIVE" });
      expect(deleteObjSpy).not.toHaveBeenCalled();

      // Count 1 -> tracksKey NOT deleted
      vi.spyOn(jobRepository, "getActiveEditJob").mockResolvedValue(null);
      vi.spyOn(jobRepository, "countOtherJobsWithTracksKey").mockResolvedValue(1);
      await deleteJobById(jobId, userId);
      expect(deleteObjSpy).toHaveBeenCalledWith(UPLOADS_BUCKET, completedVideoJob.inputKey);
      expect(deleteObjSpy).toHaveBeenCalledWith(RESULTS_BUCKET, completedVideoJob.outputKey);
      expect(deleteObjSpy).not.toHaveBeenCalledWith(RESULTS_BUCKET, tracksKey);
      expect(deleteObjSpy).not.toHaveBeenCalledWith(RESULTS_BUCKET, sourceKey);

      // Count 0 -> tracksKey and sourceKey ARE deleted
      deleteObjSpy.mockClear();
      vi.spyOn(jobRepository, "countOtherJobsWithTracksKey").mockResolvedValue(0);
      await deleteJobById(jobId, userId);
      expect(deleteObjSpy).toHaveBeenCalledWith(RESULTS_BUCKET, tracksKey);
      expect(deleteObjSpy).toHaveBeenCalledWith(RESULTS_BUCKET, sourceKey);
    });
  });

  describe("6. Controller: getJobTracksHandler", () => {
    function createMockRes() {
      const streamOut = new PassThrough();
      const headers: Record<string, string> = {};
      const chunks: Buffer[] = [];
      streamOut.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
      const res = Object.assign(streamOut, {
        setHeader: vi.fn((key: string, value: string | number) => {
          headers[key.toLowerCase()] = String(value);
        }),
      });
      return { res: res as unknown as Response, headers, chunks };
    }

    it("streams gzipped track boxes with Content-Encoding: gzip and Cache-Control: private, no-store", async () => {
      vi.spyOn(jobRepository, "getJobOwnedByUser").mockResolvedValue(completedVideoJob as any);
      const payload = Buffer.from("gzipped-bytes");
      vi.spyOn(storage, "getObjectStream").mockResolvedValue({
        stream: Readable.from([payload]),
        contentLength: payload.length,
      });

      const req = { params: { id: jobId }, authUser: { id: userId } } as unknown as Request;
      const { res, headers, chunks } = createMockRes();
      const next = vi.fn() as unknown as NextFunction;

      await getJobTracksHandler(req, res, next);

      expect(next).not.toHaveBeenCalled();
      expect(headers["content-type"]).toBe("application/json");
      expect(headers["content-encoding"]).toBe("gzip");
      expect(headers["cache-control"]).toBe("private, no-store");
      expect(headers["content-length"]).toBe(String(payload.length));
      expect(Buffer.concat(chunks)).toEqual(payload);
    });

    it("passes 404 to next for a job without tracksKey or another user's job", async () => {
      const next = vi.fn();
      const { res } = createMockRes();

      // Job without tracksKey
      vi.spyOn(jobRepository, "getJobOwnedByUser").mockResolvedValue(completedImageJob as any);
      await getJobTracksHandler(
        { params: { id: completedImageJob.id }, authUser: { id: userId } } as unknown as Request,
        res,
        next,
      );
      expect(next).toHaveBeenCalledWith(expect.objectContaining({ status: 404, code: "TRACKS_NOT_FOUND" }));

      // Another user's job (getJobOwnedByUser returns null)
      next.mockClear();
      vi.spyOn(jobRepository, "getJobOwnedByUser").mockResolvedValue(null);
      await getJobTracksHandler(
        { params: { id: jobId }, authUser: { id: "other-user" } } as unknown as Request,
        res,
        next,
      );
      expect(next).toHaveBeenCalledWith(expect.objectContaining({ status: 404 }));
    });
  });
});
