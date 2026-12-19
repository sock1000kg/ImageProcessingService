/**
 * Account settings page hosting password management and permanent account deletion.
 */
import { ChangePasswordForm } from "../components/ChangePasswordForm";
import { DeleteAccountForm } from "../components/DeleteAccountForm";
import { MessageHandler } from "../types";

export interface SettingsPageProps {
  onMessage?: MessageHandler;
}

export function SettingsPage({ onMessage }: SettingsPageProps) {
  return (
    <section className="dashboard">
      <ChangePasswordForm onMessage={onMessage} />
      <DeleteAccountForm onMessage={onMessage} />
    </section>
  );
}
