/**
 * Helpers for projecting live review marks onto a loaded batch report.
 */
import { BatchReport, Job } from "../types";

/**
 * Applies each job's `reviewed` flag onto `report.images` and rebuilds `report.reviewImages`
 * in report order using the same rule as the backend report builder.
 */
export function applyReviewMarks(report: BatchReport, jobs: Job[]): BatchReport {
  const jobsById = new Map(jobs.map((job) => [job.id, job]));

  const images = report.images.map((image) => {
    const job = jobsById.get(image.jobId);
    if (!job) return image;
    const reviewed = Boolean(job.reviewed);
    const needsReview = image.reviewReasons.length > 0 && !reviewed;
    return { ...image, reviewed, needsReview };
  });

  const reviewImages = images
    .filter((image) => image.needsReview)
    .map((image) => ({
      jobId: image.jobId,
      originalFilename: image.originalFilename,
      reviewReasons: image.reviewReasons,
      reviewNotes: image.reviewNotes,
    }));

  return {
    ...report,
    images,
    reviewImages,
  };
}
