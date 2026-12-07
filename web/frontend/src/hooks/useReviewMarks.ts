/**
 * Page-level review marks store with per-job ordered saves.
 *
 * Why: Keeps review clicks instant across job switches and batch polls, and serializes saves per job
 * so out-of-order responses never overwrite newer clicks.
 */
import { useCallback, useMemo, useRef, useState } from "react";
import { setJobReview } from "../api";
import { Job } from "../types";

export type ReviewChange = { reviewed?: boolean; reviewedTrackIds?: number[] };

/**
 * Overlay of unsaved or saved-on-this-visit review marks onto `jobs`, plus a `review` dispatcher
 * that updates UI state immediately and flushes changes per job in order.
 */
export function useReviewMarks(
  jobs: Job[],
  onError: (message: string) => void,
): { jobs: Job[]; review: (jobId: string, change: ReviewChange) => void } {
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
    () => jobs.map((job) => (marks[job.id] ? { ...job, ...marks[job.id] } : job)),
    [jobs, marks],
  );

  return { jobs: markedJobs, review };
}
