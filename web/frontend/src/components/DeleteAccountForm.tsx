import { FormEvent, useState } from "react";
import { deleteAccount } from "../auth";
import { useOptionalAuth } from "../context/AuthContext";
import { MessageHandler } from "../types";

export function DeleteAccountForm({ onMessage }: { onMessage?: MessageHandler }) {
  const auth = useOptionalAuth();
  const user = auth?.user ?? null;
  const [confirmUsername, setConfirmUsername] = useState("");
  const [password, setPassword] = useState("");
  const [deleting, setDeleting] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (user?.username && confirmUsername.trim().toLowerCase() !== user.username.toLowerCase()) {
      onMessage?.("Username does not match your account", { variant: "error" });
      return;
    }
    setDeleting(true);
    try {
      await deleteAccount(password, confirmUsername);
      await auth?.signOut().catch(() => undefined);
    } catch (error) {
      onMessage?.(error instanceof Error ? error.message : "Could not delete account", { variant: "error" });
    } finally {
      setDeleting(false);
    }
  }

  return (
    <form className="saved-face-lists-form" aria-label="Delete account" onSubmit={submit}>
      <h3 className="saved-face-lists-form-title">Delete account</h3>
      <p className="muted-copy">
        Permanently delete your account, all batches, results, and saved allow lists. This cannot be undone.
      </p>
      <div className="batch-name-group">
        <label htmlFor="delete-account-username" className="mini-label">
          Confirm your username
        </label>
        <input
          id="delete-account-username"
          type="text"
          className="text-input space-above-1"
          placeholder={user?.username ?? "your-username"}
          value={confirmUsername}
          onChange={(e) => setConfirmUsername(e.target.value)}
          disabled={deleting}
          required
        />
      </div>
      <div className="batch-name-group">
        <label htmlFor="delete-account-password" className="mini-label">
          Current password
        </label>
        <input
          id="delete-account-password"
          type="password"
          className="text-input space-above-1"
          autoComplete="current-password"
          minLength={8}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          disabled={deleting}
          required
        />
      </div>
      <button type="submit" className="danger-button saved-face-lists-submit" disabled={deleting}>
        {deleting ? "Deleting…" : "Delete account"}
      </button>
    </form>
  );
}
