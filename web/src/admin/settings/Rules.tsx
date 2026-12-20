import { useState, type ReactNode } from "react";
import { api, type Aml, type NetworkId, type RulesResponse } from "../api";
import { cents, gasAmount, NETWORK_ORDER, toCents, TOKEN_NETS, usd } from "../fmt";
import { useHostPaysBnb } from "../hosting";
import { NetLabel } from "../NetworkMode";
import { useSession } from "../session";
import { Async, Card, FormError, ToggleRow, useAction, useLoad, useT } from "../ui";
import { SaveRow, SetRow, useSaved } from "./parts";

type PerNet = Partial<Record<NetworkId, string>>;
const toText = (v: Partial<Record<NetworkId, number>>): PerNet => Object.fromEntries(Object.entries(v).map(([k, c]) => [k, cents(c ?? 0)]));

/** Three blocks, each saved on its own: saving one leaves what is typed in the others alone. */
export function RulesSettings() {
  const load = useLoad(() => Promise.all([api.rules(), api.aml()]), []);
  const reload = () => void load.reload();
  return (
    <Async load={load}>
      {([rules, aml]) => (
        <div className="a-col">
          <InvoiceRules data={rules} onSaved={reload} />
          <FeeRules data={rules} onSaved={reload} />
          <AmlRules aml={aml} onSaved={reload} />
        </div>
      )}
    </Async>
  );
}

function InvoiceRules({ data, onSaved }: { data: RulesResponse; onSaved: () => void }) {
  const t = useT();
  const r = data.rules;
  const [f, setF] = useState(() => ({
    timer: String(r.timerMinutes),
    late: String(r.lateWindowHours),
    pct: String(r.underpayTolerance.percent),
    max: cents(r.underpayTolerance.maxCents),
    min: toText(r.minAmountCents),
  }));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [saved, flashSaved] = useSaved();
  const act = useAction();
  const enabled = NETWORK_ORDER.filter((n) => r.enabledNetworks.includes(n));
  const set = (patch: Partial<typeof f>) => setF({ ...f, ...patch });

  const build = () => {
    const e: Record<string, string> = {};
    const int = (v: string, lo: number, hi: number, key: string) => {
      const n = Number(v);
      if (!/^\d+$/.test(v.trim()) || n < lo || n > hi) e[key] = t.rules.range(lo, hi);
      return n;
    };
    const timerMinutes = int(f.timer, 5, 7 * 24 * 60, "timer");
    const lateWindowHours = int(f.late, 0, 168, "late");
    const percent = Number(f.pct.replace(",", "."));
    if (!(percent >= 0 && percent <= 10)) e.tolerance = t.rules.range(0, 10);
    const maxCents = toCents(f.max);
    if (maxCents === null || maxCents > 10000) e.tolerance = t.rules.moneyRange("$0", "$100");
    const min: Partial<Record<NetworkId, number>> = {};
    for (const n of enabled) {
      const c = toCents(f.min[n] ?? "");
      if (c === null || c < 1) e[`min_${n}`] = e.min = t.rules.moneyMin;
      else min[n] = c;
    }
    setErrors(e);
    if (Object.keys(e).length) return null;
    return { timerMinutes, lateWindowHours, underpayTolerance: { percent, maxCents: maxCents! }, minAmountCents: min as Record<NetworkId, number> };
  };

  return (
    <Card title={t.rules.invoice}>
      <form
        noValidate
        onSubmit={async (e) => {
          e.preventDefault();
          const patch = build();
          if (!patch || !(await act.run(() => api.saveRules(patch)))) return;
          flashSaved();
          onSaved();
        }}
      >
        <SetRow label={t.rules.timer} hint={t.rules.timerHint} error={errors.timer} htmlFor="rule-timer">
          <Unit unit={t.rules.min}>
            <input id="rule-timer" className="a-input a-mono" inputMode="numeric" value={f.timer} onChange={(e) => set({ timer: e.target.value })} aria-invalid={!!errors.timer} />
          </Unit>
        </SetRow>
        <SetRow label={t.rules.late} hint={t.rules.lateHint} error={errors.late} htmlFor="rule-late">
          <Unit unit={t.rules.hours}>
            <input id="rule-late" className="a-input a-mono" inputMode="numeric" value={f.late} onChange={(e) => set({ late: e.target.value })} aria-invalid={!!errors.late} />
          </Unit>
        </SetRow>
        <SetRow label={t.rules.tolerance} hint={t.rules.toleranceHint} error={errors.tolerance} htmlFor="rule-pct">
          <div className="a-row a-wrap a-gap-sm">
            <Unit unit="%">
              <input id="rule-pct" className="a-input a-mono" inputMode="decimal" value={f.pct} onChange={(e) => set({ pct: e.target.value })} aria-label="%" />
            </Unit>
            <span className="a-sec">{t.rules.notMore}</span>
            <Unit unit="$">
              <input className="a-input a-mono" inputMode="decimal" value={f.max} onChange={(e) => set({ max: e.target.value })} aria-label="$" />
            </Unit>
          </div>
        </SetRow>
        <SetRow label={t.rules.minimum} hint={t.rules.minimumHint} error={errors.min}>
          <div className="a-row a-wrap a-gap-sm">
            {enabled.map((n) => (
              <label key={n} className="a-mini-field">
                <span className="a-sec">
                  <NetLabel id={n} />
                </span>
                <Unit unit="$">
                  <input className="a-input a-mono" inputMode="decimal" value={f.min[n] ?? ""} onChange={(e) => set({ min: { ...f.min, [n]: e.target.value } })} aria-invalid={!!errors[`min_${n}`]} />
                </Unit>
              </label>
            ))}
          </div>
        </SetRow>
        <FormError error={act.error} />
        <SaveRow busy={act.busy} saved={saved} hint={t.rules.defaults} />
      </form>
    </Card>
  );
}

function FeeRules({ data, onSaved }: { data: RulesResponse; onSaved: () => void }) {
  const t = useT();
  const r = data.rules;
  const [clientPays, setClientPays] = useState(r.clientPaysNetworkFee);
  const [override, setOverride] = useState<PerNet>(() => ({ ...r.networkFeeOverride }));
  const [sweepMin, setSweepMin] = useState<PerNet>(() => toText(r.sweepMinCents));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [saved, flashSaved] = useSaved();
  const act = useAction();
  const hostPays = useHostPaysBnb(useSession().testnet);
  const tokens = TOKEN_NETS.filter((n) => r.enabledNetworks.includes(n));
  if (!tokens.length) return null;

  const build = () => {
    const e: Record<string, string> = {};
    // The whole map is replaced on save: keep what this form doesn't show (BTC, LTC, coins turned off).
    const networkFeeOverride: PerNet = { ...r.networkFeeOverride };
    const sweepMinCents: Partial<Record<NetworkId, number>> = { ...r.sweepMinCents };
    for (const n of tokens) {
      const own = (override[n] ?? "").trim().replace(",", ".");
      if (own && !/^\d+(\.\d+)?$/.test(own)) e[`ov_${n}`] = t.rules.number;
      else if (own) networkFeeOverride[n] = own;
      else delete networkFeeOverride[n];
      const least = (sweepMin[n] ?? "").trim();
      const c = least ? toCents(least) : null;
      if (least && c === null) e[`sw_${n}`] = t.rules.moneyMin;
      else if (c !== null) sweepMinCents[n] = c;
      else delete sweepMinCents[n];
    }
    setErrors(e);
    return Object.keys(e).length ? null : { clientPaysNetworkFee: clientPays, networkFeeOverride, sweepMinCents };
  };

  return (
    <Card id="sweep-min" title={t.rules.feeTitle}>
      <form
        noValidate
        className="a-stack"
        onSubmit={async (e) => {
          e.preventDefault();
          const patch = build();
          if (!patch || !(await act.run(() => api.saveRules(patch)))) return;
          flashSaved();
          onSaved();
        }}
      >
        <ToggleRow title={t.rules.clientPays} sub={t.rules.clientPaysSub} checked={clientPays} onChange={setClientPays} />
        <div className="a-table a-fee-table" role="table">
          <div className="a-tr a-th" role="row">
            <span>{t.col.network}</span>
            <span>{t.rules.surcharge}</span>
            <span>{t.rules.costNow}</span>
            <span>{t.rules.sweepMin}</span>
          </div>
          {tokens.map((n) => {
            const fee = data.network_fees[n];
            return (
              <div key={n} className="a-tr" role="row">
                <NetLabel id={n} />
                <span data-label={t.rules.surcharge}>
                  {hostPays && n === "usdt_bep20" ? (
                    <span className="a-sec">{t.wallet.gasHost}</span>
                  ) : (
                    <Unit unit={fee?.gas_asset ?? ""}>
                      <input
                        className="a-input a-mono sm"
                        inputMode="decimal"
                        placeholder={fee ? gasAmount(fee.gas) : ""}
                        value={override[n] ?? ""}
                        onChange={(e) => setOverride({ ...override, [n]: e.target.value })}
                        aria-invalid={!!errors[`ov_${n}`]}
                        aria-label={t.rules.surcharge}
                      />
                    </Unit>
                  )}
                </span>
                <span className="a-sec" data-label={t.rules.costNow}>
                  {fee ? (
                    <>
                      ~<span className="a-num">{usd(fee.usd)}</span> · {gasAmount(fee.gas)} {fee.gas_asset}
                    </>
                  ) : (
                    "—"
                  )}
                </span>
                <span data-label={t.rules.sweepMin}>
                  <Unit unit="$">
                    <input
                      className="a-input a-mono sm"
                      inputMode="decimal"
                      placeholder={data.sweep_thresholds[n] ?? ""}
                      value={sweepMin[n] ?? ""}
                      onChange={(e) => setSweepMin({ ...sweepMin, [n]: e.target.value })}
                      aria-invalid={!!errors[`sw_${n}`]}
                      aria-label={t.rules.sweepMin}
                    />
                  </Unit>
                </span>
              </div>
            );
          })}
        </div>
        {Object.keys(errors).length > 0 && <span className="a-field-error">{Object.values(errors)[0]}</span>}
        <p className="a-hint">{t.rules.feeHint}</p>
        <FormError error={act.error} />
        <SaveRow busy={act.busy} saved={saved} />
      </form>
    </Card>
  );
}

function Unit({ unit, children }: { unit: string; children: ReactNode }) {
  return (
    <span className="a-unit-input">
      {children}
      {unit && <span className="a-unit-tag">{unit}</span>}
    </span>
  );
}

function AmlRules({ aml, onSaved }: { aml: Aml; onSaved: () => void }) {
  const t = useT();
  const [enabled, setEnabled] = useState(aml.enabled);
  const [key, setKey] = useState("");
  const [threshold, setThreshold] = useState(String(aml.threshold));
  const [saved, flashSaved] = useSaved();
  const act = useAction();
  return (
    <Card title={t.rules.amlTitle}>
      <p className="a-text a-sec">{t.rules.amlText}</p>
      <form
        noValidate
        className="a-stack"
        onSubmit={async (e) => {
          e.preventDefault();
          const th = Math.min(100, Math.max(1, Number(threshold) || 70));
          const ok = await act.run(() => api.saveAml({ enabled, ...(key.trim() ? { api_key: key.trim() } : {}), threshold: th }));
          if (!ok) return;
          setKey("");
          setThreshold(String(th));
          flashSaved();
          onSaved();
        }}
      >
        <ToggleRow title={t.rules.amlToggle} sub={aml.has_key ? t.rules.amlKeySaved : t.rules.amlNoKey} checked={enabled} onChange={setEnabled} />
        {enabled && (
          <div>
            <SetRow label={t.rules.amlKey} hint={aml.has_key ? t.wallet.keySaved : t.rules.amlKeyHint} htmlFor="aml-key">
              <input id="aml-key" className="a-input a-mono" type="password" autoComplete="off" value={key} onChange={(e) => setKey(e.target.value)} placeholder={aml.has_key ? "••••••••" : ""} />
            </SetRow>
            <SetRow label={t.rules.amlThreshold} hint={t.rules.amlThresholdHint} htmlFor="aml-threshold">
              <input id="aml-threshold" className="a-input a-mono a-w-xs" inputMode="numeric" value={threshold} onChange={(e) => setThreshold(e.target.value.replace(/\D/g, ""))} />
            </SetRow>
          </div>
        )}
        <p className="a-hint">{t.rules.amlWhy}</p>
        <FormError error={act.error} />
        <SaveRow busy={act.busy} saved={saved} />
      </form>
    </Card>
  );
}
