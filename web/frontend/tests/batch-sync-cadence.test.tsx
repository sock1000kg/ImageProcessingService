// @vitest-environment happy-dom
import { act, cleanup, render, renderHook, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as api from "../src/api";
import { App } from "../src/App";
import { useBatch } from "../src/hooks/useBatch";
import { usePolling } from "../src/hooks/usePolling";
import { BATCH_SYNC_MS, resetSync } from "../src/sync";
import { Batch, Job } from "../src/types";

function makeJob(id: string, status: string, overrides: Partial<Job> = {}): Job {
  return {
    id,
    batchId: "batch-1",
    originalFilename: `${id}.jpg`,
    status,
    progress: status === "COMPLETED" ? 100 : 50,
    stage: status === "COMPLETED" ? "DONE" : "REDACTING",
    resultSummary: null,
    error: null,
    createdAt: "2026-11-09T09:00:00Z",
    updatedAt: "2026-11-09T09:01:00Z",
    ...overrides,
  };
}

function makeBatch(name: string, jobs: Job[], status = "PROCESSING"): Batch {
  return {
    id: "batch-1",
    name,
    status,
    config: {},
    whitelistKeys: [],
    whitelistDeletedAt: null,
    startedAt: "2026-11-09T09:00:00Z",
    createdAt: "2026-11-09T09:00:00Z",
    jobs,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("Polling, ordered batch updates, settled detection, and Live sync", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    resetSync();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
    resetSync();
  });

  it("usePolling skips ticks while a previous call is pending and resumes after it resolves", async () => {
    const first = deferred<void>();
    const poll = vi.fn<() => Promise<void>>().mockReturnValueOnce(first.promise).mockResolvedValue(undefined);

    renderHook(() => usePolling(poll, 1000));

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(poll).toHaveBeenCalledTimes(1);

    // Second and third ticks fire while first is still pending -> skipped
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    expect(poll).toHaveBeenCalledTimes(1);

    // Resolve first call -> next tick runs normally
    await act(async () => {
      first.resolve();
      await first.promise;
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(poll).toHaveBeenCalledTimes(2);
  });

  it("useBatch keeps the newer response when overlapping fetches resolve out of order", async () => {
    const first = deferred<{ batch: Batch }>();
    const second = deferred<{ batch: Batch }>();
    const getBatchSpy = vi
      .spyOn(api, "getBatch")
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);

    const { result } = renderHook(() => useBatch("batch-1"));
    expect(getBatchSpy).toHaveBeenCalledTimes(1);

    // Trigger an overlapping refreshBatch before the initial load resolves
    let refreshPromise!: Promise<void>;
    act(() => {
      refreshPromise = result.current.refreshBatch();
    });
    expect(getBatchSpy).toHaveBeenCalledTimes(2);

    // Newer fetch resolves first
    await act(async () => {
      second.resolve({ batch: makeBatch("Newer Batch", [makeJob("j1", "PROCESSING")]) });
      await refreshPromise;
    });
    expect(result.current.batch?.name).toBe("Newer Batch");

    // Older fetch resolves second -> dropped
    await act(async () => {
      first.resolve({ batch: makeBatch("Older Batch", [makeJob("j1", "PROCESSING")]) });
      await first.promise;
    });
    expect(result.current.batch?.name).toBe("Newer Batch");
  });

  it("useBatch stops polling when settled, resumes on refreshBatch with a running job, and continues while replacesJobId is present", async () => {
    const runningBatch = makeBatch("Running", [makeJob("j1", "PROCESSING")]);
    const replacingBatch = makeBatch(
      "Replacing",
      [makeJob("j1", "COMPLETED"), makeJob("j2", "COMPLETED", { replacesJobId: "j1" })],
      "COMPLETED",
    );
    const settledBatch = makeBatch("Settled", [makeJob("j1", "COMPLETED")], "COMPLETED");
    const resumedBatch = makeBatch("Resumed", [makeJob("j1", "PROCESSING")]);

    const getBatchSpy = vi
      .spyOn(api, "getBatch")
      .mockResolvedValueOnce({ batch: runningBatch })
      .mockResolvedValueOnce({ batch: replacingBatch })
      .mockResolvedValueOnce({ batch: settledBatch })
      .mockResolvedValueOnce({ batch: resumedBatch })
      .mockResolvedValue({ batch: settledBatch });

    const { result } = renderHook(() => useBatch("batch-1"));

    // Initial load -> runningBatch
    await act(async () => {});
    expect(getBatchSpy).toHaveBeenCalledTimes(1);
    expect(result.current.batch?.name).toBe("Running");

    // Poll 1 -> replacingBatch (COMPLETED job still has replacesJobId, so polling continues)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(BATCH_SYNC_MS);
    });
    expect(getBatchSpy).toHaveBeenCalledTimes(2);
    expect(result.current.batch?.name).toBe("Replacing");

    // Poll 2 -> settledBatch (all jobs COMPLETED without replacesJobId -> polling stops)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(BATCH_SYNC_MS);
    });
    expect(getBatchSpy).toHaveBeenCalledTimes(3);
    expect(result.current.batch?.name).toBe("Settled");

    // Advance several intervals -> no more polls
    await act(async () => {
      await vi.advanceTimersByTimeAsync(BATCH_SYNC_MS * 3);
    });
    expect(getBatchSpy).toHaveBeenCalledTimes(3);

    // refreshBatch returns a running job -> polling resumes
    await act(async () => {
      await result.current.refreshBatch();
    });
    expect(getBatchSpy).toHaveBeenCalledTimes(4);
    expect(result.current.batch?.name).toBe("Resumed");

    await act(async () => {
      await vi.advanceTimersByTimeAsync(BATCH_SYNC_MS);
    });
    expect(getBatchSpy).toHaveBeenCalledTimes(5);
  });

  it("shows Live sync for a running batch and hides it once the batch finishes", async () => {
    let settled = false;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = typeof input === "string" ? input : input.toString();
        if (url.includes("/api/auth/me")) {
          return {
            ok: true,
            status: 200,
            json: async () => ({ user: { id: "u1", email: "user@example.com" } }),
          } as Response;
        }
        if (url.includes("/api/batches/batch-1/report")) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              report: {
                batchId: "batch-1",
                status: settled ? "COMPLETED" : "PROCESSING",
                totals: {
                  images: 1,
                  completed: settled ? 1 : 0,
                  failed: 0,
                  faces: 0,
                  plates: 0,
                  redacted: 0,
                  whitelisted: 0,
                  lowConfidence: 0,
                },
                images: [],
                lowConfidenceDetections: [],
                reviewImages: [],
                reviewDetections: [],
              },
            }),
          } as Response;
        }
        if (url.includes("/api/batches/batch-1")) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              batch: settled
                ? makeBatch("Live Batch", [makeJob("j1", "COMPLETED")], "COMPLETED")
                : makeBatch("Live Batch", [makeJob("j1", "PROCESSING")], "PROCESSING"),
            }),
          } as Response;
        }
        return { ok: true, status: 200, json: async () => ({}) } as Response;
      }),
    );

    render(
      <MemoryRouter initialEntries={["/batches/batch-1"]}>
        <Routes>
          <Route path="/*" element={<App />} />
        </Routes>
      </MemoryRouter>,
    );

    // Initial load: running batch -> Live sync is shown
    await act(async () => {});
    expect(screen.getByText(/live sync/i)).toBeDefined();

    // Next poll returns settled batch -> Live sync disappears
    settled = true;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(BATCH_SYNC_MS);
    });
    expect(screen.queryByText(/live sync/i)).toBeNull();
  });

  it("useBatch keeps polling after a non-404 first-load error and recovers on the next poll", async () => {
    const runningBatch = makeBatch("Recovered Batch", [makeJob("j1", "PROCESSING")]);
    const getBatchSpy = vi
      .spyOn(api, "getBatch")
      .mockRejectedValueOnce(new Error("Temporary network error"))
      .mockResolvedValueOnce({ batch: runningBatch });

    const { result } = renderHook(() => useBatch("batch-1"));

    await act(async () => {});
    expect(getBatchSpy).toHaveBeenCalledTimes(1);
    expect(result.current.error).toBe("Temporary network error");
    expect(result.current.batch).toBeNull();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(BATCH_SYNC_MS);
    });
    expect(getBatchSpy).toHaveBeenCalledTimes(2);
    expect(result.current.error).toBeNull();
    expect(result.current.batch?.name).toBe("Recovered Batch");
  });
});
