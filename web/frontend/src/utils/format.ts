/**
 * Utility functions for formatting byte sizes and readable human strings.
 */

/**
 * Formats a byte size into an appropriate human-readable binary unit (B, KB, MB, GB).
 */
export function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

/** A size in whole or one-decimal megabytes, e.g. "50 MB" or "62.5 MB". */
export function formatMegabytes(bytes: number): string {
  const mb = bytes / (1024 * 1024);
  return Number.isInteger(Math.round(mb * 10) / 10) ? `${Math.round(mb)} MB` : `${Number(mb.toFixed(1))} MB`;
}

/**
 * Resolves a human-readable failure message for a job, replacing internal storage keys
 * with a generic fallback line for older unmigrated records.
 *
 * Why fallback for older jobs: Historical failed jobs persisted before filename sanitization
 * still store raw S3 paths in their error message. Suppressing `uploads/` paths prevents leaking
 * internal bucket details in both the batch alert banner and image result viewer.
 */
export function formatJobErrorMessage(error?: { code?: string; message?: string } | null): string {
  if (!error) return "";
  if (error.code === "WHITELIST_REFERENCE_ERROR") {
    if (!error.message || error.message.includes("uploads/")) {
      return "No face detected in a reference photo.";
    }
    return error.message;
  }
  // The Engine stops a job at its pool's time limit; the same settings would only run out of time again.
  if (error.code === "JOB_TIMEOUT") {
    return `${error.message || "Processing took too long"}. Try Fast mode, or a shorter or lower-resolution file.`;
  }
  if (error.code === "WORKER_CRASHED") {
    return "The worker stopped while processing this file, several times in a row. Retry it, or try Fast mode.";
  }
  return error.message ?? "";
}

/** Whether an uploaded file is a video (only MP4 is accepted), judged by its name. */
export function isVideoFilename(filename: string): boolean {
  return filename.toLowerCase().endsWith(".mp4");
}

/** Which kinds of media a list of file names contains, so the UI can show only the settings that apply. */
export type MediaKinds = { hasImages: boolean; hasVideos: boolean };

export function mediaKinds(filenames: string[]): MediaKinds {
  const hasVideos = filenames.some(isVideoFilename);
  return { hasImages: filenames.some((name) => !isVideoFilename(name)), hasVideos };
}

/** Milliseconds as m:ss.t (tenths), because flagged stretches are often under a second long. */
export function formatClock(ms: number): string {
  const tenths = Math.floor(ms / 100);
  return `${Math.floor(tenths / 600)}:${String(Math.floor((tenths % 600) / 10)).padStart(2, "0")}.${tenths % 10}`;
}

/** Formats a video time span, collapsing single-frame or zero-length ranges to one timestamp. */
export function formatClockRange(startMs?: number, endMs?: number, fallbackMs?: number): string | null {
  if (typeof startMs === "number" && typeof endMs === "number") {
    return endMs > startMs ? `${formatClock(startMs)}–${formatClock(endMs)}` : formatClock(startMs);
  }
  if (typeof fallbackMs === "number") return formatClock(fallbackMs);
  if (typeof startMs === "number") return formatClock(startMs);
  return null;
}
