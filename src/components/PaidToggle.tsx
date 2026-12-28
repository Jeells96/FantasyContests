/**
 * For whoever is owed: a plain "Mark as paid" button, then "Paid ✓" with an
 * undo. Clearer than a bare checkbox, which read as something to tick for
 * yourself.
 */
export function PaidToggle({ paid, onChange }: { paid: boolean; onChange: (paid: boolean) => void }) {
  if (paid) {
    return (
      <span className="paid-toggle">
        <span className="paid-toggle__done">Paid ✓</span>
        <button type="button" className="paid-toggle__undo" onClick={() => onChange(false)}>
          Undo
        </button>
      </span>
    );
  }
  return (
    <button type="button" className="btn btn--sm paid-toggle__mark" onClick={() => onChange(true)}>
      Mark as paid
    </button>
  );
}
