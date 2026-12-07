/**
 * Interactive before-and-after image comparator, detection telemetry viewer, and redaction editor.
 *
 * Why: Allows users to review detected faces/plates, compare before/after results, and enter
 * an interactive editor to toggle detections, draw custom redactions, and re-render without re-running AI.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowSquareOutIcon, DownloadSimpleIcon } from "@phosphor-icons/react";
import { Detection, Job, ReviewReason } from "../types";
import { usePresignedUrl } from "../hooks/usePresignedUrl";
import { editJob, EditJobBody, request } from "../api";
import { formatJobErrorMessage } from "../utils/format";
import { drawRedaction } from "../redaction-draw";
import { MIN_DRAWN_BOX_PX } from "../video-tracks";
import { DetectionList } from "./DetectionList";
import { EditableBox } from "./ui/EditableBox";
import { boxToPercent, ImageStage, stageCoordsToPixelBox } from "./ui/ImageStage";
import { StatusBadge } from "./ui/StatusBadge";
import { ReviewedCheckbox } from "./ui/ReviewedCheckbox";
import { useJobReview } from "../hooks/useJobReview";
import type { ReviewChange } from "../hooks/useReviewMarks";
import { DEFAULT_FORM_CONFIG, editRedactionDefaults } from "./RedactionConfigForm";
import {
  REDACTION_STRENGTH_RANGES,
  RedactionPaddingSlider,
  RedactionStyle,
  RedactionStyleControls,
} from "./RedactionStyleControls";

export interface ImageResultViewerProps {
  job: Job;
  detections: Detection[];
  reviewReasons: ReviewReason[];
  hasWhitelist?: boolean;
  onRetry: (job: Job) => void;
  batchConfig?: Record<string, unknown> | null;
  onSelectJob?: (id: string) => void;
  onRefresh?: () => Promise<void>;
  onReview?: (jobId: string, change: ReviewChange) => void;
  detectionsReady?: boolean;
  onError?: (message: string) => void;
  /**
   * Ref hook allowing unit tests to simulate calling the component's add-box path.
   */
  addBoxHandlerRef?: React.MutableRefObject<((box: [number, number, number, number]) => void) | null>;
}

/**
 * Resolves natural dimensions using loaded event telemetry, summary metadata, or detection coordinates.
 */
function getEffectiveDimensions(
  naturalSize: { width: number; height: number } | null,
  job: Job,
  detections: Detection[],
): { width: number; height: number } | null {
  if (naturalSize && naturalSize.width > 0 && naturalSize.height > 0) {
    return naturalSize;
  }
  const summarySize = job.resultSummary?.imageSize;
  if (
    Array.isArray(summarySize) &&
    typeof summarySize[0] === "number" &&
    typeof summarySize[1] === "number" &&
    summarySize[0] > 0 &&
    summarySize[1] > 0
  ) {
    return { width: summarySize[0], height: summarySize[1] };
  }
  let maxX = 0;
  let maxY = 0;
  for (const d of detections) {
    if (d.box && d.box.length >= 4) {
      if (d.box[2] > maxX) maxX = d.box[2];
      if (d.box[3] > maxY) maxY = d.box[3];
    }
  }
  if (maxX > 0 && maxY > 0) {
    return { width: maxX, height: maxY };
  }
  return null;
}

/**
 * Displays original vs redacted image comparison slider and detection findings,
 * with an interactive edit mode to toggle boxes, draw custom boxes, and re-render.
 */
export function ImageResultViewer({
  job,
  detections,
  reviewReasons,
  hasWhitelist = false,
  onRetry,
  batchConfig,
  onSelectJob,
  onRefresh,
  onReview,
  detectionsReady = true,
  onError,
  addBoxHandlerRef,
}: ImageResultViewerProps) {
  const review = useJobReview(job, onReview);
  // Why 0: the original stays hidden until the user drags, so opening an image never reveals faces.
  const [split, setSplit] = useState(0);
  const [showBoxes, setShowBoxes] = useState(false);
  const [hoveredIndex, setHoveredIndex] = useState<number | null>(null);
  const [naturalSize, setNaturalSize] = useState<{ width: number; height: number } | null>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const originalImgRef = useRef<HTMLImageElement>(null);

  // Edit mode state
  const [isEditing, setIsEditing] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [addedBoxes, setAddedBoxes] = useState<Array<{ box: [number, number, number, number] }>>([]);
  const [selectedAddedIndex, setSelectedAddedIndex] = useState<number | null>(null);
  const [redactIndices, setRedactIndices] = useState<Set<number>>(new Set());
  const [editStyle, setEditStyle] = useState<RedactionStyle>("blur");
  const [editStrength, setEditStrength] = useState<number>(REDACTION_STRENGTH_RANGES.blur.default);
  const [editPadding, setEditPadding] = useState<number>(DEFAULT_FORM_CONFIG.padding);
  const [dragStart, setDragStart] = useState<{ x: number; y: number } | null>(null);
  const [dragCurrent, setDragCurrent] = useState<{ x: number; y: number } | null>(null);
  const [isDraggingSlider, setIsDraggingSlider] = useState(false);

  const isCompleted = job?.status === "COMPLETED";
  const { url: originalUrl } = usePresignedUrl(job && isCompleted ? `/api/jobs/${job.id}/original-url` : null);
  const { url: resultImageUrl } = usePresignedUrl(job && isCompleted ? `/api/jobs/${job.id}/result-url` : null);

  useEffect(() => {
    setNaturalSize(null);
    setIsEditing(false);
    setAddedBoxes([]);
    setSelectedAddedIndex(null);
    setDragStart(null);
    setDragCurrent(null);
    setIsDraggingSlider(false);
  }, [job.id]);

  // Compute baseline configuration and initial detection checkboxes
  const initialValues = useMemo(() => {
    const initialIndices = new Set<number>();
    detections.forEach((d, idx) => {
      if (d.box && d.box.length >= 4 && d.redacted !== false) {
        initialIndices.add(idx);
      }
    });
    return { initialIndices, ...editRedactionDefaults(batchConfig) };
  }, [detections, batchConfig]);

  const handleStartEdit = () => {
    if (!detectionsReady) return;
    setRedactIndices(new Set(initialValues.initialIndices));
    setAddedBoxes([]);
    setSelectedAddedIndex(null);
    setEditStyle(initialValues.style);
    setEditStrength(initialValues.strength);
    setEditPadding(initialValues.padding);
    setIsEditing(true);
  };

  const handleCancel = () => {
    setIsEditing(false);
    setAddedBoxes([]);
    setSelectedAddedIndex(null);
    setDragStart(null);
    setDragCurrent(null);
    setIsDraggingSlider(false);
    setRedactIndices(new Set(initialValues.initialIndices));
    setEditStyle(initialValues.style);
    setEditStrength(initialValues.strength);
    setEditPadding(initialValues.padding);
  };

  // Escape deselects only while editing, matching the video editor, so a stray key elsewhere changes nothing.
  useEffect(() => {
    if (!isEditing) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setSelectedAddedIndex(null);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isEditing]);

  const hasChanges = useMemo(() => {
    if (addedBoxes.length > 0) return true;
    if (editStyle !== initialValues.style) return true;
    if (editStyle !== "blackout" && editStrength !== initialValues.strength) return true;
    if (Math.abs(editPadding - initialValues.padding) > 0.001) return true;
    if (redactIndices.size !== initialValues.initialIndices.size) return true;
    for (const idx of initialValues.initialIndices) {
      if (!redactIndices.has(idx)) return true;
    }
    return false;
  }, [addedBoxes, editStyle, editStrength, editPadding, redactIndices, initialValues]);

  const handleToggleRedact = (index: number) => {
    setRedactIndices((prev) => {
      const next = new Set(prev);
      if (next.has(index)) {
        next.delete(index);
      } else {
        next.add(index);
      }
      return next;
    });
  };

  /**
   * Adds a drawn box in image pixels, ignoring accidental clicks smaller than a few pixels.
   * Why: a tiny drag must not become an invisible box, and the video editor uses the same minimum.
   */
  const handleAddBox = (box: [number, number, number, number]) => {
    const [x1, y1, x2, y2] = box;
    if (x2 - x1 >= MIN_DRAWN_BOX_PX && y2 - y1 >= MIN_DRAWN_BOX_PX) {
      setAddedBoxes((prev) => [...prev, { box: [x1, y1, x2, y2] }]);
    }
  };

  useEffect(() => {
    if (addBoxHandlerRef) {
      addBoxHandlerRef.current = handleAddBox;
    }
  }, [addBoxHandlerRef]);

  /**
   * Removes a drawn box and keeps the selection pointing at the same box, or clears it.
   * Why: after a delete the selection must not silently move to a different box.
   */
  const handleRemoveAddedBox = (index: number) => {
    setAddedBoxes((prev) => prev.filter((_, i) => i !== index));
    setSelectedAddedIndex((prev) => {
      if (prev === null) return null;
      if (prev === index) return null;
      if (prev > index) return prev - 1;
      return prev;
    });
  };

  const handleApply = async () => {
    if (!hasChanges || isSubmitting) return;
    setIsSubmitting(true);
    try {
      const payload: EditJobBody = {
        redactIndices: Array.from(redactIndices).sort((a, b) => a - b),
        addedBoxes,
        style: editStyle,
        strength: editStyle !== "blackout" ? editStrength : undefined,
        padding: editPadding,
      };
      const res = await editJob(job.id, payload);
      setIsEditing(false);
      onSelectJob?.(res.job.id);
      await onRefresh?.();
    } catch (error) {
      const message = error instanceof Error ? error.message : "Failed to apply edits";
      onError?.(message);
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleOpenOriginal = async (e: React.MouseEvent<HTMLAnchorElement>) => {
    e.preventDefault();
    try {
      const data = await request<{ url: string; expiresAt: string }>(`/api/jobs/${job.id}/original-url`);
      window.open(data.url, "_blank", "noreferrer");
    } catch (err) {
      console.error("Failed to fetch original presigned URL", err);
    }
  };

  const handleDownloadResult = async () => {
    try {
      const data = await request<{ url: string; expiresAt: string }>(`/api/jobs/${job.id}/result-url?download=1`);
      const a = document.createElement("a");
      a.href = data.url;
      a.download = "";
      document.body.appendChild(a);
      a.click();
      a.remove();
    } catch (err) {
      console.error("Failed to fetch result download URL", err);
    }
  };

  const effectiveSize = getEffectiveDimensions(naturalSize, job, detections);

  const renderLivePreview = useCallback(() => {
    if (!isEditing) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const context = canvas.getContext("2d");
    if (!context) return;

    const sourceImg = originalImgRef.current;
    const origW = sourceImg?.naturalWidth || effectiveSize?.width || 1000;
    const origH = sourceImg?.naturalHeight || effectiveSize?.height || 1000;
    const longEdge = Math.max(origW, origH);
    // Cap canvas at about 1600 px on the long edge and scale box coordinates by the same factor
    const scale = longEdge > 1600 ? 1600 / longEdge : 1;

    canvas.width = Math.max(1, Math.round(origW * scale));
    canvas.height = Math.max(1, Math.round(origH * scale));

    context.clearRect(0, 0, canvas.width, canvas.height);
    if (sourceImg && sourceImg.complete && sourceImg.naturalWidth > 0) {
      try {
        context.drawImage(sourceImg, 0, 0, canvas.width, canvas.height);
      } catch {
        // Display-only preview: never read pixels back (cross-origin / tainted canvas safe)
      }
    }

    // Apply checked detections
    detections.forEach((d, idx) => {
      if (redactIndices.has(idx) && d.box && d.box.length >= 4) {
        const [x1, y1, x2, y2] = d.box;
        const box = {
          x: x1 * scale,
          y: y1 * scale,
          width: (x2 - x1) * scale,
          height: (y2 - y1) * scale,
        };
        drawRedaction(context, box, editStyle, editStrength, editPadding);
      }
    });

    // Apply user-drawn added boxes
    for (const item of addedBoxes) {
      const [x1, y1, x2, y2] = item.box;
      const box = {
        x: x1 * scale,
        y: y1 * scale,
        width: (x2 - x1) * scale,
        height: (y2 - y1) * scale,
      };
      drawRedaction(context, box, editStyle, editStrength, editPadding);
    }
  }, [isEditing, effectiveSize, editPadding, detections, redactIndices, addedBoxes, editStyle, editStrength]);

  useEffect(() => {
    if (!originalUrl) return;
    const img = new Image();
    img.onload = () => {
      renderLivePreview();
    };
    img.src = originalUrl;
  }, [originalUrl, renderLivePreview]);

  useEffect(() => {
    renderLivePreview();
  }, [renderLivePreview, split]);

  const handleImageLoad = (e: React.SyntheticEvent<HTMLImageElement>) => {
    const { naturalWidth, naturalHeight } = e.currentTarget;
    if (naturalWidth && naturalHeight) {
      setNaturalSize({ width: naturalWidth, height: naturalHeight });
    }
    renderLivePreview();
  };

  const isOverlayVisible = isEditing || showBoxes || hoveredIndex !== null;

  /**
   * Starts a draw or slider drag and first deselects any drawn box.
   * Why: pointer-down on empty draw space means the user wants to draw or compare, not keep editing a box.
   */
  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isEditing || e.button !== 0) return;
    setSelectedAddedIndex(null);
    const target = e.currentTarget;
    const rect = target.getBoundingClientRect();
    const x = rect.width > 0 ? e.clientX - rect.left : e.clientX;
    const y = rect.height > 0 ? e.clientY - rect.top : e.clientY;
    const dividerX = (rect.width * split) / 100;
    // Drag before/after slider when pointer is near divider line or handle
    if (rect.width > 0 && Math.abs(x - dividerX) <= 16) {
      setIsDraggingSlider(true);
      target.setPointerCapture?.(e.pointerId);
      return;
    }
    setIsDraggingSlider(false);
    setDragStart({ x, y });
    setDragCurrent({ x, y });
    target.setPointerCapture?.(e.pointerId);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const target = e.currentTarget;
    const rect = target.getBoundingClientRect();
    const x = rect.width > 0 ? e.clientX - rect.left : e.clientX;
    const y = rect.height > 0 ? e.clientY - rect.top : e.clientY;
    if (isDraggingSlider) {
      if (rect.width > 0) {
        const nextSplit = Math.max(0, Math.min(100, Math.round((x / rect.width) * 100)));
        setSplit(nextSplit);
      }
      return;
    }
    if (!dragStart) return;
    setDragCurrent({ x, y });
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (isDraggingSlider) {
      setIsDraggingSlider(false);
      return;
    }
    if (!dragStart || !effectiveSize) {
      setDragStart(null);
      setDragCurrent(null);
      return;
    }
    const target = e.currentTarget;
    const rect = target.getBoundingClientRect();
    const currentX = rect.width > 0 ? e.clientX - rect.left : e.clientX;
    const currentY = rect.height > 0 ? e.clientY - rect.top : e.clientY;
    const stageWidth = rect.width > 0 ? rect.width : effectiveSize.width;
    const stageHeight = rect.height > 0 ? rect.height : effectiveSize.height;

    const box = stageCoordsToPixelBox(
      dragStart,
      { x: currentX, y: currentY },
      { width: stageWidth, height: stageHeight },
      effectiveSize,
    );
    handleAddBox(box);
    setDragStart(null);
    setDragCurrent(null);
  };

  return (
    <div className="result-viewer">
      <div className="viewer-head">
        <div>
          <span className="section-kicker">IMAGE RESULT</span>
          <h3>{job.originalFilename}</h3>
          {reviewReasons.length > 0 && (
            <div className="review-reasons">
              {!review.reviewed && <StatusBadge variant="pill" label="Needs review" />}
              {reviewReasons.map((reason) => (
                <small key={reason}>{reason}</small>
              ))}
            </div>
          )}
        </div>
        <div className="result-actions">
          {job.status === "FAILED" && job.error?.code !== "WHITELIST_REFERENCE_ERROR" && (
            <button type="button" className="secondary-button" onClick={() => onRetry(job)}>
              Retry job
            </button>
          )}
          {job.status === "COMPLETED" && reviewReasons.length > 0 && !isEditing && (
            <ReviewedCheckbox checked={review.reviewed} onChange={review.setReviewed} />
          )}
          {job.status === "COMPLETED" && !isEditing && (
            <button type="button" className="primary-button" onClick={handleStartEdit} disabled={!detectionsReady}>
              Edit redaction
            </button>
          )}
          {isEditing && (
            <>
              <button type="button" className="secondary-button" onClick={handleCancel} disabled={isSubmitting}>
                Cancel
              </button>
              <button
                type="button"
                className="primary-button"
                onClick={() => void handleApply()}
                disabled={!hasChanges || isSubmitting}
              >
                {isSubmitting ? "Applying..." : "Apply"}
              </button>
            </>
          )}
        </div>
      </div>

      {isEditing && (
        <div className="field-group edit-controls">
          <RedactionStyleControls
            style={editStyle}
            strength={editStrength}
            disabled={isSubmitting}
            onChange={(style, strength) => {
              setEditStyle(style);
              setEditStrength(strength);
            }}
          />
          <RedactionPaddingSlider
            padding={editPadding}
            disabled={isSubmitting}
            onChange={(padding) => {
              setEditPadding(padding);
            }}
          />
        </div>
      )}

      {job.status === "COMPLETED" && (resultImageUrl || originalUrl) ? (
        <>
          <div className="comparison">
            <ImageStage naturalWidth={effectiveSize?.width} naturalHeight={effectiveSize?.height}>
              {isEditing ? (
                <canvas
                  ref={canvasRef}
                  className="comparison-after"
                  aria-label="Live redaction preview"
                  data-testid="live-preview-canvas"
                />
              ) : (
                <img
                  className="comparison-after"
                  src={resultImageUrl ?? undefined}
                  alt={`Processed ${job.originalFilename}`}
                  onLoad={handleImageLoad}
                />
              )}
              <div className="comparison-before" style={{ clipPath: `inset(0 calc(100% - ${split}%) 0 0)` }}>
                {originalUrl && (
                  <img
                    ref={originalImgRef}
                    src={originalUrl}
                    alt={`Original ${job.originalFilename}`}
                    onLoad={handleImageLoad}
                  />
                )}
              </div>
              <input
                type="range"
                min="0"
                max="100"
                value={split}
                onChange={(event) => setSplit(Number(event.target.value))}
                className="comparison-range"
                aria-label="Before / after"
              />
              <div
                className={`comparison-divider${split < 3 ? " is-start" : split > 97 ? " is-end" : ""}`}
                style={{ left: `${split}%` }}
              />

              {isEditing && (
                <div
                  className="stage-draw-area"
                  data-testid="stage-draw-area"
                  onPointerDown={handlePointerDown}
                  onPointerMove={handlePointerMove}
                  onPointerUp={handlePointerUp}
                >
                  {dragStart && dragCurrent && (
                    <div
                      className="detection-box detection-box-redacted stage-drag-preview"
                      style={{
                        left: `${Math.min(dragStart.x, dragCurrent.x)}px`,
                        top: `${Math.min(dragStart.y, dragCurrent.y)}px`,
                        width: `${Math.abs(dragCurrent.x - dragStart.x)}px`,
                        height: `${Math.abs(dragCurrent.y - dragStart.y)}px`,
                      }}
                    />
                  )}
                </div>
              )}

              {isOverlayVisible && effectiveSize && (
                <div
                  className={`detection-overlay ${isEditing ? "detection-overlay-editing" : ""}`.trim()}
                  data-testid="detection-overlay"
                >
                  {detections.map((detection, index) => {
                    if (!detection.box || detection.box.length < 4) return null;
                    const isHovered = hoveredIndex === index;
                    if (!showBoxes && !isHovered && !isEditing) return null;

                    const { left, top, width, height } = boxToPercent(
                      detection.box,
                      effectiveSize.width,
                      effectiveSize.height,
                    );

                    const isChecked = isEditing ? redactIndices.has(index) : Boolean(detection.redacted);
                    const isFlagged =
                      Boolean(detection.needsReview) ||
                      Boolean(detection.lowConfidence) ||
                      (detection.reviewReasons && detection.reviewReasons.length > 0);
                    const isWhitelisted = Boolean(detection.whitelisted);

                    let variantClass = "detection-box-redacted";
                    if (isEditing) {
                      variantClass = isChecked ? "detection-box-redacted" : "detection-box-whitelisted";
                    } else if (isFlagged) {
                      variantClass = "detection-box-warning";
                    } else if (isWhitelisted) {
                      variantClass = "detection-box-whitelisted";
                    }

                    // In Edit mode the tag and checkbox of one box covered the box under it, so nothing sits on top
                    // now: the box itself is the checkbox, hovering (on the image or in the list) raises it above
                    // the others, and the list's checkbox can still reach a box that is fully covered.
                    return (
                      <div
                        key={`box-${index}`}
                        className={`detection-box ${variantClass} ${isHovered ? "is-highlighted" : ""}`.trim()}
                        style={{
                          left: `${left}%`,
                          top: `${top}%`,
                          width: `${width}%`,
                          height: `${height}%`,
                        }}
                        role={isEditing ? "checkbox" : undefined}
                        aria-checked={isEditing ? isChecked : undefined}
                        aria-label={isEditing ? `Redact box #${index + 1}` : undefined}
                        tabIndex={isEditing ? 0 : undefined}
                        data-testid={`detection-box-${index}`}
                        onClick={isEditing ? () => handleToggleRedact(index) : undefined}
                        onKeyDown={
                          isEditing
                            ? (e) => {
                                if (e.key === " " || e.key === "Enter") {
                                  e.preventDefault();
                                  handleToggleRedact(index);
                                }
                              }
                            : undefined
                        }
                        onMouseEnter={isEditing ? () => setHoveredIndex(index) : undefined}
                        onMouseLeave={isEditing ? () => setHoveredIndex(null) : undefined}
                      >
                        <span className="detection-box-label">#{index + 1}</span>
                      </div>
                    );
                  })}

                  {isEditing &&
                    addedBoxes.map((item, addedIndex) => {
                      if (selectedAddedIndex === addedIndex) {
                        return (
                          <EditableBox
                            key={`added-box-${addedIndex}`}
                            box={item.box}
                            naturalSize={effectiveSize}
                            label={`+${addedIndex + 1}`}
                            ariaLabel={`Drawn box ${addedIndex + 1}`}
                            onChange={(box) =>
                              setAddedBoxes((prev) =>
                                prev.map((entry, i) => (i === addedIndex ? { ...entry, box } : entry)),
                              )
                            }
                            onDelete={() => handleRemoveAddedBox(addedIndex)}
                            deleteLabel={`Remove drawn box ${addedIndex + 1}`}
                          />
                        );
                      }
                      const { left, top, width, height } = boxToPercent(
                        item.box,
                        effectiveSize.width,
                        effectiveSize.height,
                      );
                      return (
                        <div
                          key={`added-box-${addedIndex}`}
                          className="detection-box detection-box-redacted"
                          style={{
                            left: `${left}%`,
                            top: `${top}%`,
                            width: `${width}%`,
                            height: `${height}%`,
                          }}
                          role="button"
                          aria-label={`Select drawn box ${addedIndex + 1}`}
                          tabIndex={0}
                          data-testid={`added-box-${addedIndex}`}
                          onClick={() => setSelectedAddedIndex(addedIndex)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") {
                              e.preventDefault();
                              setSelectedAddedIndex(addedIndex);
                            }
                          }}
                        >
                          <span className="detection-box-label">+{addedIndex + 1}</span>
                        </div>
                      );
                    })}
                </div>
              )}
            </ImageStage>
          </div>
          {isEditing && <p className="preview-note">Approximate preview; final render is performed by the server.</p>}
          {!isEditing && (
            <div className="viewer-controls">
              <label className="overlay-toggle">
                <input type="checkbox" checked={showBoxes} onChange={(event) => setShowBoxes(event.target.checked)} />
                Show boxes
              </label>
              {showBoxes && (
                <ul className="box-legend" aria-label="Box key">
                  <li>
                    <span className="box-legend-swatch box-legend-redacted" aria-hidden="true" />
                    <span>redacted</span>
                  </li>
                  <li>
                    <span className="box-legend-swatch box-legend-kept" aria-hidden="true" />
                    <span>kept</span>
                  </li>
                  <li>
                    <span className="box-legend-swatch box-legend-review" aria-hidden="true" />
                    <span>review</span>
                  </li>
                </ul>
              )}
            </div>
          )}
        </>
      ) : (
        <div className="viewer-empty">
          {job.status === "FAILED" ? (
            <>
              <strong>This image failed processing.</strong>
              {job.error && (
                <p className="failure-detail">
                  {job.error.code && <span className="failure-code">{job.error.code}</span>}
                  {job.error.code && formatJobErrorMessage(job.error) ? ": " : ""}
                  {formatJobErrorMessage(job.error)}
                </p>
              )}
            </>
          ) : (
            "Result will appear here when processing completes."
          )}
        </div>
      )}

      <div className="viewer-meta">
        <span>
          {job.stage ?? "Waiting"} · {job.progress}%
        </span>
        {job.status === "COMPLETED" && (
          <>
            <a href="#" onClick={handleOpenOriginal} className="ghost-button">
              <ArrowSquareOutIcon aria-hidden="true" />
              Open original
            </a>
            <button type="button" onClick={handleDownloadResult} className="ghost-button">
              <DownloadSimpleIcon aria-hidden="true" />
              Download result
            </button>
          </>
        )}
      </div>

      <DetectionList
        detections={detections}
        hasWhitelist={hasWhitelist}
        hoveredIndex={hoveredIndex}
        onHoverDetection={setHoveredIndex}
        isEditing={isEditing}
        redactIndices={redactIndices}
        onToggleRedact={handleToggleRedact}
        addedBoxes={addedBoxes}
        onRemoveAddedBox={handleRemoveAddedBox}
        selectedAddedIndex={selectedAddedIndex}
        onSelectAddedBox={setSelectedAddedIndex}
      />
    </div>
  );
}
