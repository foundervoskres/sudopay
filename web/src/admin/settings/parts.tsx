import { useEffect, useState, type ReactNode } from "react";
import { Spinner, useT } from "../ui";

// What every settings page is built from: "label and note on the left, field on the right" rows, and one Save per block, on the left.

export function SetRow({ label, hint, error, htmlFor, children }: { label: string; hint: string; error?: string | null; htmlFor?: string; children: ReactNode }) {
  return (
    <div className="a-set-row">
      <div>
        <label className="a-set-label" htmlFor={htmlFor}>
          {label}
        </label>
        <p className="a-sub">{hint}</p>
      </div>
      <div className="a-set-control">
        {children}
        {error && <span className="a-field-error">{error}</span>}
      </div>
    </div>
  );
}

/** "Saved" for a moment after the button. */
export function useSaved(): [boolean, () => void] {
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    if (!saved) return;
    const id = setTimeout(() => setSaved(false), 2500);
    return () => clearTimeout(id);
  }, [saved]);
  return [saved, () => setSaved(true)];
}

export function SaveRow({ busy, saved, disabled, hint }: { busy: boolean; saved: boolean; disabled?: boolean; hint?: string }) {
  const t = useT();
  return (
    <div className="a-row a-wrap a-set-save">
      <button type="submit" className="a-btn primary" disabled={busy || disabled}>
        {busy && <Spinner />}
        {t.save}
      </button>
      {saved ? <span className="a-grn">{t.saved}</span> : hint && <span className="a-hint">{hint}</span>}
    </div>
  );
}
