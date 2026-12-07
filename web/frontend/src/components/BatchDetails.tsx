/**
 * Comprehensive batch workspace view displaying header, image navigator, viewer, and report.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { ApiError, getBatchReport, getBatchZipUrl, retryJob, startBatch } from "../api";
import { Batch, BatchReport as Report, Job, MessageHandler } from "../types";
import { formatJobErrorMessage, isVideoFilename } from "../utils/format";
import { applyReviewMarks } from "../utils/review";
import { useReviewMarks } from "../hooks/useReviewMarks";
import { BatchHeader } from "./BatchHeader";
import { BatchImageList } from "./BatchImageList";
import { BatchReport } from "./BatchReport";
import { DeleteBatchDialog } from "./DeleteBatchDialog";
import { ImageResultViewer } from "./ImageResultViewer";
import { VideoResultViewer } from "./VideoResultViewer";
import { Banner } from "./ui/Banner";
import { scrollIntoViewGently } from "../utils/scroll";

export interface BatchDetailsProps {
  batch: Batch;
  onRefresh: () => Promise<void>;
  onDelete: () => Promise<void> | void;
  onMessage: MessageHandler;
}

/**
 * Coordinates batch sub-views including report fetching, retry dispatching, and deletion confirmation.
 */
export function BatchDetails({ batch, onRefresh, onDelete, onMessage }: BatchDetailsProps) {
  const navigate = useNavigate();
  const detailsLayoutRef = useRef<HTMLDivElement>(null);
  const handleReviewError = useCallback((message: string) => onMessage(message, { variant: "error" }), [onMessage]);
  const { jobs: markedJobs, review } = useReviewMarks(batch.jobs, handleReviewError);
  const markedBatch = useMemo(() => ({ ...batch, jobs: markedJobs }), [batch, markedJobs]);
  const [selectedId, setSelectedId] = useState(markedBatch.jobs[0]?.id ?? null);
  const [report, setReport] = useState<Report | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [missingFacesConfirm, setMissingFacesConfirm] = useState<{
    job: Job;
    missing: number;
    total: number;
  } | null>(null);
  const [starting, setStarting] = useState(false);

  const handleSelectReportImage = (jobId: string) => {
    setSelectedId(jobId);
    scrollIntoViewGently(detailsLayoutRef.current);
  };

  const isDraft = markedBatch.status === "DRAFT" || !markedBatch.startedAt;

  const selected = useMemo(
    () => markedBatch.jobs.find((job) => job.id === selectedId) ?? markedBatch.jobs[0],
    [markedBatch.jobs, selectedId],
  );

  // True while an edit of the selected job is still rendering, so a second edit cannot be started.
  const editRunning = useMemo(
    () =>
      selected
        ? markedBatch.jobs.some(
            (job) =>
              job.replacesJobId === selected.id &&
              (job.status === "PENDING" || job.status === "QUEUED" || job.status === "PROCESSING"),
          )
        : false,
    [markedBatch.jobs, selected],
  );

  const jobsStatusKey = markedBatch.jobs.map((job) => `${job.id}:${job.status}`).join(",");

  useEffect(() => {
    let active = true;
    void getBatchReport(markedBatch.id)
      .then((response) => {
        if (active) setReport(response.report);
      })
      .catch(() => {
        if (active) setReport(null);
      });
    return () => {
      active = false;
    };
  }, [markedBatch.id, jobsStatusKey]);

  const effectiveReport = useMemo(
    () => (report ? applyReviewMarks(report, markedBatch.jobs) : null),
    [report, markedBatch.jobs],
  );

  const retry = async (job: Job, acceptMissingFaces = false) => {
    try {
      await retryJob(job.id, acceptMissingFaces ? { acceptMissingFaces: true } : undefined);
      onMessage("Retry queued");
      await onRefresh();
    } catch (error) {
      if (error instanceof ApiError && error.code === "WHITELIST_FACES_MISSING") {
        const details = (error.details as { missing?: number; total?: number }) ?? {};
        const missing = details.missing ?? 1;
        const total = details.total ?? missing;
        setMissingFacesConfirm({ job, missing, total });
        return;
      }
      onMessage(error instanceof Error ? error.message : "Retry failed", { variant: "error" });
    }
  };

  const selectedReport = effectiveReport?.images.find((item) => item.jobId === selected?.id);
  const detections = selectedReport?.detections ?? [];
  const detectionsReady = selectedReport?.status === "COMPLETED";
  const allowedPlates = Array.isArray(markedBatch.config?.whitelistPlates)
    ? markedBatch.config.whitelistPlates.filter((plate): plate is string => typeof plate === "string")
    : [];
  const hasWhitelist = Boolean(markedBatch.whitelistKeys && markedBatch.whitelistKeys.length > 0);
  const completedJobs = useMemo(() => markedBatch.jobs.filter((job) => job.status === "COMPLETED"), [markedBatch.jobs]);

  const whitelistErrors = useMemo(() => {
    const messages = new Set<string>();
    for (const job of markedBatch.jobs) {
      if (job.error?.code === "WHITELIST_REFERENCE_ERROR") {
        const formatted = formatJobErrorMessage(job.error);
        if (formatted) {
          messages.add(formatted);
        }
      }
    }
    return Array.from(messages);
  }, [markedBatch.jobs]);

  const handleDownloadReport = () => {
    if (!effectiveReport) return;
    const blob = new Blob([JSON.stringify(effectiveReport, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `${markedBatch.id}-report.json`;
    link.click();
    URL.revokeObjectURL(url);
  };

  const handleDownloadZip = async () => {
    if (completedJobs.length === 0) {
      onMessage("No completed results are available to download.", { variant: "error" });
      return;
    }
    try {
      const url = await getBatchZipUrl(markedBatch.id);
      window.location.href = url;
    } catch (error) {
      onMessage(error instanceof Error ? error.message : "Failed to start zip download", { variant: "error" });
    }
  };

  const handleRunDraft = async () => {
    setStarting(true);
    try {
      await startBatch(markedBatch.id);
      await onRefresh();
    } catch (error) {
      onMessage(error instanceof Error ? error.message : "Failed to start batch", { variant: "error" });
    } finally {
      setStarting(false);
    }
  };

  const handleDeleteBatch = async () => {
    if (deleting) return;
    setDeleting(true);
    try {
      await onDelete();
    } finally {
      setDeleting(false);
      setConfirm(false);
    }
  };

  return (
    <section className="details-card">
      <BatchHeader batch={markedBatch} onDelete={() => setConfirm(true)} onBatchUpdated={() => void onRefresh()} />

      {whitelistErrors.length > 0 && (
        <Banner variant="error" role="alert">
          <div className="banner-action-row">
            <div>
              {whitelistErrors.map((msg) => (
                <div key={msg}>{msg}</div>
              ))}
              <div>Please choose a better reference and rerun the batch.</div>
            </div>
            <Link to={`/batches/${markedBatch.id}/rerun`} className="secondary-button">
              Rerun batch
            </Link>
          </div>
        </Banner>
      )}

      <div className="details-layout" ref={detailsLayoutRef}>
        <div>
          <BatchImageList
            batch={markedBatch}
            report={effectiveReport?.images ?? []}
            selected={selected?.id ?? null}
            onSelect={(job) => setSelectedId(job.id)}
            onJobDeleted={() => void onRefresh()}
            onError={(message) => onMessage(message, { variant: "error" })}
          />
        </div>

        <div>
          {selected && isVideoFilename(selected.originalFilename) ? (
            !deleting && (
              <VideoResultViewer
                job={selected}
                detections={detections}
                onRetry={(job) => void retry(job)}
                batchConfig={markedBatch.config}
                editRunning={editRunning}
                onSelectJob={(id) => setSelectedId(id)}
                onRefresh={onRefresh}
                onReview={review}
                detectionsReady={detectionsReady}
                onError={(message) => onMessage(message, { variant: "error" })}
              />
            )
          ) : selected ? (
            <ImageResultViewer
              job={selected}
              detections={detections}
              reviewReasons={selectedReport?.reviewReasons ?? []}
              hasWhitelist={hasWhitelist}
              onRetry={(job) => void retry(job)}
              batchConfig={markedBatch.config}
              onSelectJob={(id) => setSelectedId(id)}
              onRefresh={onRefresh}
              onReview={review}
              detectionsReady={detectionsReady}
              onError={(message) => onMessage(message, { variant: "error" })}
            />
          ) : null}
        </div>

        <div className="report-card details-report-card">
          <div className="section-kicker">BATCH REPORT</div>
          <BatchReport report={effectiveReport} allowedPlates={allowedPlates} onSelectImage={handleSelectReportImage} />
          <div className="report-downloads">
            <button
              type="button"
              className="secondary-button"
              disabled={completedJobs.length === 0}
              onClick={() => void handleDownloadZip()}
            >
              Download zip ({completedJobs.length})
            </button>
            <button
              type="button"
              className="secondary-button"
              onClick={handleDownloadReport}
              disabled={!effectiveReport}
            >
              Download JSON report
            </button>
            <button
              type="button"
              className="secondary-button"
              disabled={isDraft ? markedBatch.jobs.length === 0 || starting : false}
              onClick={isDraft ? () => void handleRunDraft() : () => navigate(`/batches/${markedBatch.id}/rerun`)}
            >
              {isDraft ? "Run" : "Rerun"}
            </button>
          </div>
        </div>
      </div>

      <DeleteBatchDialog
        open={confirm}
        confirmLabel={deleting ? "Deleting…" : "Delete batch"}
        onCancel={() => {
          if (!deleting) setConfirm(false);
        }}
        onConfirm={() => void handleDeleteBatch()}
      />

      <DeleteBatchDialog
        open={Boolean(missingFacesConfirm)}
        title="Missing allow list faces"
        body={
          missingFacesConfirm
            ? `${missingFacesConfirm.missing} allow list face${
                missingFacesConfirm.missing === 1 ? " isn't" : "s aren't"
              } saved to a list and retrying will blur them.`
            : ""
        }
        confirmLabel="Retry anyway"
        onCancel={() => setMissingFacesConfirm(null)}
        onConfirm={() => {
          if (!missingFacesConfirm) return;
          const { job } = missingFacesConfirm;
          setMissingFacesConfirm(null);
          void retry(job, true);
        }}
      />
    </section>
  );
}
