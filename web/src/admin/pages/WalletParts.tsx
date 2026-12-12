import { useState } from "react";
import { api, type Energy, type EnergyProvider, type GasBalance, type NetworkId, type Networks, type Reauth, type RulesResponse, type Sweep, type TransferCost, type Wallet } from "../api";
import { addressUrl, coin, dt, gasAmount, isEvm, isTron, netShort, shortAddr, shortHash, TOKEN_NETS, txUrl } from "../fmt";
import { NetLabel } from "../NetworkMode";
import { useSession } from "../session";
import { Addr, Async, Badge, Card, CopyButton, Empty, Ends, ExtLink, Field, FormError, Loading, Modal, QrCode, ReauthField, reauthFilled, Segmented, Spinner, useAction, useI18n, useLoad, useT } from "../ui";
import { sweepTone } from "./Invoice";

// What the Wallet page opens: the address, the public key, the gas address, the mode, confirmations, TRON energy; and the log of transfers.

/** `turnsOn`: opened by the switch of a coin that has no address yet, so saving turns the coin on. */
export function ChangeAddressModal({ network, current, turnsOn, onClose, onDone }: { network: NetworkId; current: string | null; turnsOn?: boolean; onClose: () => void; onDone: () => void }) {
  const t = useT();
  const s = useSession();
  const [address, setAddress] = useState("");
  const [r, setR] = useState<Reauth>({});
  const act = useAction();
  const tron = network === "usdt_trc20";
  const a = address.trim();
  const formatOk = tron ? isTron(a) : isEvm(a);
  return (
    <Modal open onClose={onClose} title={
        <NetLabel id={network} size={20}>
          {t.wallet.changeTitle(tron ? "TRON" : "BSC")}
        </NetLabel>
      }>
      <form
        className="a-stack"
        onSubmit={async (e) => {
          e.preventDefault();
          const ok = await act.run(() => api.setCollect({ network, address: a, ...r }));
          if (ok) {
            onDone();
            onClose();
          }
        }}
      >
        {turnsOn && <p className="a-text">{t.wallet.turnsOn}</p>}
        {current && (
          <div className="a-field">
            <span className="a-label">{t.wallet.now}</span>
            <Addr value={current} />
          </div>
        )}
        <Field label={t.wallet.newAddress} error={a && !formatOk ? (tron ? t.wallet.notTron : t.wallet.notBsc) : null}>
          <input className="a-input a-mono" value={address} onChange={(e) => setAddress(e.target.value)} placeholder={tron ? "T…" : "0x…"} autoFocus spellCheck={false} />
        </Field>
        {formatOk && <Ends value={a} />}
        <ReauthField twoFa={s.twoFa} value={r} onChange={setR} />
        {!s.twoFa && <p className="a-hint">{t.wallet.no2faHint}</p>}
        {current && <p className="a-hint">{t.wallet.changeNote}</p>}
        <FormError error={act.error} />
        <div className="a-row a-end">
          <button type="button" className="a-btn" onClick={onClose}>
            {t.cancel}
          </button>
          <button type="submit" className="a-btn primary" disabled={act.busy || !formatOk || !reauthFilled(r, s.twoFa)}>
            {act.busy && <Spinner />}
            {current ? t.wallet.changeSubmit : turnsOn ? t.wallet.saveAndOn : t.save}
          </button>
        </div>
      </form>
    </Modal>
  );
}

// ---- BTC / LTC public keys --------------------------------------------------------------

export function needsType(xpub: string): boolean {
  return /^(xpub|tpub)/.test(xpub.trim());
}

export function XpubModal({ coin: c, turnsOn, onClose, onDone }: { coin: "btc" | "ltc"; turnsOn?: boolean; onClose: () => void; onDone: () => void }) {
  const t = useT();
  const s = useSession();
  const [xpub, setXpub] = useState("");
  const [type, setType] = useState("p2wpkh");
  const [r, setR] = useState<Reauth>({});
  const [first, setFirst] = useState<string[] | null>(null);
  const act = useAction();
  if (first) {
    return (
      <Modal open onClose={onClose} title={t.wallet.xpubSaved(c.toUpperCase())}>
        <div className="a-stack">
          <p className="a-text">{t.wallet.compareFirst}</p>
          <ol className="a-first-addrs">
            {first.map((a) => (
              <li key={a}>
                <Addr value={a} />
              </li>
            ))}
          </ol>
          <div className="a-row a-end">
            <button type="button" className="a-btn primary" onClick={onClose}>
              {t.done}
            </button>
          </div>
        </div>
      </Modal>
    );
  }
  return (
    <Modal open onClose={onClose} title={t.wallet.xpubModal(c.toUpperCase())}>
      <form
        className="a-stack"
        onSubmit={async (e) => {
          e.preventDefault();
          const res = await act.run(() => api.setXpub({ network: c, xpub: xpub.trim(), ...(needsType(xpub) ? { type } : {}), ...r }));
          if (res) {
            setFirst(res.first_addresses);
            onDone();
          }
        }}
      >
        {turnsOn && <p className="a-text">{t.wallet.turnsOnKey}</p>}
        <Field label={t.wallet.xpubLabel} hint={t.wallet.xpubHint}>
          <textarea className="a-input a-mono a-textarea" rows={3} value={xpub} onChange={(e) => setXpub(e.target.value)} spellCheck={false} autoFocus />
        </Field>
        {needsType(xpub) && (
          <Field label={t.wallet.addrType}>
            <select className="a-input a-select" value={type} onChange={(e) => setType(e.target.value)}>
              <option value="p2wpkh">{t.wallet.typeSegwit}</option>
              <option value="p2sh-p2wpkh">{t.wallet.typeNested}</option>
              <option value="p2pkh">{t.wallet.typeLegacy}</option>
            </select>
          </Field>
        )}
        <ReauthField twoFa={s.twoFa} value={r} onChange={setR} />
        <FormError error={act.error} />
        <div className="a-row a-end">
          <button type="button" className="a-btn" onClick={onClose}>
            {t.cancel}
          </button>
          <button type="submit" className="a-btn primary" disabled={act.busy || xpub.trim().length < 20 || !reauthFilled(r, s.twoFa)}>
            {act.busy && <Spinner />}
            {turnsOn ? t.wallet.saveAndOn : t.save}
          </button>
        </div>
      </form>
    </Modal>
  );
}

export const gasCoin = (n: NetworkId) => (n === "usdt_trc20" ? "TRX" : "BNB");

// ---- gas wallet ----------------------------------------------------------------------

/** Where to put gas and how much; the address belongs to the server. */
export function GasModal({ network, address, g, onClose }: { network: NetworkId; address: string; g: GasBalance | undefined; onClose: () => void }) {
  const t = useT();
  const s = useSession();
  const tron = network === "usdt_trc20";
  const url = addressUrl(s.networks?.explorer_tx[network], address);
  return (
    <Modal
      open
      onClose={onClose}
      title={
        <NetLabel id={network} size={20}>
          {t.wallet.gasTop(gasCoin(network))}
        </NetLabel>
      }
    >
      <div className="a-stack">
        <p className="a-text">{tron ? t.wallet.gasPutTron : t.wallet.gasPutBsc}</p>
        <div className="a-inset a-stack-sm a-center-col">
          <QrCode value={address} size={160} label={address} />
          <Addr value={address} />
          <CopyButton text={address} />
        </div>
        {g && (
          <p className="a-hint">
            {g.balance !== null && <>{t.wallet.gasNow(`${gasAmount(g.balance)} ${g.coin}`)} </>}
            {t.wallet.gasPer(gasAmount(g.per), g.coin, g.first)}
          </p>
        )}
        <p className="a-hint">
          {t.wallet.gasNote} {url && <ExtLink href={url}>{t.wallet.gasExplorer}</ExtLink>}
        </p>
      </div>
    </Modal>
  );
}

// ---- how long a payment waits ------------------------------------------------------------

/** Blocks per level and the usual wait in minutes. A Litecoin block is 4 times faster and protects less, so it takes more of them. */
export const CONFIRM_LEVELS = {
  btc: { fast: [1, 10], normal: [2, 20], safe: [3, 30] },
  ltc: { fast: [3, 8], normal: [6, 15], safe: [12, 30] },
} as const;
const LEVELS = ["fast", "normal", "safe"] as const;

export function LevelModal({ coin: c, rules, onClose, onDone }: { coin: "btc" | "ltc"; rules: RulesResponse; onClose: () => void; onDone: () => void }) {
  const t = useT();
  const now = rules.rules.confirmations;
  const [value, setValue] = useState(now[c] ?? CONFIRM_LEVELS[c].normal[0]);
  const act = useAction();
  const level = LEVELS.find((l) => CONFIRM_LEVELS[c][l][0] === value);
  return (
    <Modal
      open
      onClose={onClose}
      title={
        <NetLabel id={c} size={20}>
          {t.nets.confirmTitle}
        </NetLabel>
      }
    >
      <div className="a-stack">
        <p className="a-text a-sec">{t.nets.confirmHow}</p>
        <div className="a-levels" role="radiogroup" aria-label={t.nets.confirmTitle}>
          {LEVELS.map((l) => {
            const [blocks, minutes] = CONFIRM_LEVELS[c][l];
            return (
              <button key={l} type="button" role="radio" aria-checked={l === level} className={`a-choice${l === level ? " is-on" : ""}`} onClick={() => setValue(blocks)}>
                <span className="a-row a-between">
                  <span className="a-strong">{t.nets.confirmLevel[l]}</span>
                  <span className="a-sec">
                    {t.nets.blocks(blocks)}, {t.nets.confirmTime(minutes)}
                  </span>
                </span>
                <span className="a-hint">{t.nets.confirmLevelText[l]}</span>
              </button>
            );
          })}
        </div>
        {!level && <p className="a-hint">{t.nets.confirmCustom(t.nets.blocks(value))}</p>}
        <FormError error={act.error} />
        <div className="a-row a-end">
          <button type="button" className="a-btn" onClick={onClose}>
            {t.cancel}
          </button>
          <button
            type="button"
            className="a-btn primary"
            disabled={act.busy}
            onClick={async () => {
              if (await act.run(() => api.saveRules({ confirmations: { ...now, [c]: value } }))) {
                onDone();
                onClose();
              }
            }}
          >
            {act.busy && <Spinner />}
            {t.save}
          </button>
        </div>
      </div>
    </Modal>
  );
}

// ---- TRON energy rental ---------------------------------------------------------------

const PROVIDER_SITES: Record<EnergyProvider, string> = { catfee: "https://catfee.io", tronpool: "https://tronpoolenergy.com" };

/** One rental, about: the same number as in the text below the form. */
const RENT_TRX = 3;

export function EnergyModal({ onClose }: { onClose: () => void }) {
  const t = useT();
  const load = useLoad(() => api.energy(), []);
  return (
    <Modal
      open
      onClose={onClose}
      title={
        <NetLabel id="usdt_trc20" size={20}>
          {t.wallet.energyTitle}
        </NetLabel>
      }
    >
      <Async load={load}>{(e) => <EnergyForm e={e} onClose={onClose} />}</Async>
    </Modal>
  );
}

function EnergyForm({ e, onClose }: { e: Energy; onClose: () => void }) {
  const t = useT();
  const s = useSession();
  const [mode, setMode] = useState<"burn" | "rent">(e.enabled ? "rent" : "burn");
  const [provider, setProvider] = useState<EnergyProvider>(e.provider);
  const [key, setKey] = useState("");
  const [secret, setSecret] = useState("");
  const [max, setMax] = useState(e.max_trx);
  const act = useAction();
  const available = (id: EnergyProvider) => e.providers?.find((p) => p.id === id)?.available ?? true;

  const save = async () => {
    const body =
      mode === "burn"
        ? { enabled: false }
        : { enabled: true, provider, max_trx: max.trim(), ...(key.trim() ? { api_key: key.trim() } : {}), ...(secret.trim() ? { api_secret: secret.trim() } : {}) };
    if (await act.run(() => api.saveEnergy(body))) onClose();
  };

  return (
    <div className="a-stack">
      <p className="a-text a-sec">{t.wallet.energyText}</p>
      <Segmented
        label={t.wallet.energyTitle}
        value={mode}
        onChange={setMode}
        options={[
          { value: "burn", label: t.wallet.burn },
          { value: "rent", label: t.wallet.rent },
        ]}
      />
      {mode === "rent" && (
        <div className="a-stack">
          <div className="a-choice-grid">
            {(["catfee", "tronpool"] as const).map((p) => {
              const ok = available(p);
              return (
                <button
                  key={p}
                  type="button"
                  className={`a-choice${provider === p ? " is-on" : ""}`}
                  disabled={!ok}
                  aria-pressed={provider === p}
                  onClick={() => setProvider(p)}
                >
                  <span className="a-strong">{p === "catfee" ? "CatFee" : "TronPool"}</span>
                  <span className="a-sub">{p === "catfee" ? t.wallet.catfeeSub : ok ? t.wallet.tronpoolSub : t.wallet.tronpoolMainnetOnly}</span>
                </button>
              );
            })}
          </div>
          <div className="a-form-grid">
            <Field label={t.wallet.apiKey} hint={e.has_key && e.provider === provider ? t.wallet.keySaved : undefined}>
              <input className="a-input a-mono" type="password" autoComplete="off" value={key} onChange={(ev) => setKey(ev.target.value)} placeholder={e.has_key && e.provider === provider ? "••••••••" : ""} />
            </Field>
            <Field label={t.wallet.apiSecret}>
              <input className="a-input a-mono" type="password" autoComplete="off" value={secret} onChange={(ev) => setSecret(ev.target.value)} placeholder={e.has_key && e.provider === provider ? "••••••••" : ""} />
            </Field>
            <Field label={t.wallet.maxTrx} hint={t.wallet.maxTrxHint}>
              <input className="a-input a-mono a-w-sm" inputMode="decimal" value={max} onChange={(ev) => setMax(ev.target.value)} />
            </Field>
            {e.enabled && (
              <div className="a-field">
                <span className="a-label">{t.wallet.rentBalance}</span>
                <span>
                  <span className="a-num">{e.balance_trx ? `${coin(e.balance_trx, 2)} TRX` : "—"}</span>
                  {e.balance_trx && <span className="a-sec"> · {t.wallet.gasLasts(Math.floor(Number(e.balance_trx) / RENT_TRX))}</span>}
                </span>
              </div>
            )}
          </div>
          {provider === "catfee" && <p className="a-hint">{t.wallet.catfeeIp}</p>}
          <p className="a-hint">
            <ExtLink href={PROVIDER_SITES[provider]}>{PROVIDER_SITES[provider].replace("https://", "")}</ExtLink>
            {provider === "catfee" && s.testnet && (
              <>
                {" · "}
                <ExtLink href="http://v2.tron-nile.catfee.io">{t.wallet.catfeeNile}</ExtLink>
              </>
            )}
          </p>
        </div>
      )}
      <p className="a-hint">{t.wallet.energyCost}</p>
      <FormError error={act.error} />
      <div className="a-row a-end">
        <button type="button" className="a-btn" onClick={onClose}>
          {t.cancel}
        </button>
        <button type="button" className="a-btn primary" disabled={act.busy} onClick={() => void save()}>
          {act.busy && <Spinner />}
          {t.save}
        </button>
      </div>
    </div>
  );
}

// ---- what a transfer costs --------------------------------------------------------------

/** What one transfer of USDT to the owner costs: for TRON it depends on the wallet it goes to. `direct`: coins that need no transfer. */
export function TransferCosts({ costs, direct }: { costs: TransferCost[]; direct: NetworkId[] }) {
  const t = useT();
  const w = t.wallet;
  const tron = costs.filter((c) => c.network === "usdt_trc20");
  return (
    <Card id="costs" title={w.costs} className="is-flush a-wlog">
      <p className="a-hint">{w.costsHow}</p>
      <div className="a-table a-cost-table" role="table">
        <div className="a-tr a-th" role="row">
          <span>{t.col.network}</span>
          <span>{w.costWhenHead}</span>
          <span>{w.costSpent}</span>
          <span>{w.costNeed}</span>
        </div>
        {costs.map((c) => (
          <div key={c.network + c.when} className="a-tr" role="row">
            <NetLabel id={c.network}>{netShort(c.network)}</NetLabel>
            <span>
              {w.costWhen[c.when]}
              {c.now && c.when !== "any" && <Badge tone="blue">{w.costNow}</Badge>}
            </span>
            <span>
              ~{gasAmount(c.gas)} {c.coin}
              {c.usd && <span className="a-sec">{c.usd === "0.00" ? "< $0.01" : `≈ $${c.usd}`}</span>}
            </span>
            <span className="a-sec" data-label={w.costNeed}>
              ~{gasAmount(c.need)} {c.coin}
            </span>
          </div>
        ))}
        {direct.map((n) => (
          <div key={n} className="a-tr" role="row">
            <NetLabel id={n}>{netShort(n)}</NetLabel>
            <span>{w.costDirect}</span>
            <span>0</span>
            <span className="a-sec" data-label={w.costNeed}>
              0
            </span>
          </div>
        ))}
      </div>
      {tron.length > 0 && (
        <p className="a-hint">
          {w.costTip} {!tron.some((c) => c.when === "rent" && c.now) && w.costRent}
        </p>
      )}
    </Card>
  );
}

// ---- collection journal ----------------------------------------------------------------

const LOG_ROWS = 10;

/** Every transfer from the server's addresses to the owner's, the newest first. */
export function SweepJournal({ sweeps, reload }: { sweeps: Sweep[]; reload: () => void }) {
  const { t, lang } = useI18n();
  const s = useSession();
  const [filter, setFilter] = useState<"all" | "review" | "open">("all");
  const [all, setAll] = useState(false);
  const review = sweeps.filter((x) => x.status === "review");
  const open = sweeps.filter((x) => x.status === "gas" || x.status === "transfer");
  const found = filter === "review" ? review : filter === "open" ? open : sweeps;
  const rows = all ? found : found.slice(0, LOG_ROWS);
  return (
    <Card
      id="log"
      title={t.wallet.journal}
      className="is-flush a-wlog"
      aside={
        sweeps.length > 0 && (
          <Segmented
            label={t.wallet.journal}
            value={filter}
            onChange={setFilter}
            options={[
              { value: "all", label: t.wallet.jAll },
              { value: "review", label: review.length ? `${t.wallet.jReview} · ${review.length}` : t.wallet.jReview },
              { value: "open", label: open.length ? `${t.wallet.jOpen} · ${open.length}` : t.wallet.jOpen },
            ]}
          />
        )
      }
    >
      <p className="a-hint">{t.wallet.journalHow}</p>
      {rows.length ? (
        <div className="a-table a-sweep-table" role="table">
          <div className="a-tr a-th" role="row">
            <span>{t.col.time}</span>
            <span>{t.wallet.jFrom}</span>
            <span>{t.col.network}</span>
            <span className="r">{t.col.amount}, USDT</span>
            <span className="r">{t.wallet.jGas}</span>
            <span>{t.wallet.jTransfer}</span>
            <span className="r">{t.col.status}</span>
          </div>
          {rows.map((x) => {
            const prefix = s.networks?.explorer_tx[x.network];
            const tx = x.transfer_tx ? txUrl(prefix, x.transfer_tx) : null;
            return (
              <div key={x.id} className="a-tr" role="row" title={x.error ?? undefined}>
                <span className="a-time a-sec">{dt(x.created_at, lang)}</span>
                <span className="a-mono">{shortAddr(x.address)}</span>
                <span>
                  <NetLabel id={x.network}>{netShort(x.network)}</NetLabel>
                </span>
                <span className="r a-num">{coin(x.amount)}</span>
                <span className="r a-sec a-mono">{x.gas_spent ? `${gasAmount(x.gas_spent)} ${gasCoin(x.network)}` : "—"}</span>
                <span className="a-mono">{tx ? <ExtLink href={tx}>{shortHash(x.transfer_tx!)}</ExtLink> : "—"}</span>
                <span className="r">
                  {x.status === "review" ? (
                    <button
                      type="button"
                      className="a-btn xs"
                      title={x.error ?? undefined}
                      onClick={() => void api.recheckSweep(x.id).then(() => (reload(), s.refresh()), reload)}
                    >
                      {t.dec.recheckShort}
                    </button>
                  ) : (
                    <Badge tone={sweepTone(x.status)}>{t.sweepStatus[x.status]}</Badge>
                  )}
                </span>
              </div>
            );
          })}
        </div>
      ) : (
        <Empty title={t.wallet.jEmpty} text={t.wallet.jEmptyText} />
      )}
      {rows.length < found.length && (
        <button type="button" className="a-btn sm" onClick={() => setAll(true)}>
          {t.wallet.jMore(found.length - rows.length)}
        </button>
      )}
      {sweeps.length > 0 && <p className="a-hint">{t.wallet.jNote}</p>}
    </Card>
  );
}

// ---- real money or test mode ---------------------------------------------------------------

/** Changing the mode decides whether real payments are taken, so it asks first. */
export function ModeModal({ to, enabled, busy, error, onClose, onConfirm }: { to: "live" | "test"; enabled: NetworkId[]; busy: boolean; error: unknown; onClose: () => void; onConfirm: () => void }) {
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
