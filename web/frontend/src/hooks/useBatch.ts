/**
 * Active batch management hook (`useBatch`) and batch report loader (`useBatchReport`).
 *
 * What `useBatch` polls: Calls `getBatch(batchId)` to fetch updated batch jobs, progress, and stage details.
 * Polling cadence: Fetches immediately on `batchId` change, then polls every 3 seconds via `usePolling` while
 * `syncing` is true (i.e. until the batch settles).
 * When it stops: Polling stops once `isBatchSettled(batch)` is true, when the batch returns 404 or is deleted,
 * or when `batchId` changes / the component unmounts. `refreshBatch` resumes polling until the batch settles again.
 * Ordering: Every `getBatch` call takes a sequence number; stale responses arriving after a newer response,
 * a `batchId` change, or deletion are dropped.
 * How errors surface: Initial fetch failures populate `error`. Subsequent polling errors update the connection status
 * overlay without alerts, while 404s show "Batch not found". Deletion failures are forwarded to `onMessage`.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, deleteBatch, getBatch, getBatchReport } from "../api";
import { BATCH_SYNC_MS } from "../sync";
import { Batch, BatchReport, MessageHandler } from "../types";
import { usePolling } from "./usePolling";

/**
 * Returns true when a batch has at least one job, every job is `COMPLETED` or `FAILED`,
 * and no `COMPLETED` job still carries `replacesJobId` (an edit whose old version is not removed yet).
 */
export function isBatchSettled(batch: Batch): boolean {
  return (
    batch.jobs.length > 0 &&
    batch.jobs.every(
      (job) =>
        (job.status === "COMPLETED" || job.status === "FAILED") && !(job.status === "COMPLETED" && job.replacesJobId),
    )
  );
}

/**
 * Manages active batch state, ordered fetches, settled-aware 3-second polling, and batch deletion.
 *
 * @param batchId Unique identifier of the batch to monitor, or undefined when inactive
 * @param onMessage Optional callback to receive error notifications on deletion failures
 * @returns State object containing the active batch, loading indicator, errors, and refresh/delete handlers
 */
export function useBatch(batchId: string | undefined, onMessage?: MessageHandler) {
  const [batch, setBatch] = useState<Batch | null>(null);
  const [loading, setLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [syncing, setSyncing] = useState<boolean>(true);
  const seqRef = useRef(0);
  const appliedSeqRef = useRef(0);

  const fetchBatch = useCallback(async (id: string, isInitial = false) => {
    const seq = ++seqRef.current;
    try {
      const response = await getBatch(id);
      if (seq <= appliedSeqRef.current) return;
      appliedSeqRef.current = seq;
      setBatch(response.batch);
      setError(null);
      setSyncing(!isBatchSettled(response.batch));
    } catch (reason) {
      if (seq <= appliedSeqRef.current) return;
      if (isInitial) {
        appliedSeqRef.current = seq;
        setError(reason instanceof Error ? reason.message : "Batch not found");
        setBatch(null);
        if (reason instanceof ApiError && reason.status === 404) {
          setSyncing(false);
        }
        return;
      }
      if (reason instanceof ApiError && reason.status === 404) {
        appliedSeqRef.current = seq;
        setError(reason.message || "Batch not found");
        setBatch(null);
        setSyncing(false);
      }
      throw reason;
    }
  }, []);

  const pollBatch = useCallback(async () => {
    if (!batchId) return;
    await fetchBatch(batchId);
  }, [batchId, fetchBatch]);

  usePolling(batchId && syncing ? pollBatch : null, BATCH_SYNC_MS);

  const refreshBatch = useCallback(async () => {
    if (!batchId) return;
    setSyncing(true);
    try {
      await fetchBatch(batchId);
    } catch {
      // Non-blocking manual refresh: swallow errors so non-poll callers (like onRefresh) never throw
    }
  }, [batchId, fetchBatch]);

  useEffect(() => {
    // Drop any in-flight responses from the previous batchId and clear outdated details immediately.
    appliedSeqRef.current = seqRef.current;
    setBatch(null);
    setSyncing(true);

    if (!batchId) {
      setError(null);
      setLoading(false);
      return;
    }

    let active = true;
    setLoading(true);
    void fetchBatch(batchId, true).finally(() => {
      if (active) {
        setLoading(false);
      }
    });

    return () => {
      active = false;
    };
  }, [batchId, fetchBatch]);

  const removeBatch = useCallback(async (): Promise<boolean> => {
    if (!batch) return false;
    try {
      await deleteBatch(batch.id);
      appliedSeqRef.current = seqRef.current;
      setBatch(null);
      setSyncing(false);
      return true;
    } catch (reason) {
      const text = reason instanceof Error ? reason.message : "Delete failed";
      onMessage?.(text, { variant: "error" });
      return false;
    }
  }, [batch, onMessage]);

  return {
    batch,
    loading,
    error,
    refreshBatch,
    removeBatch,
  };
}

/**
 * Loads the report for `batch` whenever the batch ID or any job's status changes.
 */
export function useBatchReport(batch: Batch): BatchReport | null {
  const [report, setReport] = useState<BatchReport | null>(null);
  const jobsStatusKey = batch.jobs.map((job) => `${job.id}:${job.status}`).join(",");

  useEffect(() => {
    let active = true;
    void getBatchReport(batch.id)
      .then((response) => {
        if (active) setReport(response.report);
      })
      .catch(() => {
        if (active) setReport(null);
      });
    return () => {
      active = false;
    };
  }, [batch.id, jobsStatusKey]);

  return report;
}
