import { useEffect, useState } from "react";
import { api, type NetworkId, type Networks, type RulesResponse } from "../api";
import { ago, assetNet, NETWORK_ORDER, TOKEN_NETS } from "../fmt";
import { Link } from "../router";
import { useSession } from "../session";
import { Addr, Async, Badge, Card, FormError, How, Loading, Modal, Spinner, ToggleRow, useAction, useLoad, useT } from "../ui";
import { NetIcon } from "../../NetIcon";
import { ModeSwitch, NetLabel, useNetSub } from "../NetworkMode";
import { TestnetCoins } from "../TestnetCoins";
import { dec } from "../../format";

export function NetworksSettings() {
  const load = useLoad(() => Promise.all([api.networks(), api.rules()]), []);
  return (
    <Async load={load}>
      {([nets, rules]) => (
        <div className="a-col">
          <NetworksBody nets={nets} rules={rules} reload={() => void load.reload()} />
        </div>
      )}
    </Async>
  );
}

function NetworksBody({ nets, rules, reload }: { nets: Networks; rules: RulesResponse; reload: () => void }) {
  const t = useT();
  const s = useSession();
  const act = useAction();
  const netSub = useNetSub();
  const [pending, setPending] = useState<string | null>(null);
  const [asking, setAsking] = useState<"live" | "test" | null>(null);

  const toggle = async (id: NetworkId, on: boolean) => {
    setPending(id);
    const enabled = on ? [...nets.enabled, id] : nets.enabled.filter((n) => n !== id);
    const ok = await act.run(() => api.saveNetworks({ enabled: NETWORK_ORDER.filter((n) => enabled.includes(n)) }));
    setPending(null);
    if (ok) {
      reload();
      s.refresh();
    }
  };
  const setTestnet = async (on: boolean) => {
    setPending("testnet");
    const ok = await act.run(() => api.saveNetworks({ testnet: on }));
    setPending(null);
    setAsking(null);
    if (ok) {
      reload();
      s.refresh();
    }
  };

  const sub = (id: NetworkId, ready: boolean, released: boolean) => {
    const base = netSub(id, nets.testnet);
    if (!released || !nets.enabled.includes(id) || ready) return base;
    return id === "btc" || id === "ltc" ? t.nets.needXpub : t.nets.needAddress;
  };

  return (
    <>
      <How>{t.nets.how}</How>
      <Card title={t.nets.accept}>
        <ModeSwitch testnet={nets.testnet} disabled={pending !== null} onChange={(v) => setAsking(v ? "test" : "live")} />
        <div className="a-toggles">
          {NETWORK_ORDER.map((id) => {
            const n = nets.available.find((x) => x.id === id);
            if (!n) return null;
            const on = nets.enabled.includes(id);
            return (
              <ToggleRow
                key={id}
                icon={<NetIcon id={id} />}
                title={t.nets.title[id]}
                sub={sub(id, n.ready, n.released)}
                checked={on}
                disabled={pending !== null}
                off={n.released ? undefined : t.nets.notInTest}
                onChange={(v) => void toggle(id, v)}
                extra={
                  on && n.released && !n.ready ? (
                    <Link to="/admin/settings/wallet" className="a-link a-amb">
                      {id === "btc" || id === "ltc" ? t.nets.addXpub : t.nets.addAddress}
                    </Link>
                  ) : null
                }
              />
            );
          })}
        </div>
        {pending && (
          <span className="a-hint">
            <Spinner /> {t.saving}
          </span>
        )}
        <FormError error={act.error} />
      </Card>

      {asking && <ModeModal to={asking} enabled={nets.enabled} busy={pending !== null} error={act.error} onClose={() => setAsking(null)} onConfirm={() => void setTestnet(asking === "test")} />}

      <TestnetCoins nets={nets} />

      <ConfirmationsCard rules={rules} enabled={nets.enabled} onSaved={reload} />

      <details className="a-details">
        <summary>{t.nets.advanced}</summary>
        <Card title={t.nets.rates} aside={<span className="a-hint">{t.nets.ratesHint}</span>}>
          {nets.rates.length ? (
            <div className="a-kvs">
              {nets.rates.map((r) => (
                <div key={r.asset} className="a-kv">
                  <span className="a-kv-k">
                    <NetLabel id={assetNet(r.asset)}>{r.asset}</NetLabel>
                  </span>
                  <span className="a-kv-v a-row a-wrap a-gap-sm">
                    <span className="a-num">${dec.norm(r.usd)}</span>
                    <span className="a-sec">
                      {Object.entries(r.sources)
                        .map(([k, v]) => `${k} ${v}`)
                        .join(" · ")}
                    </span>
                    <span className="a-sec">{ago(r.updated_at, t)}</span>
                  </span>
                </div>
              ))}
            </div>
          ) : (
            <p className="a-muted">{t.health.noRates}</p>
          )}
          <p className="a-hint">{t.nets.privacy}</p>
        </Card>
      </details>
    </>
  );
}

/** Changing the mode decides whether real payments are taken, so it asks first. */
function ModeModal({ to, enabled, busy, error, onClose, onConfirm }: { to: "live" | "test"; enabled: NetworkId[]; busy: boolean; error: unknown; onClose: () => void; onConfirm: () => void }) {
  const t = useT();
  const wallet = useLoad(() => api.wallet(), []);
  const live = to === "live";
  return (
    <Modal open onClose={onClose} title={live ? t.nets.toLiveTitle : t.nets.toTestTitle}>
      <div className="a-stack">
        <p className="a-text">{live ? t.nets.toLiveText : t.nets.toTestText}</p>
        {live &&
          (wallet.data ? (
            TOKEN_NETS.filter((n) => enabled.includes(n)).map((n) => {
              const a = wallet.data!.collect[n];
              return (
                <div key={n} className="a-inset a-stack-sm">
                  <NetLabel id={n} size={20}>
                    {t.nets.title[n]}
                  </NetLabel>
                  {a ? <Addr value={a} /> : <Badge tone="amber">{t.wallet.notSet}</Badge>}
                </div>
              );
            })
          ) : (
            <Loading />
          ))}
        {live && (enabled.includes("btc") || enabled.includes("ltc")) && <p className="a-hint">{t.nets.toLiveXpub}</p>}
        <FormError error={error} />
        <div className="a-row a-end">
          <button type="button" className="a-btn" onClick={onClose}>
            {t.cancel}
          </button>
          <button type="button" className="a-btn primary" disabled={busy || (live && !wallet.data)} onClick={onConfirm}>
            {busy && <Spinner />}
            {t.nets.toLive}
          </button>
        </div>
      </div>
    </Modal>
  );
}

/** Blocks per level and the usual wait in minutes. A Litecoin block is 4 times faster and protects less, so it takes more of them. */
const CONFIRM_LEVELS = {
  btc: { fast: [1, 10], normal: [2, 20], safe: [3, 30] },
  ltc: { fast: [3, 8], normal: [6, 15], safe: [12, 30] },
} as const;
const LEVELS = ["fast", "normal", "safe"] as const;

function ConfirmationsCard({ rules, enabled, onSaved }: { rules: RulesResponse; enabled: NetworkId[]; onSaved: () => void }) {
  const t = useT();
  const [value, setValue] = useState({ btc: rules.rules.confirmations.btc ?? 2, ltc: rules.rules.confirmations.ltc ?? 6 });
  const [saved, setSaved] = useState(false);
  const act = useAction();
  const coins = (["btc", "ltc"] as const).filter((c) => enabled.includes(c));
  useEffect(() => {
    if (!saved) return;
    const id = setTimeout(() => setSaved(false), 2500);
    return () => clearTimeout(id);
  }, [saved]);
  return (
    <Card title={t.nets.confirmations}>
      {coins.length > 0 && <p className="a-text a-sec">{t.nets.confirmHow}</p>}
      <div className="a-kvs">
        <div className="a-kv">
          <span className="a-kv-k">
            <NetLabel id="usdt_trc20">TRON</NetLabel>
          </span>
          <span className="a-kv-v a-sec">{t.nets.tronFinal}</span>
        </div>
        <div className="a-kv">
          <span className="a-kv-k">
            <NetLabel id="usdt_bep20">BSC</NetLabel>
          </span>
          <span className="a-kv-v a-sec">{t.nets.bscFinal}</span>
        </div>
        {coins.map((c) => {
          const level = LEVELS.find((l) => CONFIRM_LEVELS[c][l][0] === value[c]);
          return (
            <div key={c} className="a-confirm">
              <NetLabel id={c}>{c.toUpperCase()}</NetLabel>
              <div className="a-choice-grid" role="radiogroup" aria-label={`${t.nets.confirmations} · ${c.toUpperCase()}`}>
                {LEVELS.map((l) => {
                  const [blocks, minutes] = CONFIRM_LEVELS[c][l];
                  return (
                    <button key={l} type="button" role="radio" aria-checked={l === level} className={`a-choice${l === level ? " is-on" : ""}`} onClick={() => setValue({ ...value, [c]: blocks })}>
                      <span className="a-strong">{t.nets.confirmLevel[l]}</span>
                      <span className="a-hint">
                        {t.nets.blocks(blocks)} · {t.nets.confirmTime(minutes)}
                      </span>
                    </button>
                  );
                })}
              </div>
              <p className="a-hint">{level ? t.nets.confirmLevelText[level] : t.nets.confirmCustom(t.nets.blocks(value[c]))}</p>
            </div>
          );
        })}
      </div>
      {coins.length > 0 && (
        <>
          <FormError error={act.error} />
          <div className="a-row a-end">
            {saved && <span className="a-grn">{t.saved}</span>}
            <button
              type="button"
              className="a-btn primary"
              disabled={act.busy}
              onClick={async () => {
                const ok = await act.run(() => api.saveRules({ confirmations: value }));
                if (ok) {
                  setSaved(true);
                  onSaved();
                }
              }}
            >
              {act.busy && <Spinner />}
              {t.save}
            </button>
          </div>
        </>
      )}
    </Card>
  );
}
