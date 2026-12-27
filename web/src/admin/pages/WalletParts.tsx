import { useState } from "react";
import { api, type Energy, type EnergyProvider, type GasBalance, type NetworkId, type Networks, type Reauth, type Rules, type RulesResponse, type Wallet } from "../api";
import { addressUrl, cents, chainOf, coin, coinOf, dt, gasAmount, isEvm, isTron, shortAddr, shortHash, TOKEN_NETS, txUrl, usd } from "../fmt";
import { NetIcon } from "../../NetIcon";
import { NetLabel } from "../NetworkMode";
import { Link } from "../router";
import { useSession } from "../session";
import { Addr, Async, Badge, Card, CopyButton, Empty, Ends, ExtLink, Field, FormError, Loading, Modal, More, QrCode, ReauthField, reauthFilled, Segmented, Spinner, useAction, useI18n, useLoad, usePages, useT } from "../ui";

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
        <NetLabel id={network}>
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

export function XpubModal({ coin: c, current, turnsOn, onClose, onDone }: { coin: "btc" | "ltc"; current: string | null; turnsOn?: boolean; onClose: () => void; onDone: () => void }) {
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
        {current && (
          <div className="a-field">
            <span className="a-label">{t.wallet.now}</span>
            <span className="a-mono a-wrap">{current}</span>
          </div>
        )}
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
  const url = addressUrl(s.networks?.explorer_tx[network], address);
  return (
    <Modal
      open
      onClose={onClose}
      title={
        <NetLabel id={network}>
          {t.wallet.gasTop(gasCoin(network))}
        </NetLabel>
      }
    >
      <div className="a-stack">
        <p className="a-text">{t.wallet.gasPut(gasCoin(network))}</p>
        <div className="a-inset a-stack-sm a-center-col">
          <QrCode value={address} size={160} label={address} />
          <Addr value={address} />
          <CopyButton text={address} />
        </div>
        <p className="a-hint">
          {g && (
            <>
              {g.balance !== null && <>{t.wallet.gasNow(`${gasAmount(g.balance)} ${g.coin}`)} </>}
              {t.wallet.gasPer(gasAmount(g.per), g.coin, g.first)}{" "}
            </>
          )}
          {url && <ExtLink href={url}>{t.wallet.gasExplorer}</ExtLink>}
        </p>
        <p className="a-hint">{t.wallet.gasNote}</p>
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
        <NetLabel id={c}>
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

const PROVIDER_SITES: Record<EnergyProvider, string> = { catfee: "https://catfee.io", tronpool: "https://tronpoolenergy.com", tronergy: "https://tronergy.io" };
const PROVIDER_NAMES: Record<EnergyProvider, string> = { catfee: "CatFee", tronpool: "TronPool", tronergy: "Tronergy" };

/** One rental, about: the same number as in the text below the form. */
const RENT_TRX = 3;

/** `rent`: opened by "Rent", so the rental form is already there. */
export function EnergyModal({ rent, onClose }: { rent: boolean; onClose: () => void }) {
  const t = useT();
  const load = useLoad(() => api.energy(), []);
  return (
    <Modal
      open
      onClose={onClose}
      title={
        <NetLabel id="usdt_trc20">
          {t.wallet.energyTitle}
        </NetLabel>
      }
    >
      <Async load={load}>{(e) => <EnergyForm e={e} rent={rent} onClose={onClose} />}</Async>
    </Modal>
  );
}

function EnergyForm({ e, rent, onClose }: { e: Energy; rent: boolean; onClose: () => void }) {
  const t = useT();
  const s = useSession();
  const [mode, setMode] = useState<"burn" | "rent">(e.enabled || rent ? "rent" : "burn");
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
            {(["catfee", "tronpool", "tronergy"] as const).map((p) => {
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
                  <span className="a-strong">{PROVIDER_NAMES[p]}</span>
                  <span className="a-sub">{p === "catfee" ? t.wallet.catfeeSub : !ok ? t.wallet.tronpoolMainnetOnly : p === "tronpool" ? t.wallet.tronpoolSub : t.wallet.tronergySub}</span>
                </button>
              );
            })}
          </div>
          <div className="a-form-grid">
            <Field label={t.wallet.apiKey} hint={e.has_key && e.provider === provider ? t.wallet.keySaved : undefined}>
              <input className="a-input a-mono" type="password" autoComplete="off" value={key} onChange={(ev) => setKey(ev.target.value)} placeholder={e.has_key && e.provider === provider ? "••••••••" : ""} />
            </Field>
            {provider !== "tronergy" && (
              <Field label={t.wallet.apiSecret}>
                <input className="a-input a-mono" type="password" autoComplete="off" value={secret} onChange={(ev) => setSecret(ev.target.value)} placeholder={e.has_key && e.provider === provider ? "••••••••" : ""} />
              </Field>
            )}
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

// ---- collection journal ----------------------------------------------------------------

/** Every transfer from the server's addresses to the owner's, the newest first. Color only where something is not done yet. */
export function SweepJournal({ count, rules, reload }: { count: Wallet["sweeps"]; rules: Rules; reload: () => void }) {
  const { t, lang } = useI18n();
  const s = useSession();
  const [filter, setFilter] = useState<"all" | "review" | "open">("all");
  // Five at first: the log shares the page with the coins.
  const list = usePages((before) => api.sweeps({ status: filter === "all" ? undefined : filter, limit: before ? 50 : 5, before }), [filter]);
  // The same number the server compares with: sweepThresholdCents.
  const mins = TOKEN_NETS.filter((n) => rules.enabledNetworks.includes(n)).map((n) => `${usd(cents(rules.sweepMinCents[n] ?? rules.minAmountCents[n])).replace(/\.00$/, "")} ${chainOf(n)}`);
  const recheck = async (id: string) => {
    await api.recheckSweep(id).catch(() => undefined);
    void list.reload();
    reload();
  };
  return (
    <Card
      id="log"
      title={t.wallet.journal}
      className="is-flush a-wlog"
      aside={
        count.total > 0 && (
          <Segmented
            label={t.wallet.journal}
            value={filter}
            onChange={setFilter}
            options={[
              { value: "all", label: t.wallet.jAll },
              { value: "review", label: count.review ? `${t.wallet.jReview} · ${count.review}` : t.wallet.jReview },
              { value: "open", label: count.open ? `${t.wallet.jOpen} · ${count.open}` : t.wallet.jOpen },
            ]}
          />
        )
      }
    >
      <Async load={list}>
        {(rows) =>
          rows.length ? (
            <div className="a-table a-sweep-table" role="table">
              <div className="a-tr a-th" role="row">
                <span />
                <span>{t.col.time}</span>
                <span>{t.col.txOrAddress}</span>
                <span className="r">{t.col.gas}</span>
                <span className="r">{t.col.amount}</span>
                <span className="r">{t.col.status}</span>
              </div>
              {rows.map((x) => {
                const prefix = s.networks?.explorer_tx[x.network];
                const hash = x.transfer_tx ?? x.gas_tx; // the gas goes first
                const tx = hash && txUrl(prefix, hash);
                const gasTx = x.gas_tx && txUrl(prefix, x.gas_tx);
                const gas = x.gas_spent ? `${gasAmount(x.gas_spent)} ${gasCoin(x.network)}` : "";
                return (
                  <div key={x.id} className="a-tr" role="row" title={x.error ?? `${coinOf(x.network)} · ${x.address}`}>
                    <span>
                      <NetIcon id={x.network} size={20} />
                    </span>
                    <span className="a-time a-sec">{dt(x.created_at, lang)}</span>
                    <span className="a-mono">{tx ? <ExtLink href={tx}>{shortHash(hash!)}</ExtLink> : <span className="a-sec">{shortAddr(x.address)}</span>}</span>
                    <span className="r a-sec">{gas && gasTx ? <ExtLink href={gasTx}>{gas}</ExtLink> : gas}</span>
                    <span className="r a-num">{coin(x.amount)} USDT</span>
                    <span className="r">
                      {x.status === "review" ? (
                        <button type="button" className="a-btn xs" onClick={() => void recheck(x.id)}>
                          {t.dec.recheckShort}
                        </button>
                      ) : (
                        <span className={x.status === "gas" ? "a-amb" : "a-sec"}>{t.wallet.jStatus[x.status]}</span>
                      )}
                    </span>
                  </div>
                );
              })}
            </div>
          ) : (
            <Empty title={t.wallet.jEmpty} text={t.wallet.jEmptyText} />
          )
        }
      </Async>
      <More list={list} className="a-btn sm" />
      {list.data?.some((x) => x.status === "gas") && <p className="a-hint">{t.wallet.jGasNote}</p>}
      {list.data?.some((x) => x.status === "review") && <p className="a-hint">{t.wallet.jReviewNote}</p>}
      {mins.length > 0 && list.data?.some((x) => x.status === "skipped") && (
        <p className="a-hint">
          {t.wallet.jNote(mins.join(", "))}{" "}
          <Link to="/admin/settings/rules#sweep-min" className="a-link">
            {t.wallet.edit}
          </Link>
        </p>
      )}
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
                  <NetLabel id={n} />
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
