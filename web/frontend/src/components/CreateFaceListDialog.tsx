import { FormEvent, useState } from "react";
import { createFaceList } from "../api";
import { FaceListItem } from "../types";
import { Dialog } from "./ui/Dialog";
import { WhitelistUploader } from "./WhitelistUploader";

export interface CreateFaceListDialogProps {
  onCreated: (list: FaceListItem) => void;
  onClose: () => void;
}

/**
 * Modal dialog for creating a new saved face allow list. Mounted conditionally so closing resets form state.
 */
export function CreateFaceListDialog({ onCreated, onClose }: CreateFaceListDialogProps) {
  const [name, setName] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleClose = () => {
    if (!saving) onClose();
  };

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    const trimmed = name.trim();
    if (!trimmed || files.length === 0 || saving) return;

    setSaving(true);
    setError(null);
    try {
      const result = await createFaceList(trimmed, files);
      onCreated(result.list);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create allow list");
      setSaving(false);
    }
  };

  return (
    <Dialog
      open={true}
      title="Create an allow list"
      titleId="create-face-list-title"
      className="create-face-list-dialog"
      onClose={handleClose}
    >
      <form className="create-face-list-form" aria-label="Create allow list" onSubmit={(e) => void handleSubmit(e)}>
        <div className="batch-name-group">
          <label htmlFor="new-face-list-name" className="mini-label">
            Name
          </label>
          <input
            id="new-face-list-name"
            type="text"
            className="text-input space-above-1"
            maxLength={100}
            placeholder="e.g. VIP Team, Family"
            aria-label="Name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            disabled={saving}
            required
          />
        </div>

        <WhitelistUploader files={files} onChange={setFiles} showSavedSelector={false} showSaveAsList={false} />

        {error && <p className="field-error saved-face-lists-error">{error}</p>}

        <div className="dialog-actions">
          <button type="button" className="secondary-button" onClick={handleClose} disabled={saving}>
            Cancel
          </button>
          <button type="submit" className="primary-button" disabled={!name.trim() || files.length === 0 || saving}>
            {saving ? "Saving…" : "Save list"}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
