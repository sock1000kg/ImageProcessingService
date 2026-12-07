/**
 * Single-job operations: read, delete, retry a failed job, edit (re-render) a finished image or video,
 * and serve per-frame video track boxes.
 */
import { randomUUID } from "node:crypto";
import path from "node:path";
import {
  countJobsByBatchId,
  countOtherJobsWithInput,
  countOtherJobsWithTracksKey,
  deleteJob,
  getActiveEditJob,
  getActiveRetryJob,
  getBatch,
  getJob,
  getJobOwnedByUser,
  insertEditJob,
  insertRetryJob,
  updateJobQueued,
  updateJobReview,
} from "../repositories/job.repository";
import { publishJob } from "../messaging";
import { RESULTS_BUCKET, storage, UPLOADS_BUCKET } from "../storage";
import { Job, JobStatus } from "../generated/prisma/client";
import {
  buildImageRedactCommand,
  buildImageRenderCommand,
  buildVideoRedactCommand,
  buildVideoRenderCommand,
  RenderBox,
  resolveOutputExtension,
  videoSourceKey,
} from "../domain";
import { isVideoFilename } from "../media-types";
import {
  DEFAULT_REDACTION_STRENGTHS,
  EditJobInput,
  EditVideoJobInput,
  JobResponseDTO,
  parseBatchConfigJson,
  toJobListResponse,
  toJobResponse,
} from "../dto";
import { BatchConfig, RedactionStyle } from "../types";
import { badRequest, conflict, gone, notFound, unavailable } from "../errors";
import { deleteBatchById } from "./batch.service";
import { checkAndCleanBatchWhitelist } from "./retention.service";

/**
 * Deletes one of the user's jobs and its files. 409 JOB_ACTIVE while the job is queued or processing.
 * Deleting the last job deletes the whole batch; otherwise the batch's uploaded reference faces are cleaned up if
 * this was the last unfinished job.
 */
export async function deleteJobById(id: string, userId: string): Promise<void> {
  const job = await getJobOwnedByUser(id, userId);
  if (!job) {
    throw notFound("Job not found");
  }

  if (job.status === JobStatus.QUEUED || job.status === JobStatus.PROCESSING) {
    throw conflict("Cannot delete an active job", "JOB_ACTIVE");
  }

  // Why active edit check: An active edit job still reads this job's input and tracks files.
  if (await getActiveEditJob(job.id)) {
    throw conflict("Wait for the edit of this file to finish", "JOB_ACTIVE");
  }

  // Files first, row last. If a file delete fails, the row stays as the only record of what is left and the user can
  // delete again (S3 deletes of a missing key succeed, so retrying is safe). Swallowing the error here would delete the
  // row and leave the file, possibly a private original, with nothing pointing at it.
  try {
    // A retry reuses the failed job's input, so other jobs may still need this file (to run, or for "Show original").
    if ((await countOtherJobsWithInput(job.inputKey, job.id)) === 0) {
      await storage.deleteObject(UPLOADS_BUCKET, job.inputKey);
    }
    await storage.deleteObject(RESULTS_BUCKET, job.outputKey);
    const summary = job.resultSummary as Record<string, unknown> | null;
    const tracksKey = typeof summary?.tracksKey === "string" ? summary.tracksKey : null;
    // Why count: A failed or active edit row carries the same tracksKey while the original still needs it.
    if (tracksKey && (await countOtherJobsWithTracksKey(tracksKey, job.id)) === 0) {
      await storage.deleteObject(RESULTS_BUCKET, tracksKey);
      // The CFR copy always travels with the tracks file (same job lineage), so the same reference count decides both.
      const sourceKey = videoSourceKey(summary);
      if (sourceKey) {
        await storage.deleteObject(RESULTS_BUCKET, sourceKey);
      }
    }
  } catch (err) {
    console.error(`Failed to delete files of job ${job.id}`, err);
    throw unavailable("Storage is unavailable, the job was not deleted. Try again.");
  }

  const totalJobs = await countJobsByBatchId(job.batchId);
  if (totalJobs <= 1) {
    await deleteBatchById(job.batchId, userId);
  } else {
    await deleteJob(job.id);
    await checkAndCleanBatchWhitelist(job.batchId);
  }
}

/** Returns one of the user's jobs, or null if it is missing, someone else's, or its batch is being deleted. */
export async function getJobById(id: string, userId: string): Promise<JobResponseDTO | null> {
  const job = await getJobOwnedByUser(id, userId);
  return toJobResponse(job);
}

/**
 * Runs a FAILED job again as a new job on the same input, with the batch's settings and reference faces.
 *
 * Why a new row instead of resetting the old one: the failed job keeps its error for the report, and the retry gets
 * its own result key. 409 WHITELIST_FACES_MISSING when some reference faces were already deleted; the client can
 * confirm with acceptMissingFaces to run with the faces that are left.
 */
export async function retryFailedJob(
  id: string,
  userId: string,
  options?: { acceptMissingFaces?: boolean },
): Promise<JobResponseDTO> {
  const failedJob = await getJobOwnedByUser(id, userId);
  if (!failedJob) {
    throw gone("Job not found or its batch has expired", "JOB_EXPIRED");
  }
  // Why edit guard: Re-running image-redact on an edit job would discard user-drawn boxes and overrides.
  if (failedJob.replacesJobId) {
    throw badRequest("Edit jobs cannot be retried", "JOB_NOT_RETRYABLE");
  }
  if (failedJob.status !== JobStatus.FAILED) {
    throw badRequest("Only FAILED jobs can be retried", "JOB_NOT_FAILED");
  }

  const batch = await getBatch(failedJob.batchId);
  if (!batch) {
    throw gone("Batch has expired", "BATCH_EXPIRED");
  }
  if (!(await storage.objectExists(UPLOADS_BUCKET, failedJob.inputKey))) {
    throw gone("Original input has expired and cannot be retried", "INPUT_EXPIRED");
  }

  // Someone already retried this job (double click, two tabs, or a client retrying after a timeout): any other job
  // in the batch on the same input that has not failed is that retry. Return it instead of queuing a second copy.
  const activeRetry = await getActiveRetryJob(failedJob);
  if (activeRetry) {
    return toJobResponse(activeRetry)!;
  }

  const survivingKeys: string[] = [];
  for (const whitelistKey of batch.whitelistKeys) {
    if (await storage.objectExists(UPLOADS_BUCKET, whitelistKey)) {
      survivingKeys.push(whitelistKey);
    }
  }

  const missingCount = batch.whitelistKeys.length - survivingKeys.length;
  if (missingCount > 0 && !options?.acceptMissingFaces) {
    throw conflict("Some allow list faces are no longer available", "WHITELIST_FACES_MISSING", {
      missing: missingCount,
      total: batch.whitelistKeys.length,
    });
  }

  const whitelistRefs =
    survivingKeys.length < batch.whitelistKeys.length
      ? survivingKeys.map((key) => batch.whitelistKeys.indexOf(key))
      : [];

  const batchConfig = parseBatchConfigJson(batch.config);
  // A video goes back to the video pool, as when the batch started (startBatch); the image worker cannot read it.
  const isVideo = isVideoFilename(failedJob.originalFilename);
  const outputExt = isVideo ? "mp4" : resolveOutputExtension(batchConfig.format, failedJob.originalFilename);
  const retryJobId = randomUUID();
  const retryJob = {
    id: retryJobId,
    batchId: failedJob.batchId,
    originalFilename: failedJob.originalFilename,
    inputKey: failedJob.inputKey,
    outputKey: `${failedJob.batchId}/${retryJobId}/result.${outputExt}`,
    inputBytes: failedJob.inputBytes,
    whitelistRefs,
  };
  await insertRetryJob(retryJob);

  try {
    const command = (isVideo ? buildVideoRedactCommand : buildImageRedactCommand)({
      jobId: retryJob.id,
      batchId: retryJob.batchId,
      inputKey: retryJob.inputKey,
      outputKey: retryJob.outputKey,
      config: batchConfig,
      whitelistKeys: survivingKeys,
    });
    await publishJob(isVideo ? "jobs.video" : "jobs.image", command);
    await updateJobQueued(retryJob.id);
  } catch (error) {
    await deleteJob(retryJob.id);
    console.error(`Failed to publish retry command for job ${id}`, error);
    throw unavailable("Job queue is unavailable");
  }

  const createdRetry = await getJob(retryJob.id);
  if (!createdRetry) {
    throw unavailable("Retry job could not be created");
  }
  return toJobResponse(createdRetry)!;
}

/**
 * Validates ownership, active-edit idempotency, completion state, media kind, input existence,
 * and batch config for both image and video edit flows.
 *
 * Why shared helper: Image and video edits share the same preconditions and error codes,
 * differing only in the media-kind check and any job-specific summary check before batch lookup.
 */
async function prepareEdit(
  id: string,
  userId: string,
  kind: "image" | "video",
  validateJob?: (job: Job) => void,
): Promise<{ job: Job; batchConfig: BatchConfig }> {
  const job = await getJobOwnedByUser(id, userId);
  if (!job) {
    throw notFound("Job not found");
  }

  // Why refuse: returning the running edit silently dropped the second request's changes; a 409 tells the user to wait.
  const activeEdit = await getActiveEditJob(job.id);
  if (activeEdit) {
    throw conflict("This file is already being edited. Wait for that edit to finish, then edit again.", "JOB_ACTIVE");
  }

  if (job.status !== JobStatus.COMPLETED) {
    throw conflict("Only COMPLETED jobs can be edited", "JOB_NOT_EDITABLE");
  }

  const isVideo = isVideoFilename(job.originalFilename);
  if (kind === "image" && isVideo) {
    throw conflict("Videos are edited with POST /api/jobs/:id/edit-video", "JOB_NOT_EDITABLE");
  }
  if (kind === "video" && !isVideo) {
    throw conflict("Only videos are edited here", "JOB_NOT_EDITABLE");
  }

  if (!(await storage.objectExists(UPLOADS_BUCKET, job.inputKey))) {
    throw gone("Original input has expired and cannot be edited", "INPUT_EXPIRED");
  }

  validateJob?.(job);

  const batch = await getBatch(job.batchId);
  if (!batch) {
    throw gone("Batch has expired", "BATCH_EXPIRED");
  }
  const batchConfig = parseBatchConfigJson(batch.config);

  return { job, batchConfig };
}

/**
 * Resolves effective style, strength, and padding from edit overrides and batch defaults,
 * enforcing Contract §2 strength bounds.
 */
function resolveEditRedaction(
  input: { style?: RedactionStyle; strength?: number; padding?: number },
  batchConfig: BatchConfig,
): { style: RedactionStyle; strength?: number; padding: number } {
  const effectiveStyle = input.style ?? batchConfig.style;
  const effectivePadding = input.padding ?? batchConfig.padding;

  let effectiveStrength: number | undefined;
  if (effectiveStyle === "blackout") {
    effectiveStrength = undefined;
  } else if (input.strength !== undefined) {
    effectiveStrength = input.strength;
  } else if (input.style !== undefined && input.style !== batchConfig.style) {
    // Style changed without explicit strength: fallback to style defaults from Contract §2
    effectiveStrength = DEFAULT_REDACTION_STRENGTHS[input.style as "blur" | "pixelate"];
  } else {
    // Inherit batch config strength
    effectiveStrength = batchConfig.strength;
  }

  // Validate strength against effective style range (task 85 / Contract §2)
  if (effectiveStrength !== undefined) {
    if (effectiveStyle === "blur" && (effectiveStrength < 1 || effectiveStrength > 50)) {
      throw badRequest("Strength for blur style must be between 1 and 50", "VALIDATION_ERROR");
    }
    if (effectiveStyle === "pixelate" && (effectiveStrength < 3 || effectiveStrength > 32)) {
      throw badRequest("Strength for pixelate style must be between 3 and 32", "VALIDATION_ERROR");
    }
  }

  return { style: effectiveStyle, strength: effectiveStrength, padding: effectivePadding };
}

/**
 * Copies the original input, inserts the replacement edit row, publishes the render command,
 * and cleans up both the DB row and copied input if publishing fails.
 */
async function queueEditJob(options: {
  job: Job;
  outputExt: string;
  resultSummary: Record<string, unknown>;
  subject: "jobs.image" | "jobs.video";
  buildCommand: (ids: { jobId: string; inputKey: string; outputKey: string }) => object;
}): Promise<JobResponseDTO> {
  const { job, outputExt, resultSummary, subject, buildCommand } = options;
  const newJobId = randomUUID();
  const ext = path.extname(job.originalFilename).toLowerCase() || path.extname(job.inputKey).toLowerCase() || ".jpg";
  const destInputKey = `${job.batchId}/${newJobId}/input${ext}`;
  const destOutputKey = `${job.batchId}/${newJobId}/result.${outputExt}`;

  await storage.copyObject(UPLOADS_BUCKET, job.inputKey, destInputKey);

  await insertEditJob({
    id: newJobId,
    batchId: job.batchId,
    originalFilename: job.originalFilename,
    inputKey: destInputKey,
    outputKey: destOutputKey,
    inputBytes: job.inputBytes,
    replacesJobId: job.id,
    resultSummary,
    // Track ticks carry over (same track ids); reviewedAt does not, because the edit's output is new.
    reviewedTrackIds: job.reviewedTrackIds,
  });

  try {
    const command = buildCommand({ jobId: newJobId, inputKey: destInputKey, outputKey: destOutputKey });
    await publishJob(subject, command as Record<string, unknown>);
    await updateJobQueued(newJobId);
  } catch (error) {
    await deleteJob(newJobId);
    try {
      await storage.deleteObject(UPLOADS_BUCKET, destInputKey);
    } catch (cleanupErr) {
      console.error(`Failed to cleanup copied input ${destInputKey}`, cleanupErr);
    }
    console.error(`Failed to publish render command for job ${job.id}`, error);
    throw unavailable("Job queue is unavailable");
  }

  const createdEdit = await getJob(newJobId);
  if (!createdEdit) {
    throw unavailable("Edit job could not be created");
  }
  return toJobResponse(createdEdit)!;
}

/**
 * Re-renders a completed image job with modified bounding boxes and redaction options per Contract §2C.
 *
 * Why new Job row with replacesJobId: The original result remains accessible and intact until the new render
 * successfully completes. Once completed, the old row and storage objects are cleaned up in-place.
 */
export async function editJob(id: string, userId: string, input: EditJobInput): Promise<JobResponseDTO> {
  const getExistingDetections = (job: Job) =>
    Array.isArray((job.resultSummary as Record<string, unknown> | null)?.detections)
      ? ((job.resultSummary as Record<string, unknown>).detections as Array<Record<string, unknown>>)
      : [];

  const prepared = await prepareEdit(id, userId, "image", (job) => {
    const existingDetections = getExistingDetections(job);
    for (const idx of input.redactIndices) {
      if (idx < 0 || idx >= existingDetections.length) {
        throw badRequest(
          `Index ${idx} is out of range of detections (0-${Math.max(0, existingDetections.length - 1)})`,
          "INDEX_OUT_OF_RANGE",
        );
      }
    }
  });
  const { job, batchConfig } = prepared;

  const existingDetections = getExistingDetections(job);
  const redaction = resolveEditRedaction(input, batchConfig);

  const uniqueRedactIndices = Array.from(new Set(input.redactIndices));
  const engineBoxes: RenderBox[] = [];

  for (const idx of uniqueRedactIndices) {
    const det = existingDetections[idx];
    const rawBox = Array.isArray(det.box) && det.box.length === 4 ? det.box : null;
    if (!rawBox) {
      throw badRequest(`Detection at index ${idx} is missing bounding box`, "INVALID_DETECTION");
    }
    const box: [number, number, number, number] = [
      Number(rawBox[0]),
      Number(rawBox[1]),
      Number(rawBox[2]),
      Number(rawBox[3]),
    ];
    const label = typeof det.label === "string" ? det.label : "custom";
    engineBoxes.push({ label, box });
  }

  for (const added of input.addedBoxes) {
    engineBoxes.push({
      label: "custom",
      box: added.box,
    });
  }

  const redactSet = new Set(input.redactIndices);
  const resultingDetections: Array<Record<string, unknown>> = existingDetections.map((det, idx) => ({
    ...det,
    redacted: redactSet.has(idx),
  }));

  for (const added of input.addedBoxes) {
    resultingDetections.push({
      label: "custom",
      box: added.box,
      redacted: true,
    });
  }

  const outExt = resolveOutputExtension(batchConfig.format, job.originalFilename);
  return queueEditJob({
    job,
    outputExt: outExt,
    resultSummary: {
      detections: resultingDetections,
    },
    subject: "jobs.image",
    buildCommand: ({ jobId, inputKey, outputKey }) =>
      buildImageRenderCommand({
        jobId,
        batchId: job.batchId,
        inputKey,
        outputKey,
        redaction,
        quality: batchConfig.quality,
        boxes: engineBoxes,
      }),
  });
}

/**
 * Re-renders a completed video job from its saved tracks file and user-drawn custom tracks per Contract §2D.
 *
 * Why reuse tracksKey: Every edit of an edited video points at the same original tracks.json.gz so the
 * Engine can re-render without re-running detection and tracking.
 */
export async function editVideoJob(id: string, userId: string, input: EditVideoJobInput): Promise<JobResponseDTO> {
  const prepared = await prepareEdit(id, userId, "video");
  const { job, batchConfig } = prepared;

  const summary = (job.resultSummary as Record<string, unknown> | null) ?? {};
  if (typeof summary.tracksKey !== "string") {
    throw conflict(
      "This video was processed before editing was available. Run it again to edit it.",
      "JOB_NOT_EDITABLE",
    );
  }
  const tracksKey = summary.tracksKey;

  const tracks = Array.isArray(summary.tracks) ? (summary.tracks as Array<Record<string, unknown>>) : [];
  const validTrackIds = new Set(
    tracks.map((t) => t.trackId).filter((trackId): trackId is number => typeof trackId === "number"),
  );
  for (const trackId of input.redactTrackIds) {
    if (!validTrackIds.has(trackId)) {
      throw badRequest(`Track ${trackId} not found`, "TRACK_NOT_FOUND");
    }
  }

  const redaction = resolveEditRedaction(input, batchConfig);
  const uniqueRedactTrackIds = Array.from(new Set(input.redactTrackIds));
  const redactSet = new Set(uniqueRedactTrackIds);

  const updatedTracks = tracks.map((track) => ({
    ...track,
    redacted: typeof track.trackId === "number" && redactSet.has(track.trackId),
  }));
  const redactedTracksCount = updatedTracks.filter((track) => track.redacted).length;
  const existingCounts =
    typeof summary.counts === "object" && summary.counts !== null && !Array.isArray(summary.counts)
      ? (summary.counts as Record<string, unknown>)
      : {};

  return queueEditJob({
    job,
    outputExt: "mp4",
    resultSummary: {
      ...summary,
      tracks: updatedTracks,
      counts: {
        ...existingCounts,
        redactedTracks: redactedTracksCount,
      },
      customTracks: input.customTracks,
      unredactTracks: input.unredactTracks,
    },
    subject: "jobs.video",
    buildCommand: ({ jobId, inputKey, outputKey }) =>
      buildVideoRenderCommand({
        jobId,
        batchId: job.batchId,
        inputKey,
        outputKey,
        redaction,
        quality: batchConfig.quality,
        tracksKey,
        redactTrackIds: uniqueRedactTrackIds,
        customTracks: input.customTracks,
        sourceKey: videoSourceKey(summary),
      }),
  });
}

/**
 * Returns the gzipped per-frame track boxes stream for one of the user's video jobs.
 *
 * Why streamed via backend: The browser fetches this file with fetch(), and MinIO has no CORS configured.
 */
export async function getJobTrackBoxes(id: string, userId: string) {
  const job = await getJobOwnedByUser(id, userId);
  if (!job) {
    throw notFound("Job not found");
  }
  const summary = job.resultSummary as Record<string, unknown> | null;
  const tracksKey = typeof summary?.tracksKey === "string" ? summary.tracksKey : null;
  if (!tracksKey) {
    throw notFound("Track boxes not found", "TRACKS_NOT_FOUND");
  }
  const obj = await storage.getObjectStream(RESULTS_BUCKET, tracksKey);
  if (!obj) {
    throw notFound("Track boxes not found", "TRACKS_NOT_FOUND");
  }
  return obj;
}

/**
 * Saves the user's review marks on one of their finished jobs (PATCH /api/jobs/:id/review).
 *
 * Why only finished jobs: a running job has no flags yet, and a replaced one is about to disappear.
 */
export async function setJobReview(
  id: string,
  userId: string,
  review: { reviewed?: boolean; reviewedTrackIds?: number[] },
): Promise<JobResponseDTO> {
  const job = await getJobOwnedByUser(id, userId);
  if (!job) throw notFound("Job not found");
  if (job.status !== JobStatus.COMPLETED && job.status !== JobStatus.FAILED) {
    throw conflict("Only a finished job can be marked reviewed", "JOB_NOT_FINISHED");
  }
  const reviewedTrackIds =
    review.reviewedTrackIds === undefined ? undefined : [...new Set(review.reviewedTrackIds)].sort((a, b) => a - b);
  return toJobListResponse(await updateJobReview(id, { reviewed: review.reviewed, reviewedTrackIds }));
}
