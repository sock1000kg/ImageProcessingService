/**
 * The job-level "Reviewed" tick next to Edit redaction, shown while a job has flags.
 *
 * Why a checkbox: it hides the job's Needs review badge and unticking brings it back, so the user can undo it any time.
 */
export function ReviewedCheckbox({ checked, onChange }: { checked: boolean; onChange: (checked: boolean) => void }) {
  return (
    <label className="reviewed-check">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      Reviewed
    </label>
  );
}
