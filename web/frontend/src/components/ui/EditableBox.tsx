/**
 * A drawn box the user can move and resize with CVAT-style handles.
 */
import { useRef, useState } from "react";
import { TrashIcon } from "@phosphor-icons/react";
import { MIN_DRAWN_BOX_PX } from "../../video-tracks";
import { adjustBox, boxToPercent, type BoxHandle } from "./ImageStage";

const HANDLES: BoxHandle[] = ["n", "s", "e", "w", "ne", "nw", "se", "sw"];

export interface EditableBoxProps {
  /** The box in natural image/video pixels, used as the drag origin. */
  box: [number, number, number, number];
  /** The image or video's pixel dimensions, used to position the box and scale pointer deltas. */
  naturalSize: { width: number; height: number };
  /** Text shown in the box tag (for example `+2`). */
  label: string;
  /** "unredact" draws it in the Unredact box colour; default is the redacted style. */
  variant?: "redact" | "unredact";
  /** Accessible name for the box group, so tests and assistive tech can find the box being edited. */
  ariaLabel: string;
  /** Called once when a move or resize ends, with the box in natural pixels. */
  onChange: (box: [number, number, number, number]) => void;
  /** When given, a delete button is rendered and this removes the box. */
  onDelete?: () => void;
  /** Accessible name for the delete button. */
  deleteLabel?: string;
}

/** A pointer drag in progress, with the values captured on pointer-down so every move is relative to the start. */
interface DragSession {
  handle: BoxHandle;
  startX: number;
  startY: number;
  startBox: [number, number, number, number];
  scaleX: number;
  scaleY: number;
}

/**
 * Renders one drawn box with eight resize handles and drag-to-move.
 *
 * Why the draft lives in this component's own state: while dragging, only the box being edited re-renders,
 * not the whole viewer with its track list and overlay, which is the lag the user reported. The parent is
 * told once, on pointer-up, so a drag does not write a keyframe on every pointer move.
 */
export function EditableBox({
  box,
  naturalSize,
  label,
  variant,
  ariaLabel,
  onChange,
  onDelete,
  deleteLabel,
}: EditableBoxProps) {
  const [draft, setDraft] = useState<[number, number, number, number] | null>(null);
  const dragRef = useRef<DragSession | null>(null);
  const shown = draft ?? box;
  const { left, top, width, height } = boxToPercent(shown, naturalSize.width, naturalSize.height);

  /** Remembers the drag start and the natural-pixels-per-screen-pixel scale, then captures the pointer. */
  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    if ((e.target as HTMLElement).closest(".delete-item-button")) return;
    e.stopPropagation();

    const parentRect = e.currentTarget.parentElement?.getBoundingClientRect();
    const scaleX = parentRect && parentRect.width > 0 ? naturalSize.width / parentRect.width : 1;
    const scaleY = parentRect && parentRect.height > 0 ? naturalSize.height / parentRect.height : 1;
    const handle = ((e.target as HTMLElement).dataset.handle ?? "move") as BoxHandle;

    dragRef.current = {
      handle,
      startX: e.clientX,
      startY: e.clientY,
      startBox: box,
      scaleX,
      scaleY,
    };
    setDraft(box);
    e.currentTarget.setPointerCapture?.(e.pointerId);
  };

  /** Renders the draft box for the current pointer position without telling the parent. */
  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag) return;
    const next = adjustBox(
      drag.startBox,
      drag.handle,
      (e.clientX - drag.startX) * drag.scaleX,
      (e.clientY - drag.startY) * drag.scaleY,
      naturalSize,
      MIN_DRAWN_BOX_PX,
    );
    setDraft(next);
  };

  /** Ends the drag and reports the final box once, only if the pointer actually changed it. */
  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag) return;
    const next = adjustBox(
      drag.startBox,
      drag.handle,
      (e.clientX - drag.startX) * drag.scaleX,
      (e.clientY - drag.startY) * drag.scaleY,
      naturalSize,
      MIN_DRAWN_BOX_PX,
    );
    dragRef.current = null;
    setDraft(null);
    if (next.some((value, index) => value !== box[index])) {
      onChange(next);
    }
  };

  return (
    <div
      className={`detection-box ${variant === "unredact" ? "detection-box-unredact" : "detection-box-redacted"} is-highlighted editable-box`}
      style={{ left: `${left}%`, top: `${top}%`, width: `${width}%`, height: `${height}%` }}
      role="group"
      aria-label={ariaLabel}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
    >
      <span className="detection-box-label">{label}</span>
      {HANDLES.map((handle) => (
        <span key={handle} className="box-handle" data-handle={handle} aria-hidden />
      ))}
      {onDelete && (
        <button
          type="button"
          className="delete-item-button"
          onClick={(e) => {
            e.stopPropagation();
            onDelete();
          }}
          aria-label={deleteLabel}
        >
          <TrashIcon aria-hidden />
        </button>
      )}
    </div>
  );
}
