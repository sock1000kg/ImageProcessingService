/**
 * The user's review marks on one job: whether the job is marked reviewed, and (video) which flagged tracks are ticked.
 */
import { useEffect, useState } from "react";
import { setJobReview } from "../api";
import { Job } from "../types";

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
 * Shows a change at once and saves it in the background, then refreshes the batch so the list and report agree.
 *
 * Why at once: a tick is a small mark the user expects to see immediately; if saving fails the tick goes back and
 * `onError` says why.
 */
export function useJobReview(
  job: Job,
  onRefresh?: () => Promise<void>,
  onError?: (message: string) => void,
): UseJobReviewResult {
  const savedTrackKey = (job.reviewedTrackIds ?? []).join(",");
  const [reviewed, setReviewedState] = useState(Boolean(job.reviewed));
  const [trackIds, setTrackIds] = useState<ReadonlySet<number>>(() => new Set(job.reviewedTrackIds ?? []));

  // Follows the saved marks when the job changes or the batch is refreshed.
  useEffect(() => {
    setReviewedState(Boolean(job.reviewed));
    setTrackIds(new Set(job.reviewedTrackIds ?? []));
    // savedTrackKey stands in for job.reviewedTrackIds, which is a new array on every refresh.
  }, [job.id, job.reviewed, savedTrackKey]);

  const save = async (body: { reviewed?: boolean; reviewedTrackIds?: number[] }, undo: () => void) => {
    try {
      await setJobReview(job.id, body);
      await onRefresh?.();
    } catch (err) {
      undo();
      onError?.(err instanceof Error ? err.message : "Failed to save the review mark");
    }
  };

  const setReviewed = (next: boolean) => {
    setReviewedState(next);
    void save({ reviewed: next }, () => setReviewedState(!next));
  };

  const toggleTrack = (trackId: number) => {
    const before = trackIds;
    const next = new Set(before);
    if (next.has(trackId)) next.delete(trackId);
    else next.add(trackId);
    setTrackIds(next);
    void save({ reviewedTrackIds: [...next] }, () => setTrackIds(before));
  };

  return { reviewed, reviewedTrackIds: trackIds, setReviewed, toggleTrack };
}
