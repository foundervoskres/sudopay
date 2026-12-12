import { useState } from "react";
import { Field, FormError, Spinner, useT } from "./ui";

// ---- twelve words: shown and asked back (recovery words, a new wallet) ---------------------

export function WordGrid({ words }: { words: string[] }) {
  return (
    <ol className="a-words">
      {words.map((w, i) => (
        <li key={i} className="a-word">
          <span className="a-word-n">{i + 1}</span>
          <span className="a-word-w">{w}</span>
        </li>
      ))}
    </ol>
  );
}

/** Three words back, by position: the same check for the recovery words and a new wallet. */
export function WordCheck({ positions, onSubmit, busy, error, submitLabel }: { positions: number[]; onSubmit: (answers: Record<string, string>) => void; busy?: boolean; error?: unknown; submitLabel: string }) {
  const t = useT();
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const filled = positions.every((p) => (answers[p] ?? "").trim());
  return (
    <form
      className="a-stack"
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit(answers);
      }}
    >
      <p className="a-text">{t.wallet.enterWords(positions.map((p) => `№${p}`).join(", "))}</p>
      <div className="a-word-inputs">
        {positions.map((p, i) => (
          <Field key={p} label={t.wallet.wordN(p)}>
            <input
              className="a-input a-mono"
              autoComplete="off"
              autoCapitalize="off"
              spellCheck={false}
              autoFocus={i === 0}
              value={answers[p] ?? ""}
              onChange={(e) => setAnswers({ ...answers, [p]: e.target.value.toLowerCase() })}
            />
          </Field>
        ))}
      </div>
      <FormError error={error} />
      <div className="a-row a-end">
        <button type="submit" className="a-btn primary" disabled={busy || !filled}>
          {busy && <Spinner />}
          {submitLabel}
        </button>
      </div>
    </form>
  );
}
