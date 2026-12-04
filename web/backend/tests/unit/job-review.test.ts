import { beforeEach, describe, expect, it, vi } from "vitest";
import { setJobReview } from "../../src/services/job.service";
import * as jobRepository from "../../src/repositories/job.repository";
import { JobStatus } from "../../src/generated/prisma/client";
import { jobReviewBodySchema } from "../../src/dto";

describe("job review marks", () => {
  const userId = "123e4567-e89b-42d3-a456-426614174000";
  const jobId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  const job = {
    id: jobId,
    batchId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    originalFilename: "clip.mp4",
    status: JobStatus.COMPLETED,
    progress: 100,
    stage: "DONE",
    resultSummary: null,
    error: null,
    replacesJobId: null,
    reviewedAt: null,
    reviewedTrackIds: [],
    createdAt: new Date("2026-11-09T09:01:00Z"),
    updatedAt: new Date("2026-11-09T09:02:00Z"),
  };

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("saves the job tick and the ticked tracks, without repeats and in order", async () => {
    vi.spyOn(jobRepository, "getJobOwnedByUser").mockResolvedValue(job as never);
    const update = vi
      .spyOn(jobRepository, "updateJobReview")
      .mockResolvedValue({ ...job, reviewedAt: new Date(), reviewedTrackIds: [2, 5] } as never);

    const result = await setJobReview(jobId, userId, { reviewed: true, reviewedTrackIds: [5, 2, 5] });

    expect(update).toHaveBeenCalledWith(jobId, { reviewed: true, reviewedTrackIds: [2, 5] });
    expect(result.reviewed).toBe(true);
    expect(result.reviewedTrackIds).toEqual([2, 5]);
  });

  it("refuses a job that is still running, and one the user does not own", async () => {
    vi.spyOn(jobRepository, "getJobOwnedByUser").mockResolvedValueOnce({
      ...job,
      status: JobStatus.PROCESSING,
    } as never);
    await expect(setJobReview(jobId, userId, { reviewed: true })).rejects.toMatchObject({ status: 409 });

    vi.spyOn(jobRepository, "getJobOwnedByUser").mockResolvedValueOnce(null);
    await expect(setJobReview(jobId, userId, { reviewed: true })).rejects.toMatchObject({ status: 404 });
  });

  it("needs at least one of reviewed and reviewedTrackIds", () => {
    expect(jobReviewBodySchema.safeParse({}).success).toBe(false);
    expect(jobReviewBodySchema.safeParse({ reviewed: false }).success).toBe(true);
    expect(jobReviewBodySchema.safeParse({ reviewedTrackIds: [-1] }).success).toBe(false);
  });
});
