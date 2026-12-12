import { useEffect, useState, type ReactNode } from "react";
import { api, type Aml, type NetworkId, type Rules, type RulesResponse } from "../api";
import { cents, NETWORK_ORDER, netShort, toCents, TOKEN_NETS, usd } from "../fmt";
import { NetLabel } from "../NetworkMode";
import { Async, Card, Field, FormError, How, Spinner, ToggleRow, useAction, useLoad, useT } from "../ui";

export function RulesSettings() {
  const t = useT();
  const load = useLoad(() => Promise.all([api.rules(), api.aml()]), []);
  return (
    <Async load={load}>
      {([rules, aml]) => (
        <div className="a-col">
          <How>{t.rules.how}</How>
          <RulesForm key={JSON.stringify(rules.rules)} data={rules} onSaved={() => void load.reload()} />
          <AmlCard key={JSON.stringify(aml)} aml={aml} onSaved={() => void load.reload()} />
        </div>
      )}
    </Async>
  );
}

type Form = {
  timer: string;
  late: string;
  pct: string;
  max: string;
  min: Partial<Record<NetworkId, string>>;
  clientPays: boolean;
  override: Partial<Record<NetworkId, string>>;
  sweepMin: Partial<Record<NetworkId, string>>;
};

function toForm(r: Rules): Form {
  return {
    timer: String(r.timerMinutes),
    late: String(r.lateWindowHours),
    pct: String(r.underpayTolerance.percent),
    max: cents(r.underpayTolerance.maxCents),
    min: Object.fromEntries(Object.entries(r.minAmountCents).map(([k, v]) => [k, cents(v)])),
    clientPays: r.clientPaysNetworkFee,
    override: { ...r.networkFeeOverride },
    sweepMin: Object.fromEntries(Object.entries(r.sweepMinCents).map(([k, v]) => [k, cents(v ?? 0)])),
  };
}

function RulesForm({ data, onSaved }: { data: RulesResponse; onSaved: () => void }) {
  const t = useT();
  const [f, setF] = useState<Form>(() => toForm(data.rules));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [saved, setSaved] = useState(false);
  const act = useAction();
  const enabled = NETWORK_ORDER.filter((n) => data.rules.enabledNetworks.includes(n));
  const tokens = TOKEN_NETS.filter((n) => enabled.includes(n));
  const set = (patch: Partial<Form>) => setF({ ...f, ...patch });
  useEffect(() => {
    if (!saved) return;
    const id = setTimeout(() => setSaved(false), 2500);
    return () => clearTimeout(id);
  }, [saved]);

  const build = (): Partial<Rules> | null => {
    const e: Record<string, string> = {};
    const int = (v: string, lo: number, hi: number, key: string) => {
      const n = Number(v);
      if (!/^\d+$/.test(v.trim()) || n < lo || n > hi) e[key] = t.rules.range(lo, hi);
      return n;
    };
    const timer = int(f.timer, 5, 7 * 24 * 60, "timer");
    const late = int(f.late, 0, 168, "late");
    const pct = Number(f.pct.replace(",", "."));
    if (!(pct >= 0 && pct <= 10)) e.pct = t.rules.range(0, 10);
    const maxC = toCents(f.max);
    if (maxC === null || maxC > 10000) e.max = t.rules.moneyRange("$0", "$100");
    const min: Partial<Record<NetworkId, number>> = {};
    for (const n of enabled) {
      const c = toCents(f.min[n] ?? "");
      if (c === null || c < 1) e[`min_${n}`] = t.rules.moneyMin;
      else min[n] = c;
    }
    const override: Partial<Record<NetworkId, string>> = {};
    for (const n of tokens) {
      const v = (f.override[n] ?? "").trim().replace(",", ".");
      if (!v) continue;
      if (!/^\d+(\.\d+)?$/.test(v)) e[`ov_${n}`] = t.rules.number;
      else override[n] = v;
    }
    const sweepMin: Partial<Record<NetworkId, number>> = {};
    for (const n of tokens) {
      const v = (f.sweepMin[n] ?? "").trim();
      if (!v) continue;
      const c = toCents(v);
      if (c === null) e[`sw_${n}`] = t.rules.moneyMin;
      else sweepMin[n] = c;
    }
    setErrors(e);
    if (Object.keys(e).length) return null;
    return {
      timerMinutes: timer,
      lateWindowHours: late,
      underpayTolerance: { percent: pct, maxCents: maxC! },
      minAmountCents: min as Record<NetworkId, number>,
      clientPaysNetworkFee: f.clientPays,
      networkFeeOverride: override,
      sweepMinCents: sweepMin,
    };
  };

  return (
    <form
      className="a-col"
      noValidate
      onSubmit={async (e) => {
        e.preventDefault();
        const patch = build();
        if (!patch) return;
        const ok = await act.run(() => api.saveRules(patch));
        if (ok) {
          setSaved(true);
          onSaved();
        }
      }}
    >
      <Card title={t.rules.invoice}>
        <div className="a-form-grid">
          <Field label={t.rules.timer} hint={t.rules.timerHint} error={errors.timer}>
            <Unit unit={t.rules.min}>
              <input className="a-input a-mono" inputMode="numeric" value={f.timer} onChange={(e) => set({ timer: e.target.value })} />
            </Unit>
          </Field>
          <Field label={t.rules.late} hint={t.rules.lateHint} error={errors.late}>
            <Unit unit={t.rules.hours}>
              <input className="a-input a-mono" inputMode="numeric" value={f.late} onChange={(e) => set({ late: e.target.value })} />
            </Unit>
          </Field>
          <Field label={t.rules.tolerance} hint={t.rules.toleranceHint} error={errors.pct ?? errors.max}>
            <span className="a-row a-gap-sm">
              <Unit unit="%">
                <input className="a-input a-mono" inputMode="decimal" value={f.pct} onChange={(e) => set({ pct: e.target.value })} aria-label="%" />
              </Unit>
              <span className="a-sec" style={{ whiteSpace: "nowrap" }}>{t.rules.notMore}</span>
              <Unit unit="$">
                <input className="a-input a-mono" inputMode="decimal" value={f.max} onChange={(e) => set({ max: e.target.value })} aria-label="$" />
              </Unit>
            </span>
          </Field>
          <div className="a-field">
            <span className="a-label">{t.rules.minimum}</span>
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
            {enabled.some((n) => errors[`min_${n}`]) ? <span className="a-field-error">{t.rules.moneyMin}</span> : <span className="a-hint">{t.rules.minimumHint}</span>}
          </div>
        </div>
      </Card>

      {tokens.length > 0 && (
        <Card title={t.rules.feeTitle}>
          <ToggleRow title={t.rules.clientPays} sub={t.rules.clientPaysSub} checked={f.clientPays} onChange={(v) => set({ clientPays: v })} />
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
                  <NetLabel id={n}>USDT · {netShort(n)}</NetLabel>
                  <span data-label={t.rules.surcharge}>
                    <Unit unit={fee?.gas_asset ?? ""}>
                      <input
                        className="a-input a-mono sm"
                        inputMode="decimal"
                        placeholder={fee?.gas ?? ""}
                        value={f.override[n] ?? ""}
                        onChange={(e) => set({ override: { ...f.override, [n]: e.target.value } })}
                        aria-invalid={!!errors[`ov_${n}`]}
                        aria-label={t.rules.surcharge}
                      />
                    </Unit>
                  </span>
                  <span className="a-sec" data-label={t.rules.costNow}>
                    {fee ? (
                      <>
                        ~<span className="a-num">{usd(fee.usd)}</span> · {fee.gas} {fee.gas_asset}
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
                        value={f.sweepMin[n] ?? ""}
                        onChange={(e) => set({ sweepMin: { ...f.sweepMin, [n]: e.target.value } })}
                        aria-label={t.rules.sweepMin}
                      />
                    </Unit>
                  </span>
                </div>
              );
            })}
          </div>
          <p className="a-hint">{t.rules.feeHint}</p>
        </Card>
      )}

      <FormError error={act.error} />
      <div className="a-row a-end">
        {saved && <span className="a-grn">{t.saved}</span>}
        <span className="a-hint a-grow">{t.rules.defaults}</span>
        <button type="submit" className="a-btn primary" disabled={act.busy}>
          {act.busy && <Spinner />}
          {t.save}
        </button>
      </div>
    </form>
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

function AmlCard({ aml, onSaved }: { aml: Aml; onSaved: () => void }) {
  const t = useT();
  const [enabled, setEnabled] = useState(aml.enabled);
  const [key, setKey] = useState("");
  const [threshold, setThreshold] = useState(String(aml.threshold));
  const [saved, setSaved] = useState(false);
  const act = useAction();
  return (
    <Card title={t.rules.amlTitle}>
      <p className="a-text a-sec">{t.rules.amlText}</p>
      <ToggleRow title={t.rules.amlToggle} sub={aml.has_key ? t.rules.amlKeySaved : t.rules.amlNoKey} checked={enabled} onChange={setEnabled} />
      {enabled && (
        <div className="a-form-grid">
          <Field label={t.rules.amlKey} hint={aml.has_key ? t.wallet.keySaved : t.rules.amlKeyHint}>
            <input className="a-input a-mono" type="password" autoComplete="off" value={key} onChange={(e) => setKey(e.target.value)} placeholder={aml.has_key ? "••••••••" : ""} />
          </Field>
          <Field label={t.rules.amlThreshold} hint={t.rules.amlThresholdHint}>
            <input className="a-input a-mono a-w-xs" inputMode="numeric" value={threshold} onChange={(e) => setThreshold(e.target.value.replace(/\D/g, ""))} />
          </Field>
        </div>
      )}
      <p className="a-hint">{t.rules.amlWhy}</p>
      <FormError error={act.error} />
      <div className="a-row a-end">
        {saved && <span className="a-grn">{t.saved}</span>}
        <button
          type="button"
          className="a-btn primary"
          disabled={act.busy}
          onClick={async () => {
            const th = Math.min(100, Math.max(1, Number(threshold) || 70));
            const ok = await act.run(() => api.saveAml({ enabled, ...(key.trim() ? { api_key: key.trim() } : {}), threshold: th }));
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
    </Card>
  );
}
