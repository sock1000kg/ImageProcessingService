/**
 * Read/write view of one job's review marks, backed by the page-level `useReviewMarks` store.
 */
import { useMemo } from "react";
import { Job } from "../types";
import type { ReviewChange } from "./useReviewMarks";

export interface UseJobReviewResult {
  /** The job is marked reviewed: its Needs review badge is hidden. */
  reviewed: boolean;
  /** Video: flagged tracks ticked off as reviewed. */
  reviewedTrackIds: ReadonlySet<number>;
  /** Marks or unmarks the whole job. */
  setReviewed: (reviewed: boolean) => void;
  /** Ticks or unticks one video track. */
  toggleTrack: (trackId: number) => void;
}

/**
 * Projects `job.reviewed` and `job.reviewedTrackIds` and forwards changes to `onReview`.
 */
export function useJobReview(job: Job, onReview?: (jobId: string, change: ReviewChange) => void): UseJobReviewResult {
  const reviewed = Boolean(job.reviewed);
  const reviewedTrackIds = useMemo(() => new Set(job.reviewedTrackIds ?? []), [job.reviewedTrackIds]);

  const setReviewed = (next: boolean) => {
    onReview?.(job.id, { reviewed: next });
  };

  const toggleTrack = (trackId: number) => {
    const next = new Set(reviewedTrackIds);
    if (next.has(trackId)) next.delete(trackId);
    else next.add(trackId);
    onReview?.(job.id, { reviewedTrackIds: [...next] });
  };

  return { reviewed, reviewedTrackIds, setReviewed, toggleTrack };
}
