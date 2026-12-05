/**
 * Detailed detection inspector listing individual bounding boxes, confidence scores, and review flags.
 */
import { useEffect, useRef, type MouseEvent, type ReactNode } from "react";
import { TrashIcon, WarningIcon } from "@phosphor-icons/react";
import { Detection } from "../types";
import { formatClock } from "../utils/format";

export interface DetectionListProps {
  detections: Detection[];
  hasWhitelist?: boolean;
  hoveredIndex?: number | null;
  onHoverDetection?: (index: number | null) => void;
  /** Video Edit mode: a click on a track row (selects it; the video viewer decides what that does). */
  onSelectDetection?: (index: number) => void;
  /** Video Edit mode: the selected track row, which shows `renderDetectionActions`. */
  selectedIndex?: number | null;
  /** Video Edit mode: buttons for the selected track row (Start, Flagged part, ...). */
  renderDetectionActions?: (index: number) => ReactNode;
  /** Video Edit mode: an extra note per track row, after its review notes (why an Unredact box missed it). */
  extraNotes?: ReadonlyMap<number, string>;
  isEditing?: boolean;
  redactIndices?: Set<number>;
  onToggleRedact?: (index: number) => void;
  /** User-drawn boxes; `detail` (video: time span and keyframe count) replaces the raw coordinates when given. */
  addedBoxes?: Array<{ box: [number, number, number, number]; detail?: string; kind?: "redact" | "unredact" }>;
  /** Removes the drawn box at this index. */
  onRemoveAddedBox?: (index: number) => void;
  /** The drawn box being edited, so its row can be shown as active and its Select button as pressed. */
  selectedAddedIndex?: number | null;
  /** Selects a drawn box, or deselects with null when the already-selected row is pressed again. */
  onSelectAddedBox?: (index: number | null) => void;
  /** Extra per-box actions (video: End here and Remove keyframe here) placed before the delete button. */
  renderAddedActions?: (index: number) => ReactNode;
  /**
   * Video Edit mode: clicking a button or checkbox in the list does not focus it. Why: a focused control takes Space
   * (and Enter) for itself, so the player's Space-to-play would press "End here" or toggle a track again.
   */
  keepFocusOnPage?: boolean;
  /** Video Edit mode passes the tracks on the current frame, because a video can have a thousand tracks. */
  visibleIndices?: ReadonlySet<number>;
  /** What to say when `visibleIndices` is empty (default: no tracks on this frame). */
  emptyMessage?: string;
}

/**
 * Normalises raw model label strings into readable human titles.
 */
export function formatDetectionLabel(label: string | null): string {
  if (!label) return "Unknown";
  const lower = label.trim().toLowerCase();
  if (lower === "face") return "Face";
  if (lower === "plate") return "Licence plate";
  return label.charAt(0).toUpperCase() + label.slice(1);
}

/**
 * Formats detection action and biometric whitelist match status in words.
 */
export function formatDetectionStatus(detection: Detection): string {
  if (detection.whitelisted) {
    if (detection.whitelistRef !== null && detection.whitelistRef !== undefined) {
      return `Kept (allow list person #${detection.whitelistRef + 1})`;
    }
    return "Kept (allow-listed)";
  }
  if (detection.redacted) {
    return "Redacted";
  }
  return "Kept";
}

/**
 * Renders human-readable detection rows with status badges and model telemetry for the selected image.
 */
export function DetectionList({
  detections,
  hasWhitelist = false,
  hoveredIndex = null,
  onHoverDetection,
  onSelectDetection,
  isEditing = false,
  redactIndices,
  onToggleRedact,
  addedBoxes,
  onRemoveAddedBox,
  selectedAddedIndex = null,
  onSelectAddedBox,
  renderAddedActions,
  keepFocusOnPage = false,
  selectedIndex = null,
  renderDetectionActions,
  extraNotes,
  visibleIndices,
  emptyMessage = "No tracks on this frame.",
}: DetectionListProps) {
  const listRef = useRef<HTMLUListElement | null>(null);
  // Scrolls only the list (not the page) so a row selected from elsewhere, such as a video jump, is in sight.
  useEffect(() => {
    const list = listRef.current;
    const row = list?.querySelector<HTMLElement>('[aria-current="true"]');
    if (!list || !row) return;
    const rowRect = row.getBoundingClientRect();
    const listRect = list.getBoundingClientRect();
    if (rowRect.top < listRect.top) list.scrollTop -= listRect.top - rowRect.top;
    else if (rowRect.bottom > listRect.bottom) list.scrollTop += rowRect.bottom - listRect.bottom;
  }, [selectedIndex]);

  if (visibleIndices && visibleIndices.size === 0 && (!isEditing || !addedBoxes?.length)) {
    return <div className="empty-inline">{emptyMessage}</div>;
  }

  if (!detections.length && (!isEditing || !addedBoxes?.length)) {
    return <div className="empty-inline">No detection details were returned for this image.</div>;
  }

  return (
    <ul
      ref={listRef}
      className="detection-list scroll-list"
      aria-label="Detection list"
      onMouseDown={keepFocusOnPage ? preventFocusOnControls : undefined}
    >
      {/* The user's own boxes come first: they are few and edited often, unlike a frame's model tracks. */}
      {isEditing &&
        addedBoxes?.map((item, addedIndex) => {
          const isSelected = selectedAddedIndex === addedIndex;
          const isUnredact = item.kind === "unredact";
          const rowClass =
            `detection-row added-row ${isUnredact ? "is-unredact" : ""} ${isSelected ? "active-row" : ""}`.trim();
          return (
            <li className={rowClass} key={`added-${addedIndex}`} role="listitem">
              <div className="detection-main">
                <span className="detection-summary">
                  {isUnredact
                    ? `Unredact #${addedIndex + 1} ${item.detail ?? ""}`
                    : `Custom #${addedIndex + 1} ${item.detail ?? `[${item.box.join(", ")}]`} Redacted`}
                </span>
                {onSelectAddedBox && (
                  <button
                    type="button"
                    className="ghost-button"
                    aria-pressed={isSelected}
                    onClick={() => onSelectAddedBox(isSelected ? null : addedIndex)}
                  >
                    Select
                  </button>
                )}
                {renderAddedActions?.(addedIndex)}
                <button
                  type="button"
                  className="delete-item-button"
                  onClick={() => onRemoveAddedBox?.(addedIndex)}
                  aria-label={`Remove drawn box ${addedIndex + 1}`}
                >
                  <TrashIcon aria-hidden />
                </button>
              </div>
            </li>
          );
        })}
      {detections.map((detection, index) => {
        if (visibleIndices && !visibleIndices.has(index)) return null;
        const hasBox = Boolean(detection.box && detection.box.length >= 4);
        const isRedacted = isEditing ? (redactIndices?.has(index) ?? false) : Boolean(detection.redacted);
        const isFlagged =
          Boolean(detection.needsReview) ||
          Boolean(detection.lowConfidence) ||
          (detection.reviewReasons && detection.reviewReasons.length > 0);
        const isHovered = hoveredIndex === index;
        const isSelected = selectedIndex === index;
        const rowClass =
          `detection-row ${isFlagged ? "warning-row" : ""} ${isHovered || isSelected ? "active-row" : ""}`.trim();
        const confText = detection.confidence === null ? "—" : `${Math.round(detection.confidence * 100)}%`;
        const labelInWords = formatDetectionLabel(detection.label);
        const statusText = isEditing ? (isRedacted ? "Redacted" : "Kept") : formatDetectionStatus(detection);
        const baseNotes =
          detection.reviewNotes && detection.reviewNotes.length > 0
            ? detection.reviewNotes.join(" · ")
            : detection.reviewReasons && detection.reviewReasons.length > 0
              ? detection.reviewReasons.join(" · ")
              : null;
        const extraNote = extraNotes?.get(index);

        const timeSpan =
          typeof detection.startMs === "number" && typeof detection.endMs === "number"
            ? ` · ${formatClock(detection.startMs)}–${formatClock(detection.endMs)}`
            : "";

        return (
          <li
            className={rowClass}
            key={`${detection.label}-${index}`}
            tabIndex={0}
            role="listitem"
            aria-current={isSelected || undefined}
            aria-describedby={isFlagged ? `detection-review-${index}` : undefined}
            onClick={onSelectDetection ? () => onSelectDetection(index) : undefined}
            onMouseEnter={() => onHoverDetection?.(index)}
            onMouseLeave={() => onHoverDetection?.(null)}
            onFocus={() => onHoverDetection?.(index)}
            onBlur={() => onHoverDetection?.(null)}
          >
            <div className="detection-main">
              {isEditing && hasBox && (
                <label className="choice" onClick={(e) => e.stopPropagation()}>
                  <input
                    type="checkbox"
                    checked={isRedacted}
                    onChange={() => onToggleRedact?.(index)}
                    aria-label={`Redact detection #${index + 1}`}
                  />
                </label>
              )}
              <span className="detection-summary">
                #{index + 1} {labelInWords} {confText} {statusText}
                {timeSpan}
              </span>
              {hasWhitelist && typeof detection.similarity === "number" && (
                <span className="detection-similarity">Similarity {detection.similarity.toFixed(2)}</span>
              )}
              {/* Notes of a track the user unflagged stay, greyed, so the reason is still there to read. */}
              {baseNotes && (
                <small className={`detection-notes ${isFlagged ? "" : "is-muted"}`.trim()}>{baseNotes}</small>
              )}
              {extraNote && <small className="detection-notes">{extraNote}</small>}
            </div>
            {isSelected && renderDetectionActions && (
              // Its own clicks must not reach the row, which would deselect it.
              <div className="detection-main" onClick={(e) => e.stopPropagation()}>
                {renderDetectionActions(index)}
              </div>
            )}
            {isFlagged && (
              <span id={`detection-review-${index}`} role="status">
                <span className="row-review">
                  <WarningIcon aria-hidden /> Needs review
                </span>
              </span>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/** Keeps focus where it is when a button, checkbox or its label in the list is pressed (see `keepFocusOnPage`). */
function preventFocusOnControls(e: MouseEvent) {
  if ((e.target as HTMLElement).closest("button, input, label")) e.preventDefault();
}
