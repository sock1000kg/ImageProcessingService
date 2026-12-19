/**
 * Core domain types and API contract definitions for the image processing frontend.
 */

/**
 * Single image redaction job within a batch.
 */
export type Job = {
  id: string;
  batchId?: string;
  originalFilename: string;
  status: string;
  progress: number;
  stage: string | null;
  resultSummary: Record<string, unknown> | null;
  error: { code: string; message: string } | null;
  /** The user marked this job reviewed (clears its Needs review badge). An edit makes a new job, unreviewed. */
  reviewed?: boolean;
  /** Video: flagged tracks the user ticked off as reviewed. They carry over to an edited version. */
  reviewedTrackIds?: number[];
  /**
   * An edit job's link to the job it will replace; the backend already sends it.
   * Why: the viewer uses it to tell when an edit of the selected job is still rendering.
   */
  replacesJobId?: string | null;
  createdAt: string;
  updatedAt: string;
};

/**
 * Machine learning detection box and review telemetry for faces or license plates.
 */
export type Detection = {
  label: string | null;
  confidence: number | null;
  box: number[] | null;
  redacted: boolean | null;
  whitelisted: boolean | null;
  whitelistRef: number | null;
  similarity: number | null;
  lowConfidence: boolean | null;
  needsReview: boolean | null;
  similarityNearThreshold: boolean | null;
  reviewReasons: ReviewReason[];
  reviewNotes?: string[];
  /** Video only: which track this is and when (ms) it is on screen. */
  trackId?: number;
  startMs?: number;
  endMs?: number;
  /** Video only: the frame (ms) where `box` was measured. */
  bestFrameMs?: number;
  /** Video only: where the earliest flagged stretch (low confidence or possible gap) starts. */
  flaggedStartMs?: number;
};

/**
 * Diagnostic reason why an image or detection was flagged for human review.
 */
export type ReviewReason =
  "Low confidence" | "Similarity near allow list threshold" | "Engine reported needsReview" | "Possible redaction gap";

/**
 * Image record in the advanced batch report with detection summary and review flags.
 */
export type ReportImage = {
  jobId: string;
  originalFilename: string;
  status: string;
  counts: Record<string, number> | null;
  detections: Detection[];
  needsReview: boolean;
  reviewed?: boolean;
  reviewReasons: ReviewReason[];
  reviewNotes?: string[];
  lowestRedactedConfidence: number | null;
  largestReviewFaceWidth: number | null;
  reviewDetections: Detection[];
  model: string | null;
  processingTimeMs: number | null;
  similarityThreshold: number | null;
  error: { code?: string; message?: string } | null;
  attempts?: number;
  createdAt?: string;
};

/**
 * Failure diagnosis entry for jobs that could not be processed.
 */
export type ReportFailedImage = {
  jobId: string;
  originalFilename: string;
  code: string;
  message: string;
  attempts: number;
};

/**
 * Biometric reference summary tracing detection appearances of whitelisted individuals.
 */
export type ReportWhitelistPerson = {
  whitelistRef: number;
  whitelistKey: string;
  name?: string | null;
  images: Array<{ jobId: string; originalFilename: string }>;
  imageCount: number;
  detectionCount: number;
};

/**
 * Benchmark telemetry for image processing latencies.
 */
export type ReportProcessingTime = {
  total: number;
  mean: number;
  max: number;
};

/**
 * Comprehensive batch report response containing detection aggregates and review lists.
 */
export type BatchReport = {
  batchId: string;
  batchName?: string;
  status: string;
  totals: {
    images: number;
    completed: number;
    failed: number;
    faces: number;
    plates: number;
    redacted: number;
    whitelisted: number;
    lowConfidence: number;
  };
  images: ReportImage[];
  failedImages?: ReportFailedImage[];
  whitelistPeople?: ReportWhitelistPerson[];
  lowConfidenceDetections: Array<Detection & { jobId: string; originalFilename: string }>;
  reviewImages: Array<{
    jobId: string;
    originalFilename: string;
    reviewReasons: ReviewReason[];
    reviewNotes?: string[];
  }>;
  reviewDetections: Array<Detection & { jobId: string; originalFilename: string }>;
  models?: string[];
  processingTimeMs?: ReportProcessingTime | null;
};

/**
 * Lifecycle status of a processing batch.
 */
export type BatchStatus = "DRAFT" | "PROCESSING" | "COMPLETED" | "PARTIAL" | "FAILED";

export type BatchSummaryItem = {
  id: string;
  name: string;
  createdAt: string;
  status: BatchStatus;
  jobCounts: {
    total: number;
    completed: number;
    failed: number;
  };
  thumbnailUrl: string | null;
  hasVideo: boolean;
  bytes: number;
};

export type AccountUsage = {
  bytes: number;
  batches: number;
  jobs: number;
};

export type BatchListResponse = {
  batches: BatchSummaryItem[];
  nextCursor: string | null;
  usage: AccountUsage;
};

/**
 * Processing batch model representing a grouping of image jobs.
 */
export type Batch = {
  id: string;
  name: string;
  status: BatchStatus | string;
  config: Record<string, unknown>;
  whitelistKeys: string[];
  whitelistDeletedAt: string | null;
  startedAt?: string | null;
  createdAt: string;
  jobs: Job[];
};

export type User = {
  id: string;
  username: string;
};

/**
 * User-saved biometric face reference list for batch redaction whitelists.
 */
export type FaceListItem = {
  id: string;
  name: string;
  faceCount: number;
  faceNames?: (string | null)[];
  faceIds?: string[];
  createdAt: string;
};

/**
 * Resolves a human-readable display label for the nth face (1-indexed) in a saved face list.
 *
 * Why: Allows the UI to show the original uploaded photo name if available,
 * while seamlessly falling back to standard "Face #n" for older records or unnamed entries.
 */
export function faceLabel(list: FaceListItem | null | undefined, n: number): string {
  const name = list?.faceNames?.[n - 1];
  return typeof name === "string" && name.trim().length > 0 ? name : `Face #${n}`;
}

/**
 * Options configuring app-wide notice banner display.
 *
 * Why: Allows callers to specify whether a notice is a transient success
 * confirmation or a persistent error alert requiring manual dismissal.
 */
export type NoticeOptions = {
  variant?: "success" | "error";
};

/**
 * Global message handler callback invoked by pages and components to display app-wide notices.
 *
 * Why: Centralizes toast message dispatching with optional variant metadata (success vs error),
 * replacing repeated `(message: string) => void` declarations across components.
 */
export type MessageHandler = (message: string, options?: NoticeOptions) => void;

/**
 * Per-frame bounding boxes for all tracked faces and plates in a video job (Engine Contract §2B).
 *
 * Why: `boxes` rows are `[frameIdx, x1, y1, x2, y2]` in video pixel coordinates so the frontend can
 * render boxes on every frame during video Edit mode without re-running detection.
 */
export type TrackBoxesFile = {
  version: number;
  fps: number;
  width: number;
  height: number;
  tracks: Array<{
    trackId: number;
    label: string;
    boxes: number[][];
    /** Present in files written since the track list moved into the file (Contract §2B); covers detected frames only. */
    startMs?: number;
    /** Present in files written since the track list moved into the file (Contract §2B); covers detected frames only. */
    endMs?: number;
    /** Present in files written since the track list moved into the file (Contract §2B); covers detected frames only. */
    gapRanges?: number[][];
  }>;
};

/**
 * User-drawn video redaction track defined by CVAT-style keyframes (Engine Contract §2D).
 *
 * Why: The box slides linearly between keyframes in time order and holds the last keyframe's
 * box until `endMs`, allowing users to redact moving objects without re-running detection.
 */
export type CustomTrack = {
  keyframes: Array<{ ms: number; box: [number, number, number, number] }>;
  endMs: number;
};
