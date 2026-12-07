/**
 * Page-level review marks state (`useReview`) and per-job viewer adapter (`useJobReview`).
 *
 * A review click shows in the UI at once and is saved to the server straight away, one request at a time per job.
 * The marks stay on top of the loaded batch and report so an older poll response can't undo them, and that is why
 * saving needs no reload.
 */
import { useCallback, useMemo, useRef, useState } from "react";
import { setJobReview } from "../api";
import { Batch, BatchReport, Job } from "../types";

export type ReviewChange = { reviewed?: boolean; reviewedTrackIds?: number[] };

/**
 * Applies each job's `reviewed` flag onto `report.images` and rebuilds `report.reviewImages`
 * in report order using the same rule as the backend report builder.
 */
function applyReviewMarks(report: BatchReport, jobs: Job[]): BatchReport {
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

/**
 * Overlay of unsaved or saved-on-this-visit review marks onto `batch` and `report`, plus a `review` dispatcher
 * that updates UI state immediately and flushes changes per job in order.
 */
export function useReview(
  batch: Batch,
  report: BatchReport | null,
  onError: (message: string) => void,
): { batch: Batch; report: BatchReport | null; review: (jobId: string, change: ReviewChange) => void } {
  const [marks, setMarks] = useState<Record<string, ReviewChange>>({});
  const wantedRef = useRef<Record<string, ReviewChange>>({});
  const savedRef = useRef<Record<string, ReviewChange>>({});
  const inFlightRef = useRef<Set<string>>(new Set());
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;

  const flushJob = useCallback(async (jobId: string) => {
    try {
      while (true) {
        const toSend = wantedRef.current[jobId];
        if (!toSend) break;
        await setJobReview(jobId, toSend);
        savedRef.current[jobId] = toSend;
        if (wantedRef.current[jobId] === toSend) {
          break;
        }
      }
    } catch (err) {
      const lastSaved = savedRef.current[jobId];
      if (lastSaved) {
        wantedRef.current = { ...wantedRef.current, [jobId]: lastSaved };
        setMarks((prev) => ({ ...prev, [jobId]: lastSaved }));
      } else {
        const { [jobId]: _removed, ...restWanted } = wantedRef.current;
        wantedRef.current = restWanted;
        setMarks((prev) => {
          const { [jobId]: _drop, ...rest } = prev;
          return rest;
        });
      }
      onErrorRef.current(err instanceof Error && err.message ? err.message : "Failed to save the review mark");
    } finally {
      inFlightRef.current.delete(jobId);
    }
  }, []);

  const review = useCallback(
    (jobId: string, change: ReviewChange) => {
      // Build a new object so the in-flight loop can detect newer clicks by reference.
      const nextWanted: ReviewChange = { ...wantedRef.current[jobId], ...change };
      wantedRef.current = { ...wantedRef.current, [jobId]: nextWanted };
      setMarks((prev) => ({ ...prev, [jobId]: nextWanted }));

      if (!inFlightRef.current.has(jobId)) {
        inFlightRef.current.add(jobId);
        void flushJob(jobId);
      }
    },
    [flushJob],
  );

  const markedJobs = useMemo(
    () => batch.jobs.map((job) => (marks[job.id] ? { ...job, ...marks[job.id] } : job)),
    [batch.jobs, marks],
  );

  const reviewedBatch = useMemo(() => ({ ...batch, jobs: markedJobs }), [batch, markedJobs]);
  const reviewedReport = useMemo(() => (report ? applyReviewMarks(report, markedJobs) : null), [report, markedJobs]);

  return { batch: reviewedBatch, report: reviewedReport, review };
}

interface UseJobReviewResult {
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
