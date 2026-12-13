import { useEffect, useState, type ReactNode } from "react";
import { api, type NetworkId, type Networks, type Reauth, type Source, type SourceCheck, type SourcePing, type SourcesOf } from "../api";
import { ago, coinOf, NETWORK_ORDER } from "../fmt";
import { NetLabel } from "../NetworkMode";
import { IcChevron } from "../icons";
import { useSession } from "../session";
import { Async, Badge, Card, Dot, Field, FormError, Modal, ReauthField, reauthFilled, ReauthModal, Spinner, Switch, useAction, useI18n, useLoad, useT, type Tone } from "../ui";

const STALE_MS = 15 * 60_000;
type Pings = Partial<Record<NetworkId, Record<string, SourcePing>>>;

/** Where each network is read from: the state, the day's requests, the order, the owner's own sources. */
export function SourcesCard({ nets, gaps }: { nets: Networks; gaps: ReactNode }) {
  const { t } = useI18n();
  const load = useLoad(() => api.sources(), []);
  const ping = useLoad(() => api.pingSources(), []);
  useEffect(() => {
    if (load.data && window.location.hash === "#sources") document.getElementById("sources")?.scrollIntoView();
  }, [load.data]);
  return (
    <Card id="sources" title={t.src.title} className="a-sources" aside={<span className="a-hint">{nets.testnet ? t.health.modeTestnet : t.health.modeMainnet}</span>}>
      <p className="a-text a-sec">{t.src.how}</p>
      <Async load={load}>
        {(d) => (
          <div>
            {NETWORK_ORDER.map((id) => {
              const of = d.networks.find((n) => n.network === id);
              return of ? (
                <NetworkSources
                  key={id}
                  of={of}
                  nets={nets}
                  pings={(ping.data?.networks as Pings | undefined)?.[id]}
                  since={d.counting_since}
                  onChanged={() => {
                    void load.reload();
                    void ping.reload();
                  }}
                />
              ) : null;
            })}
          </div>
        )}
      </Async>
      {gaps}
      <p className="a-hint">{t.nets.privacy}</p>
    </Card>
  );
}

function NetworkSources({ of, nets, pings, since, onChanged }: { of: SourcesOf; nets: Networks; pings?: Record<string, SourcePing>; since: number; onChanged: () => void }) {
  const t = useT();
  const s = useSession();
  const [draft, setDraft] = useState(of.sources);
  const [modal, setModal] = useState<"add" | "save" | "reset" | null>(null);
  // A saved list replaces the draft; a change in another network leaves this one's draft alone.
  const saved = of.sources.map((x) => `${x.name} ${x.on}`).join();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => setDraft(of.sources), [saved]);
  const changed = JSON.stringify(draft.map((x) => [x.name, x.on])) !== JSON.stringify(of.sources.map((x) => [x.name, x.on]));
  const on = draft.filter((x) => x.on);
  // Same rules as on the server: a second source confirms each payment, and TRON needs one that sends.
  const problem = on.length < of.min_on ? t.src.tooFew(of.min_on) : of.network === "usdt_trc20" && !on.some((x) => x.sends) ? t.err.no_sending_source : null;

  const move = (i: number, by: number) => {
    const next = [...draft];
    next.splice(i + by, 0, ...next.splice(i, 1));
    setDraft(next);
  };
  const save = async (r: Reauth) => {
    await api.saveSources(of.network, { ...r, sources: draft.map(({ name, on }) => ({ name, on })) });
    setModal(null);
    onChanged();
  };
  const reset = async (r: Reauth) => {
    await api.saveSources(of.network, { ...r, reset: true });
    setModal(null);
    onChanged();
  };

  return (
    <details className="a-details a-src-net">
      <summary>
        <NetLabel id={of.network} />
        <NetState of={of} nets={nets} pings={pings} />
        <span className="a-src-open">
          <IcChevron />
        </span>
      </summary>
      <div className="a-src-list">
        <div className="a-src a-th">
          <span>{t.col.place}</span>
          <span>{t.col.source}</span>
          <span>{t.col.status}</span>
          <span>{t.col.requests(Math.min(24 * 60, Math.max(1, Math.floor((Date.now() - since) / 60_000))))}</span>
          <span className="a-src-act">{t.col.on}</span>
        </div>
        {draft.map((x, i) => (
          <div key={x.name} className={`a-src${x.on ? "" : " is-off"}`}>
            <span className="a-src-move">
              <button type="button" className="a-icon-btn" disabled={i === 0} onClick={() => move(i, -1)} aria-label={t.src.up(x.name)}>
                ↑
              </button>
              <button type="button" className="a-icon-btn" disabled={i === draft.length - 1} onClick={() => move(i, 1)} aria-label={t.src.down(x.name)}>
                ↓
              </button>
            </span>
            <span className="a-src-name">
              <span className="a-strong">
                {x.name} {x.custom && <Badge tone="blue">{t.src.own}</Badge>}
              </span>
              <span className="a-sub">
                {[
                  x.address !== x.name && x.address,
                  x.key && `${t.src.key} ${x.key}`,
                  of.network.startsWith("usdt") && (x.history_days === null ? t.src.historyAll : t.src.history(x.history_days)),
                  x.sends === false && t.src.readsOnly,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </span>
            </span>
            <span className="a-src-state">
              <SourceState x={x} main={x.name === on[0]?.name} ping={pings?.[x.name]} />
            </span>
            <span className="a-src-use">
              <span className="a-num">{t.src.requests(x.requests)}</span>
              <span className={x.errors ? "a-sub a-amb" : "a-sub"}>{x.errors ? `${t.src.errors(x.errors)}${x.last_error ? `, ${t.src.lastError(x.last_error.what)} ${ago(x.last_error.at, t)}` : ""}` : t.src.noErrors}</span>
            </span>
            <span className="a-src-act">
              {x.custom && (
                <button type="button" className="a-link-btn" onClick={() => setDraft(draft.filter((d) => d.name !== x.name))} aria-label={t.src.removeOne(x.name)}>
                  {t.src.remove}
                </button>
              )}
              <Switch checked={x.on} label={x.name} onChange={(v) => setDraft(draft.map((d) => (d.name === x.name ? { ...d, on: v } : d)))} />
            </span>
          </div>
        ))}
      </div>
      {problem && <p className="a-form-error">{problem}</p>}
      <div className="a-row a-wrap a-gap-sm a-src-foot">
        {changed ? (
          <>
            <button type="button" className="a-btn primary sm" disabled={!!problem} onClick={() => setModal("save")}>
              {t.save}
            </button>
            <button type="button" className="a-btn sm" onClick={() => setDraft(of.sources)}>
              {t.cancel}
            </button>
          </>
        ) : (
          <>
            <button type="button" className="a-btn sm" onClick={() => setModal("add")}>
              {t.src.add}
            </button>
            {of.changed && (
              <button type="button" className="a-btn sm" onClick={() => setModal("reset")}>
                {t.src.reset}
              </button>
            )}
            <span className="a-hint">{Date.now() - since < 86_400_000 ? t.src.since(ago(since, t)) : t.src.day}</span>
          </>
        )}
      </div>
      {modal === "add" && <AddSource network={of.network} onClose={() => setModal(null)} onAdded={onChanged} />}
      <ReauthModal open={modal === "save"} onClose={() => setModal(null)} title={t.src.saveTitle(coinOf(of.network))} confirmLabel={t.save} twoFa={s.twoFa} onConfirm={save} />
      <ReauthModal open={modal === "reset"} onClose={() => setModal(null)} title={t.src.resetTitle(coinOf(of.network))} text={t.src.resetText} confirmLabel={t.src.reset} twoFa={s.twoFa} onConfirm={reset} />
    </details>
  );
}

/** The network in one line: can it take payments, and how many sources answer. */
function NetState({ of, nets, pings }: { of: SourcesOf; nets: Networks; pings?: Record<string, SourcePing> }) {
  const { t } = useI18n();
  const readAt = nets.read[of.network]?.updated_at;
  if (!nets.enabled.includes(of.network)) return <Dot tone="gray">{t.src.netOff}</Dot>;
  if (!nets.available.find((n) => n.id === of.network)?.ready) return <Dot tone="amber">{t.health.notReady}</Dot>;
  if (readAt && Date.now() - readAt > STALE_MS) return <Dot tone="amber">{t.health.noAnswer(ago(readAt, t))}</Dot>;
  const on = of.sources.filter((x) => x.on);
  const good = pings ? on.filter((x) => pings[x.name]?.ok && !pings[x.name]!.behind).length : null;
  return (
    <Dot tone={good !== null && good < on.length ? "amber" : "green"}>
      {t.health.ready}
      {good !== null && <span className="a-sec"> · {t.src.answer(good, on.length)}</span>}
    </Dot>
  );
}

function SourceState({ x, main, ping }: { x: Source; main: boolean; ping?: SourcePing }) {
  const t = useT();
  if (!x.on) return <Dot tone="gray">{t.src.off}</Dot>;
  if (!ping) return <Dot tone="gray">{t.src.asking}</Dot>;
  const [tone, text]: [Tone, string] = !ping.ok ? ["amber", t.src.silent] : ping.behind ? ["amber", t.src.behind] : ["green", main ? t.src.main : t.src.backup];
  return (
    <>
      <Dot tone={tone}>{text}</Dot>
      {ping.ok && <span className="a-sub">{t.src.took((ping.ms / 1000).toFixed(1))}</span>}
    </>
  );
}

function AddSource({ network, onClose, onAdded }: { network: NetworkId; onClose: () => void; onAdded: () => void }) {
  const t = useT();
  const s = useSession();
  const [url, setUrl] = useState("");
  const [key, setKey] = useState("");
  const [first, setFirst] = useState(true);
  const [r, setR] = useState<Reauth>({});
  const [result, setResult] = useState<{ ok: boolean; checks: SourceCheck[] } | null>(null);
  const act = useAction();
  const body = { network, url: url.trim(), ...(key.trim() ? { key: key.trim() } : {}) };
  const edit = (set: (v: string) => void) => (e: { target: { value: string } }) => {
    set(e.target.value);
    setResult(null);
    act.setError(null);
  };
  const submit = async () => {
    if (!result?.ok) {
      const c = await act.run(() => api.checkSource(body));
      if (c) setResult(c);
      return;
    }
    const added = await act.run(() => api.addSource({ ...body, ...r, first }));
    if (!added) return;
    onClose();
    onAdded();
  };
  const help = t.src.help[network];
  return (
    <Modal open onClose={onClose} title={t.src.addTitle(coinOf(network))}>
      <form
        className="a-stack"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <Field label={t.src.url} hint={help}>
          <input className="a-input a-mono" value={url} onChange={edit(setUrl)} placeholder={PLACEHOLDER[network]} spellCheck={false} autoComplete="off" disabled={act.busy} required />
        </Field>
        {/trongrid\.io|nownodes\.io/.test(url) && (
          <Field label={t.src.apiKey}>
            <input className="a-input a-mono" value={key} onChange={edit(setKey)} spellCheck={false} autoComplete="off" disabled={act.busy} />
          </Field>
        )}
        {result && (
          <div className="a-inset a-stack-sm" role="status">
            {result.checks.map((c) => (
              <Dot key={c.id} tone={c.state === "ok" ? "green" : "amber"}>
                {c.state === "fail" ? t.src.fail[c.id] : c.state === "warn" ? t.src.warn(c.id, c.days) : t.src.ok[c.id]}
              </Dot>
            ))}
          </div>
        )}
        {result?.ok && (
          <>
            <div className="a-row a-between">
              <span className="a-text">{t.src.first}</span>
              <Switch checked={first} onChange={setFirst} label={t.src.first} />
            </div>
            <ReauthField twoFa={s.twoFa} value={r} onChange={setR} />
          </>
        )}
        {act.busy && <p className="a-hint">{t.src.checking}</p>}
        <FormError error={act.error} />
        <div className="a-row a-end">
          <button type="button" className="a-btn" onClick={onClose}>
            {t.cancel}
          </button>
          <button type="submit" className="a-btn primary" disabled={act.busy || !url.trim() || (!!result?.ok && !reauthFilled(r, s.twoFa))}>
            {act.busy && <Spinner />}
            {result?.ok ? t.src.addDo : t.src.check}
          </button>
        </div>
      </form>
    </Modal>
  );
}

const PLACEHOLDER: Record<NetworkId, string> = {
  usdt_trc20: "https://api.trongrid.io",
  usdt_bep20: "https://bsc-mainnet.infura.io/v3/…",
  btc: "https://mempool.space/api",
  ltc: "https://litecoinspace.org/api",
};
