/**
 * HTTP request controllers for single-job inspection, stream downloads, and retries.
 */
import { pipeline } from "node:stream/promises";
import { NextFunction, Request, Response } from "express";
import {
  deleteJobById,
  editJob,
  editVideoJob,
  getJobById,
  getJobTrackBoxes,
  retryFailedJob,
  setJobReview,
} from "../services/job.service";
import { getJobOriginalPresignedUrl, getJobResultPresignedUrl } from "../services/presign.service";
import { notFound } from "../errors";
import { editJobBodySchema, editVideoBodySchema, jobReviewBodySchema } from "../dto";

export async function getJobHandler(request: Request, response: Response, next: NextFunction): Promise<void> {
  try {
    const id = request.params.id as string;
    const job = await getJobById(id, request.authUser!.id);
    if (!job) {
      throw notFound("Job not found");
    }
    response.json({ job });
  } catch (error) {
    next(error);
  }
}

/**
 * GET /api/jobs/:id/result-url
 * Returns a presigned GET URL for the completed job's result image.
 *
 * Why query download: Setting ?download=1 signs an RFC attachment header on the S3 response,
 * directing the browser to download rather than display inline.
 */
export async function getJobResultUrlHandler(request: Request, response: Response, next: NextFunction): Promise<void> {
  try {
    const id = request.params.id as string;
    const userId = request.authUser!.id;
    const download = request.query.download === "1";
    const result = await getJobResultPresignedUrl(id, userId, { download });
    response.json(result);
  } catch (error) {
    next(error);
  }
}

/**
 * GET /api/jobs/:id/original-url
 * Returns a presigned GET URL for the job's unredacted original image with private no-store headers.
 */
export async function getJobOriginalUrlHandler(
  request: Request,
  response: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const id = request.params.id as string;
    const userId = request.authUser!.id;
    const result = await getJobOriginalPresignedUrl(id, userId);
    response.json(result);
  } catch (error) {
    next(error);
  }
}

export async function retryJobHandler(request: Request, response: Response, next: NextFunction): Promise<void> {
  try {
    const id = request.params.id as string;
    const acceptMissingFaces = Boolean(request.body?.acceptMissingFaces);
    const job = await retryFailedJob(id, request.authUser!.id, { acceptMissingFaces });
    response.status(202).json({ job });
  } catch (error) {
    next(error);
  }
}

/**
 * POST /api/jobs/:id/edit
 * Re-renders a completed image job with updated bounding boxes and redaction options.
 */
export async function editJobHandler(request: Request, response: Response, next: NextFunction): Promise<void> {
  try {
    const id = request.params.id as string;
    const body = editJobBodySchema.parse(request.body);
    const job = await editJob(id, request.authUser!.id, body);
    response.status(201).json({ job });
  } catch (error) {
    next(error);
  }
}

/**
 * POST /api/jobs/:id/edit-video
 * Re-renders a completed video job from its saved tracks and user-drawn custom tracks per Contract §2D.
 */
export async function editVideoJobHandler(request: Request, response: Response, next: NextFunction): Promise<void> {
  try {
    const id = request.params.id as string;
    const body = editVideoBodySchema.parse(request.body);
    const job = await editVideoJob(id, request.authUser!.id, body);
    response.status(201).json({ job });
  } catch (error) {
    next(error);
  }
}

/**
 * GET /api/jobs/:id/tracks
 * Streams the gzipped per-frame track boxes JSON file for one of the user's video jobs.
 *
 * Why streamed through backend: The browser fetches this file via fetch(), and MinIO has no CORS.
 */
export async function getJobTracksHandler(request: Request, response: Response, next: NextFunction): Promise<void> {
  try {
    const id = request.params.id as string;
    const { stream, contentLength } = await getJobTrackBoxes(id, request.authUser!.id);
    response.setHeader("Content-Type", "application/json");
    response.setHeader("Content-Encoding", "gzip");
    response.setHeader("Cache-Control", "private, no-store");
    if (contentLength !== undefined) {
      response.setHeader("Content-Length", String(contentLength));
    }
    await pipeline(stream, response);
  } catch (error) {
    // Once file bytes are on the wire a JSON error can't be sent; pipeline has already cut the connection.
    if (response.headersSent) {
      console.error(`Tracks download failed for job ${request.params.id}`, error);
      return;
    }
    next(error);
  }
}

export async function deleteJobHandler(request: Request, response: Response, next: NextFunction): Promise<void> {
  try {
    const id = request.params.id as string;
    const userId = request.authUser!.id;
    await deleteJobById(id, userId);
    response.status(204).end();
  } catch (error) {
    next(error);
  }
}

/** PATCH /api/jobs/:id/review: saves the job's reviewed mark and/or its ticked video tracks. */
export async function setJobReviewHandler(request: Request, response: Response, next: NextFunction): Promise<void> {
  try {
    const body = jobReviewBodySchema.parse(request.body);
    const job = await setJobReview(request.params.id as string, request.authUser!.id, body);
    response.json({ job });
  } catch (error) {
    next(error);
  }
}
