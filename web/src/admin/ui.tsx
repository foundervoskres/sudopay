import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { writeClipboard } from "../clipboard";
import { Dialog, DialogBackdrop, DialogContent, DialogTitle } from "@ui-sdk/react/dialog";
import { Switch as UiSwitch, SwitchThumb } from "@ui-sdk/react/switch";
import { create } from "qrcode";
import { ApiError, type PageOf, type Reauth } from "./api";
import type { ADict, Lang } from "./i18n";
import { addressChunks } from "../format";
import { usd } from "./fmt";

// ---- i18n context -------------------------------------------------------------------

export interface I18n {
  t: ADict;
  lang: Lang;
  setLang: (l: Lang) => void;
}
export const I18nContext = createContext<I18n | null>(null);
export const useI18n = (): I18n => useContext(I18nContext)!;
export const useT = (): ADict => useI18n().t;

/** API error as a sentence in the owner's language (falls back to the server's English text). */
export function errText(err: unknown, t: ADict): string {
  if (err instanceof ApiError) {
    if (err.code === "amount_too_small") return t.err.amount_too_small(/\$[\d.]+/.exec(err.message)?.[0] ?? "");
    if (err.code === "r2_rejected") return t.backup.r2Rejected(err.message);
    const known = (t.err as Record<string, unknown>)[err.code];
    if (typeof known === "string") return known;
    return err.message;
  }
  return err instanceof Error ? err.message : String(err);
}

// ---- data hooks ----------------------------------------------------------------------

export interface Loaded<T> {
  data: T | null;
  error: unknown;
  loading: boolean;
  reload: () => Promise<void>;
  setData: (d: T) => void;
}

/** Loads on mount and when deps change; reload() after actions. */
export function useLoad<T>(fn: () => Promise<T>, deps: unknown[] = []): Loaded<T> {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(true);
  const seq = useRef(0);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const load = useCallback(fn, deps);
  const reload = useCallback(async () => {
    const n = ++seq.current;
    setLoading(true);
    try {
      const d = await load();
      if (n === seq.current) {
        setData(d);
        setError(null);
      }
    } catch (err) {
      if (n === seq.current) setError(err);
    } finally {
      if (n === seq.current) setLoading(false);
    }
  }, [load]);
  useEffect(() => {
    void reload();
  }, [reload]);
  return { data, error, loading, reload, setData };
}

/** Calls for the next page until there are `count` rows or no more of them. */
export async function readPages<T>(fetch: (before?: string) => Promise<PageOf<T>>, count = Infinity, from?: PageOf<T>): Promise<PageOf<T>> {
  let p: PageOf<T> = from ?? { data: [], next: null };
  do {
    const r = await fetch(p.next ?? undefined);
    p = { data: [...p.data, ...r.data], next: r.next };
  } while (p.next && p.data.length < count);
  return p;
}

export interface Paged<T> {
  /** null: the first page is on its way. */
  data: T[] | null;
  error: unknown;
  loading: boolean;
  hasMore: boolean;
  more: () => Promise<void>;
  /** Reads again as many rows as are on the screen. */
  reload: () => Promise<void>;
}

/** A long list: the first page on mount and when deps change, the next ones by <More>. */
export function usePages<T>(fetch: (before?: string) => Promise<PageOf<T>>, deps: unknown[] = []): Paged<T> {
  const [page, setPage] = useState<PageOf<T> | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(true);
  const seq = useRef(0);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const get = useCallback(fetch, deps);
  const read = useCallback(
    async (count: number, from?: PageOf<T>) => {
      const n = ++seq.current;
      setLoading(true);
      setError(null);
      try {
        const p = await readPages(get, count, from);
        if (n === seq.current) setPage(p);
      } catch (err) {
        if (n === seq.current) setError(err);
      } finally {
        if (n === seq.current) setLoading(false);
      }
    },
    [get],
  );
  useEffect(() => {
    setPage(null);
    void read(1);
  }, [read]);
  return {
    data: page?.data ?? null,
    error,
    loading,
    hasMore: !!page?.next,
    more: () => (page?.next ? read(page.data.length + 1, page) : Promise.resolve()),
    reload: () => read(page?.data.length || 1),
  };
}

/** A submit: busy flag and the error to show next to the form. */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const run = useCallback(async <T,>(fn: () => Promise<T>): Promise<T | undefined> => {
    setBusy(true);
    setError(null);
    try {
      return await fn();
    } catch (err) {
      setError(err);
      return undefined;
    } finally {
      setBusy(false);
    }
  }, []);
  return { busy, error, setError, run };
}

// ---- building blocks -------------------------------------------------------------------

export function Spinner() {
  return <span className="a-spin" aria-hidden="true" />;
}

export function Loading() {
  const t = useT();
  return (
    <div className="a-loading" aria-busy="true">
      <Spinner />
      <span>{t.loading}</span>
    </div>
  );
}

export function ErrorState({ error, retry }: { error: unknown; retry?: () => void }) {
  const t = useT();
  return (
    <div className="a-card a-empty">
      <p className="a-empty-title">{t.loadFailed}</p>
      <p className="a-muted">{errText(error, t)}</p>
      {retry && (
        <button type="button" className="a-btn" onClick={retry}>
          {t.retry}
        </button>
      )}
    </div>
  );
}

/** "Show more" under a long list; nothing when all of it is shown. */
export function More({ list, className = "a-btn" }: { list: Paged<unknown>; className?: string }) {
  const t = useT();
  return (
    <>
      {list.data && <FormError error={list.error} />}
      {list.hasMore && (
        <button type="button" className={className} onClick={() => void list.more()} disabled={list.loading}>
          {list.loading && <Spinner />}
          {t.inv.more}
        </button>
      )}
    </>
  );
}

/** The line under a table that is a page of its own: how many rows are shown, and more of them. */
export function TableFoot({ list }: { list: Paged<unknown> }) {
  const t = useT();
  return (
    <div className="a-row a-between a-table-foot">
      <span className="a-sec">{t.inv.shown(list.data?.length ?? 0)}</span>
      <More list={list} />
    </div>
  );
}

/** Loading / error / content for one useLoad or usePages. */
export function Async<T>({ load, children }: { load: Pick<Loaded<T>, "data" | "error" | "reload">; children: (d: T) => ReactNode }) {
  if (load.data !== null) return <>{children(load.data)}</>;
  if (load.error) return <ErrorState error={load.error} retry={() => void load.reload()} />;
  return <Loading />;
}

export function Empty({ title, text, children }: { title: string; text?: ReactNode; children?: ReactNode }) {
  return (
    <div className="a-empty">
      <p className="a-empty-title">{title}</p>
      {text && <p className="a-muted">{text}</p>}
      {children}
    </div>
  );
}

export function FormError({ error }: { error: unknown }) {
  const t = useT();
  if (!error) return null;
  return (
    <p className="a-form-error" role="alert">
      {errText(error, t)}
    </p>
  );
}

export function Card({ title, aside, children, id, className }: { title?: ReactNode; aside?: ReactNode; children: ReactNode; id?: string; className?: string }) {
  return (
    <section className={`a-card${className ? ` ${className}` : ""}`} id={id}>
      {(title || aside) && (
        <header className="a-card-head">
          {title && <h2 className="a-h2">{title}</h2>}
          {aside && <div className="a-card-aside">{aside}</div>}
        </header>
      )}
      {children}
    </section>
  );
}

export type Tone = "gray" | "blue" | "amber" | "green";

export function Badge({ tone = "gray", children }: { tone?: Tone; children: ReactNode }) {
  return <span className={`a-badge tone-${tone}`}>{children}</span>;
}

/** "What to do" block: amber dot in the title, what happened, what to do, buttons. `hot` = the main decision on the screen. */
export function Callout({
  title,
  what,
  todo,
  children,
  hot,
  progress,
}: {
  title?: ReactNode;
  what?: ReactNode;
  todo?: ReactNode;
  children?: ReactNode;
  hot?: boolean;
  /** 0..100: how much of the amount arrived (underpaid invoice). */
  progress?: number;
}) {
  const t = useT();
  return (
    <div className={`a-callout${hot ? " is-hot" : ""}`}>
      <div className="a-callout-text">
        {title && <p className="a-callout-title">{title}</p>}
        {what && (
          <p>
            <b>{t.whatHappened}</b> {what}
          </p>
        )}
        {todo && (
          <p>
            <b>{t.whatToDo}</b> {todo}
          </p>
        )}
      </div>
      {progress !== undefined && (
        <div className="a-progress" aria-hidden="true">
          <i style={{ width: `${progress}%` }} />
        </div>
      )}
      {children && <div className="a-callout-actions">{children}</div>}
    </div>
  );
}

/** "$3 747.66" with the cents small and gray. */
export function Money({ value, className = "a-num" }: { value: string | number; className?: string }) {
  const [whole, cents] = usd(value).split(".");
  return (
    <span className={className}>
      {whole}
      <span className="a-cents">.{cents}</span>
    </span>
  );
}

/** Outlined note next to a status badge: "late", "overpaid $2.10". */
export function Tag({ children }: { children: ReactNode }) {
  return <span className="a-badge is-tag">{children}</span>;
}

/** 8px status dot + text (sources, system status). */
export function Dot({ tone, children }: { tone: Tone; children?: ReactNode }) {
  return (
    <span className="a-dotted">
      <i className={`a-dot tone-${tone}`} aria-hidden="true" />
      {children}
    </span>
  );
}

export function Field({ label, hint, error, children, aside }: { label: ReactNode; hint?: ReactNode; error?: ReactNode; children: ReactNode; aside?: ReactNode }) {
  return (
    <label className="a-field">
      <span className="a-label">
        {label}
        {aside && <span className="a-label-aside">{aside}</span>}
      </span>
      {children}
      {error ? <span className="a-field-error">{error}</span> : hint ? <span className="a-hint">{hint}</span> : null}
    </label>
  );
}

export function Switch({ checked, onChange, disabled, label }: { checked: boolean; onChange: (v: boolean) => void; disabled?: boolean; label: string }) {
  return (
    <UiSwitch className="a-switch" checked={checked} onCheckedChange={(v: boolean) => onChange(v)} disabled={disabled} aria-label={label}>
      <SwitchThumb className="a-switch-thumb" />
    </UiSwitch>
  );
}

/** A setting row: text on the left, a switch on the right. */
export function ToggleRow({ title, sub, checked, onChange, disabled }: { title: string; sub?: ReactNode; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  return (
    <div className="a-toggle-row">
      <div className="a-toggle-text">
        <span className="a-strong">{title}</span>
        {sub && <span className="a-sub">{sub}</span>}
      </div>
      <Switch checked={checked} onChange={onChange} disabled={disabled} label={title} />
    </div>
  );
}

/** An option whose label is an icon is named by its hint. */
export function Segmented<V extends string>({ value, options, onChange, label }: { value: V; options: { value: V; label: ReactNode; hint?: string }[]; onChange: (v: V) => void; label: string }) {
  return (
    <div className="a-seg" role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <button key={o.value} type="button" role="radio" aria-checked={o.value === value} aria-label={o.hint} title={o.hint} className={o.value === value ? "is-on" : ""} onClick={() => onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

// ---- copy, addresses, commands -----------------------------------------------------------

export function CopyButton({ text, label, className = "a-btn sm" }: { text: string; label?: string; className?: string }) {
  const t = useT();
  const [done, setDone] = useState(false);
  useEffect(() => {
    if (!done) return;
    const id = setTimeout(() => setDone(false), 1800);
    return () => clearTimeout(id);
  }, [done]);
  return (
    <button
      type="button"
      className={`${className}${done ? " is-done" : ""}`}
      onClick={() => {
        void writeClipboard(text);
        setDone(true);
      }}
    >
      <span aria-live="polite">{done ? t.copied : (label ?? t.copy)}</span>
    </button>
  );
}

/** An address in groups of 4; the first and last group stand out (the "check the ends" key). */
export function Addr({ value, short = false }: { value: string; short?: boolean }) {
  if (short) {
    const c = addressChunks(value);
    if (c.length <= 4) return <span className="a-addr">{value}</span>;
    return (
      <span className="a-addr" title={value}>
        <span className="a-edge">{c[0]!.text}</span> <span className="a-mid">{c[1]!.text}</span> <span className="a-mid">…</span>{" "}
        <span className="a-mid">{c[c.length - 2]!.text}</span> <span className="a-edge">{c[c.length - 1]!.text}</span>
      </span>
    );
  }
  return (
    <span className="a-addr">
      {addressChunks(value).map((c, i) => (
        <span key={i} className={c.edge ? "a-edge" : "a-mid"}>
          {c.text}
        </span>
      ))}
    </span>
  );
}

/** "Check the start and the end: TQm8 … 41Lp". */
export function Ends({ value }: { value: string }) {
  const t = useT();
  if (value.length < 12) return null;
  return (
    <span className="a-hint">
      {t.checkEnds}{" "}
      <b className="a-mono">
        {value.slice(0, 4)} … {value.slice(-4)}
      </b>
    </span>
  );
}

export function Cmd({ cmd }: { cmd: string }) {
  const t = useT();
  return (
    <div className="a-cmd">
      <code>
        <span className="a-cmd-dollar">$ </span>
        {cmd}
      </code>
      <CopyButton text={cmd} label={t.copyCommand} className="a-btn sm on-dark" />
    </div>
  );
}

export function QrCode({ value, size = 168, label }: { value: string; size?: number; label: string }) {
  const { path, n } = useMemo(() => {
    const qr = create(value, { errorCorrectionLevel: "M" });
    const n = qr.modules.size;
    let d = "";
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (qr.modules.get(y, x)) d += `M${x} ${y}h1v1h-1z`;
    return { path: d, n };
  }, [value]);
  return (
    <div className="a-qr" style={{ width: size + 24, height: size + 24 }}>
      <svg viewBox={`0 0 ${n} ${n}`} width={size} height={size} role="img" aria-label={label} shapeRendering="crispEdges">
        <path d={path} fill="#0E1116" />
      </svg>
    </div>
  );
}

// ---- modal ------------------------------------------------------------------------------

export function Modal({ open, onClose, title, children, footer, wide }: { open: boolean; onClose: () => void; title: ReactNode; children: ReactNode; footer?: ReactNode; wide?: boolean }) {
  const t = useT();
  return (
    <Dialog open={open} onOpenChange={(o: boolean) => !o && onClose()}>
      <DialogBackdrop className="a-scrim" />
      <DialogContent className={`a-modal${wide ? " is-wide" : ""}`}>
        <header className="a-modal-head">
          <DialogTitle className="a-h2">{title}</DialogTitle>
          <button type="button" className="a-icon-btn" onClick={onClose} aria-label={t.close}>
            <svg width={16} height={16} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.2} strokeLinecap="round" aria-hidden="true">
              <path d="M6 6l12 12M18 6 6 18" />
            </svg>
          </button>
        </header>
        <div className="a-modal-body">{children}</div>
        {footer && <footer className="a-modal-foot">{footer}</footer>}
      </DialogContent>
    </Dialog>
  );
}

/** Password, or the 2FA code when 2FA is on: what dangerous actions ask for. */
export function ReauthField({ twoFa, value, onChange }: { twoFa: boolean; value: Reauth; onChange: (r: Reauth) => void }) {
  const t = useT();
  return twoFa ? (
    <Field label={t.reauth.code} hint={t.reauth.codeHint}>
      <input
        className="a-input a-mono a-otp"
        inputMode="numeric"
        autoComplete="one-time-code"
        maxLength={7}
        value={value.code ?? ""}
        onChange={(e) => onChange({ code: e.target.value.replace(/[^\d]/g, "").slice(0, 6) })}
        required
      />
    </Field>
  ) : (
    <Field label={t.reauth.password} hint={t.reauth.passwordHint}>
      <input className="a-input" type="password" autoComplete="current-password" value={value.password ?? ""} onChange={(e) => onChange({ password: e.target.value })} required />
    </Field>
  );
}

export const reauthFilled = (r: Reauth, twoFa: boolean) => (twoFa ? (r.code ?? "").length === 6 : (r.password ?? "").length > 0);

/** Confirm with the password or 2FA code, then run the action. */
export function ReauthModal({
  open,
  onClose,
  title,
  text,
  confirmLabel,
  twoFa,
  onConfirm,
}: {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  text?: ReactNode;
  confirmLabel: string;
  twoFa: boolean;
  onConfirm: (r: Reauth) => Promise<unknown>;
}) {
  const t = useT();
  const [r, setR] = useState<Reauth>({});
  const act = useAction();
  useEffect(() => {
    if (open) {
      setR({});
      act.setError(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  return (
    <Modal open={open} onClose={onClose} title={title}>
      <form
        className="a-stack"
        onSubmit={(e) => {
          e.preventDefault();
          void act.run(() => onConfirm(r));
        }}
      >
        {text && <div className="a-text">{text}</div>}
        <p className="a-muted">{t.reauth.confirmItsYou}</p>
        <ReauthField twoFa={twoFa} value={r} onChange={setR} />
        <FormError error={act.error} />
        <div className="a-row a-end">
          <button type="button" className="a-btn" onClick={onClose}>
            {t.cancel}
          </button>
          <button type="submit" className="a-btn primary" disabled={act.busy || !reauthFilled(r, twoFa)}>
            {act.busy && <Spinner />}
            {confirmLabel}
          </button>
        </div>
      </form>
    </Modal>
  );
}

/** Plain yes/no confirmation for actions that need no password. */
export function ConfirmModal({ open, onClose, title, text, confirmLabel, onConfirm }: { open: boolean; onClose: () => void; title: ReactNode; text: ReactNode; confirmLabel: string; onConfirm: () => Promise<unknown> }) {
  const t = useT();
  const act = useAction();
  useEffect(() => {
    if (open) act.setError(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  return (
    <Modal open={open} onClose={onClose} title={title}>
      <div className="a-stack">
        <div className="a-text">{text}</div>
        <FormError error={act.error} />
        <div className="a-row a-end">
          <button type="button" className="a-btn" onClick={onClose}>
            {t.cancel}
          </button>
          <button type="button" className="a-btn primary" disabled={act.busy} onClick={() => void act.run(onConfirm)}>
            {act.busy && <Spinner />}
            {confirmLabel}
          </button>
        </div>
      </div>
    </Modal>
  );
}

export function ExtLink({ href, children, className }: { href: string; children: ReactNode; className?: string }) {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className={className ?? "a-link"}>
      {children}
      <span aria-hidden="true"> ↗</span>
    </a>
  );
}
