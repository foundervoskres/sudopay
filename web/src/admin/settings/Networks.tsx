import { useState } from "react";
import { api, type NetworkId, type Networks, type RulesResponse } from "../api";
import { ago, NETWORK_ORDER } from "../fmt";
import { Link } from "../router";
import { useSession } from "../session";
import { Async, Card, FormError, How, Spinner, ToggleRow, useAction, useLoad, useT } from "../ui";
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
  const [pending, setPending] = useState<string | null>(null);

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
    if (ok) {
      reload();
      s.refresh();
    }
  };

  const sub = (id: NetworkId, ready: boolean, released: boolean) => {
    if (!released) return t.nets.soon;
    const base = t.nets.sub[id];
    if (!nets.enabled.includes(id)) return base;
    if (ready) return base;
    return id === "btc" || id === "ltc" ? t.nets.needXpub : t.nets.needAddress;
  };

  return (
    <>
      <How>{t.nets.how}</How>
      <Card title={t.nets.accept}>
        <div className="a-toggles">
          {NETWORK_ORDER.map((id) => {
            const n = nets.available.find((x) => x.id === id);
            if (!n) return null;
            const on = nets.enabled.includes(id);
            return (
              <ToggleRow
                key={id}
                title={t.nets.title[id]}
                sub={sub(id, n.ready, n.released)}
                checked={on}
                disabled={!n.released || pending !== null}
                onChange={(v) => void toggle(id, v)}
                extra={
                  on && !n.ready ? (
                    <Link to="/admin/settings/wallet" className="a-link a-amb">
                      {id === "btc" || id === "ltc" ? t.nets.addXpub : t.nets.addAddress}
                    </Link>
                  ) : null
                }
              />
            );
          })}
          <div id="testnet">
            <ToggleRow title={t.nets.testnet} sub={t.nets.testnetSub} checked={nets.testnet} disabled={pending !== null} onChange={(v) => void setTestnet(v)} />
          </div>
        </div>
        {pending && (
          <span className="a-hint">
            <Spinner /> {t.saving}
          </span>
        )}
        <FormError error={act.error} />
      </Card>

      <TestnetCoins nets={nets} />

      <ConfirmationsCard rules={rules} enabled={nets.enabled} onSaved={reload} />

      <details className="a-details">
        <summary>{t.nets.advanced}</summary>
        <Card title={t.nets.rates} aside={<span className="a-hint">{t.nets.ratesHint}</span>}>
          {nets.rates.length ? (
            <div className="a-kvs">
              {nets.rates.map((r) => (
                <div key={r.asset} className="a-kv">
                  <span className="a-kv-k a-mono">{r.asset}</span>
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

function ConfirmationsCard({ rules, enabled, onSaved }: { rules: RulesResponse; enabled: NetworkId[]; onSaved: () => void }) {
  const t = useT();
  const [btc, setBtc] = useState(String(rules.rules.confirmations.btc ?? 2));
  const [ltc, setLtc] = useState(String(rules.rules.confirmations.ltc ?? 6));
  const act = useAction();
  const utxo = enabled.includes("btc") || enabled.includes("ltc");
  return (
    <Card title={t.nets.confirmations}>
      <div className="a-kvs">
        <div className="a-kv">
          <span className="a-kv-k">TRON</span>
          <span className="a-kv-v a-sec">{t.nets.tronFinal}</span>
        </div>
        <div className="a-kv">
          <span className="a-kv-k">BSC</span>
          <span className="a-kv-v a-sec">{t.nets.bscFinal}</span>
        </div>
        {utxo &&
          (
            [
              ["BTC", btc, setBtc],
              ["LTC", ltc, setLtc],
            ] as const
          ).map(([k, v, set]) => (
            <div key={k} className="a-kv">
              <span className="a-kv-k">{k}</span>
              <span className="a-kv-v a-row a-gap-sm">
                <input className="a-input a-mono a-w-xs" inputMode="numeric" value={v} onChange={(e) => set(e.target.value.replace(/\D/g, ""))} aria-label={k} />
                <span className="a-sec">{t.nets.blocks}</span>
              </span>
            </div>
          ))}
      </div>
      <p className="a-hint">{t.nets.confirmHint}</p>
      {utxo && (
        <>
          <FormError error={act.error} />
          <div className="a-row a-end">
            <button
              type="button"
              className="a-btn primary"
              disabled={act.busy}
              onClick={async () => {
                const ok = await act.run(() => api.saveRules({ confirmations: { btc: Number(btc) || 2, ltc: Number(ltc) || 6 } }));
                if (ok) onSaved();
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
