import { useEffect, useState } from "react";
import { api, type Energy, type EnergyProvider, type NetworkId, type Reauth, type Sweep, type Wallet } from "../api";
import { addressUrl, assetOf, cents, coin, dt, gasAmount, isEvm, isTron, netShort, shortAddr, shortHash, toCents, TOKEN_NETS, txUrl, usd } from "../fmt";
import { writeClipboard } from "../../clipboard";
import { NetIcon, netColor } from "../../NetIcon";
import { NetLabel } from "../NetworkMode";
import { useSession } from "../session";
import {
  Addr,
  Async,
  Badge,
  Card,
  Cmd,
  CopyButton,
  Empty,
  Ends,
  ExtLink,
  Field,
  FormError,
  How,
  Modal,
  QrCode,
  ReauthField,
  ReauthModal,
  reauthFilled,
  Segmented,
  Spinner,
  Switch,
  useAction,
  useI18n,
  useLoad,
  useT,
} from "../ui";
import { sweepTone } from "../pages/Invoice";
import { GasLine } from "../pages/Health";

export function WalletSettings() {
  const load = useLoad(() => api.wallet(), []);
  return (
    <Async load={load}>
      {(w) => (
        <div className="a-col">
          <WalletBody w={w} reload={() => void load.reload()} />
        </div>
      )}
    </Async>
  );
}

function WalletBody({ w, reload }: { w: Wallet; reload: () => void }) {
  const t = useT();
  const s = useSession();
  const enabled = s.networks?.enabled ?? ["usdt_trc20", "usdt_bep20"];
  return (
    <>
      <How>{t.wallet.how}</How>
      <MoneyCard w={w} reload={reload} coins={[...TOKEN_NETS, ...(["btc", "ltc"] as const).filter((c) => enabled.includes(c) || w.xpubs[c] || w.received.some((r) => r.network === c))]} />
      <GasCard w={w} />
      <EnergyCard />
      <SweepJournal sweeps={w.sweeps} reload={reload} />
      <WithdrawCard />
    </>
  );
}

// ---- where the money goes ------------------------------------------------------------

/** Every coin in one list: what came through SudoPay and the address (or public key) it goes to. */
function MoneyCard({ w, reload, coins }: { w: Wallet; reload: () => void; coins: NetworkId[] }) {
  const t = useT();
  const [editing, setEditing] = useState<NetworkId | null>(null);
  const got = (n: NetworkId) => w.received.find((r) => r.network === n);
  const paid = coins.filter((n) => Number(got(n)?.usd ?? 0) > 0);
  const total = w.received.reduce((sum, r) => sum + (toCents(r.usd) ?? 0), 0);
  return (
    <Card title={t.wallet.collectTitle}>
      {total > 0 && (
        <div className="a-money-total">
          <span className="a-big">{usd(cents(total))}</span>
          <span className="a-sec">{t.wallet.received}</span>
        </div>
      )}
      {paid.length > 1 && (
        <div className="a-money-bar" aria-hidden>
          {paid.map((n) => (
            <span key={n} style={{ flexGrow: Number(got(n)!.usd), background: netColor(n) }} />
          ))}
        </div>
      )}
      <div className="a-money">
        {coins.map((n) => {
          const key = n === "btc" || n === "ltc" ? w.xpubs[n]?.xpub : undefined;
          const to = key ?? w.collect[n] ?? null;
          const r = got(n);
          return (
            <div key={n} className="a-money-row">
              <NetIcon id={n} size={32} />
              <div className="a-money-main">
                <span className="a-money-name">{n === "usdt_trc20" ? "USDT · TRON" : n === "usdt_bep20" ? "USDT · BSC" : netShort(n)}</span>
                {to ? <Destination value={to} label={key ? t.wallet.key : null} /> : <span className="a-hint">{t.wallet.notSet}</span>}
              </div>
              {r && (
                <div className="a-money-sum">
                  <span className="a-mono a-num">
                    {coin(r.amount)} {assetOf(n)}
                  </span>
                  {r.on_way ? (
                    <span className="a-hint a-money-way">{t.wallet.onWay(coin(r.on_way))}</span>
                  ) : (
                    <span className="a-hint">
                      {TOKEN_NETS.includes(n) ? "" : `≈ ${usd(r.usd)} · `}
                      {t.wallet.payments(r.payments)}
                    </span>
                  )}
                </div>
              )}
              <button type="button" className="a-btn sm" onClick={() => setEditing(n)}>
                {to ? t.wallet.change : t.wallet.set}
              </button>
            </div>
          );
        })}
      </div>
      <p className="a-hint">{t.wallet.collectText}</p>
      {editing === "btc" || editing === "ltc" ? (
        <XpubModal coin={editing} onClose={() => setEditing(null)} onDone={reload} />
      ) : (
        editing && <ChangeAddressModal network={editing} current={w.collect[editing] ?? null} onClose={() => setEditing(null)} onDone={reload} />
      )}
    </Card>
  );
}

/** Short until pressed; a press shows the whole address and copies it. */
function Destination({ value, label }: { value: string; label: string | null }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const id = setTimeout(() => setCopied(false), 1800);
    return () => clearTimeout(id);
  }, [copied]);
  return (
    <button
      type="button"
      className="a-money-to"
      title={t.copy}
      aria-expanded={open}
      onClick={() => {
        if (!open) {
          void writeClipboard(value);
          setCopied(true);
        }
        setOpen(!open);
      }}
    >
      {label && <span>{label} </span>}
      <span className="a-mono">{open ? value : `${value.slice(0, label ? 8 : 4)}…${value.slice(-4)}`}</span>
      <span className="a-money-copied" aria-live="polite">
        {copied && t.copied}
      </span>
    </button>
  );
}

function ChangeAddressModal({ network, current, onClose, onDone }: { network: NetworkId; current: string | null; onClose: () => void; onDone: () => void }) {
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
        <p className="a-hint">{t.wallet.changeNote}</p>
        <FormError error={act.error} />
        <div className="a-row a-end">
          <button type="button" className="a-btn" onClick={onClose}>
            {t.cancel}
          </button>
          <button type="submit" className="a-btn primary" disabled={act.busy || !formatOk || !reauthFilled(r, s.twoFa)}>
            {act.busy && <Spinner />}
            {t.wallet.changeSubmit}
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

function XpubModal({ coin: c, onClose, onDone }: { coin: "btc" | "ltc"; onClose: () => void; onDone: () => void }) {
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
            {t.save}
          </button>
        </div>
      </form>
    </Modal>
  );
}

const gasCoin = (n: NetworkId) => (n === "usdt_trc20" ? "TRX" : "BNB");

// ---- gas wallet ----------------------------------------------------------------------

function GasCard({ w }: { w: Wallet }) {
  const t = useT();
  const s = useSession();
  const [qr, setQr] = useState<string | null>(null);
  const enabled = s.networks?.enabled ?? TOKEN_NETS;
  const gas = useLoad(() => api.gas(), []);
  return (
    <Card title={t.wallet.gasTitle} id="gas">
      <p className="a-text a-sec">{t.wallet.gasText}</p>
      <div className="a-kvs">
        {TOKEN_NETS.filter((n) => enabled.includes(n)).map((n) => {
          const address = n === "usdt_trc20" ? w.gas.tron : w.gas.evm;
          const url = addressUrl(s.networks?.explorer_tx[n], address);
          const g = gas.data?.data.find((x) => x.network === n);
          const spent = w.spent.find((x) => x.network === n);
          return (
            <div key={n} className="a-kv a-kv-wide">
              <span className="a-kv-k">
                <NetLabel id={n}>{n === "usdt_trc20" ? t.wallet.gasTron : t.wallet.gasBsc}</NetLabel>
              </span>
              <span className="a-kv-v a-stack-sm">
                {g ? <GasLine g={g} /> : gas.loading && <Spinner />}
                {g && <span className="a-hint">{t.wallet.gasPer(gasAmount(g.per), g.coin, g.first)}</span>}
                {spent && <span className="a-hint">{t.wallet.gasSpent(`${gasAmount(spent.gas)} ${gasCoin(n)}`, spent.usd, spent.collections)}</span>}
                <Addr value={address} />
                <span className="a-row a-wrap a-gap-sm">
                  <CopyButton text={address} className="a-btn xs" />
                  <button type="button" className="a-btn xs" onClick={() => setQr(address)}>
                    QR
                  </button>
                  {url && <ExtLink href={url}>{t.health.balanceInExplorer}</ExtLink>}
                </span>
              </span>
            </div>
          );
        })}
      </div>
      <p className="a-hint">{t.wallet.gasHow}</p>
      <Modal open={!!qr} onClose={() => setQr(null)} title={t.wallet.gasTitle}>
        {qr && (
          <div className="a-stack a-center-col">
            <QrCode value={qr} size={200} label={qr} />
            <Addr value={qr} />
          </div>
        )}
      </Modal>
    </Card>
  );
}

// ---- TRON energy rental ---------------------------------------------------------------

const PROVIDER_SITES: Record<EnergyProvider, string> = { catfee: "https://catfee.io", tronpool: "https://tronpoolenergy.com" };

/** One rental, about: the same number as in the text below the form. */
const RENT_TRX = 3;

function EnergyCard() {
  const load = useLoad(() => api.energy(), []);
  return (
    <Async load={load}>
      {(e) => <EnergyForm key={`${e.provider}:${e.enabled}:${e.has_key}`} e={e} onSaved={(n) => load.setData({ ...e, ...n })} />}
    </Async>
  );
}

function EnergyForm({ e, onSaved }: { e: Energy; onSaved: (e: Energy) => void }) {
  const t = useT();
  const s = useSession();
  const [mode, setMode] = useState<"burn" | "rent">(e.enabled ? "rent" : "burn");
  const [provider, setProvider] = useState<EnergyProvider>(e.provider);
  const [key, setKey] = useState("");
  const [secret, setSecret] = useState("");
  const [max, setMax] = useState(e.max_trx);
  const [saved, setSaved] = useState(false);
  const act = useAction();
  const available = (id: EnergyProvider) => e.providers?.find((p) => p.id === id)?.available ?? true;
  useEffect(() => {
    if (!saved) return;
    const id = setTimeout(() => setSaved(false), 2500);
    return () => clearTimeout(id);
  }, [saved]);

  const save = async () => {
    const body =
      mode === "burn"
        ? { enabled: false }
        : { enabled: true, provider, max_trx: max.trim(), ...(key.trim() ? { api_key: key.trim() } : {}), ...(secret.trim() ? { api_secret: secret.trim() } : {}) };
    const next = await act.run(() => api.saveEnergy(body));
    if (next) {
      onSaved(next);
      setSaved(true);
    }
  };

  return (
    <Card title={t.wallet.energyTitle} id="energy">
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
                  {e.balance_trx && <span className="a-sec"> · {t.health.gasLasts(Math.floor(Number(e.balance_trx) / RENT_TRX))}</span>}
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
        {saved && <span className="a-grn">{t.saved}</span>}
        <button type="button" className="a-btn primary" disabled={act.busy} onClick={() => void save()}>
          {act.busy && <Spinner />}
          {t.save}
        </button>
      </div>
    </Card>
  );
}

// ---- collection journal ----------------------------------------------------------------

function SweepJournal({ sweeps, reload }: { sweeps: Sweep[]; reload: () => void }) {
  const { t, lang } = useI18n();
  const s = useSession();
  const [filter, setFilter] = useState<"all" | "review" | "open">("all");
  const review = sweeps.filter((x) => x.status === "review");
  const open = sweeps.filter((x) => x.status === "gas" || x.status === "transfer");
  const rows = filter === "review" ? review : filter === "open" ? open : sweeps;
  return (
    <Card
      title={t.wallet.journal}
      id="sweeps"
      className="is-flush"
      aside={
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
      }
    >
      {rows.length ? (
        <div className="a-table a-sweep-table" role="table">
          <div className="a-tr a-th" role="row">
            <span>{t.col.time}</span>
            <span>{t.wallet.jFrom}</span>
            <span className="r">{t.col.amount}, USDT</span>
            <span>{t.wallet.jGas}</span>
            <span>{t.wallet.jTransfer}</span>
            <span>{t.col.status}</span>
          </div>
          {rows.map((x) => {
            const prefix = s.networks?.explorer_tx[x.network];
            const tx = x.transfer_tx ? txUrl(prefix, x.transfer_tx) : null;
            return (
              <div key={x.id} className="a-tr" role="row" title={x.error ?? undefined}>
                <span className="a-mono a-sec">{dt(x.created_at, lang)}</span>
                <span className="a-mono">{shortAddr(x.address)}</span>
                <span className="r">
                  <span className="a-num">{coin(x.amount)}</span>
                  <span className="a-unit">
                    <NetLabel id={x.network}>{netShort(x.network)}</NetLabel>
                  </span>
                </span>
                <span className="a-sec a-mono">{x.gas_spent ? `${gasAmount(x.gas_spent)} ${gasCoin(x.network)}` : "—"}</span>
                <span className="a-mono">{tx ? <ExtLink href={tx}>{shortHash(x.transfer_tx!)}</ExtLink> : "—"}</span>
                <span>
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
      <p className="a-hint a-pad">{t.wallet.jNote}</p>
    </Card>
  );
}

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

// ---- withdraw everything --------------------------------------------------------------------

function WithdrawCard() {
  const t = useT();
  const s = useSession();
  const [asking, setAsking] = useState(false);
  const [started, setStarted] = useState(false);
  return (
    <Card title={t.wallet.withdrawTitle}>
      <p className="a-text a-sec">{t.wallet.withdrawText}</p>
      <div className="a-row a-wrap">
        <button type="button" className="a-btn" onClick={() => setAsking(true)} disabled={started}>
          {t.wallet.withdrawTitle}
        </button>
        {started && <span className="a-grn">{t.wallet.withdrawStarted}</span>}
      </div>
      <p className="a-hint">{t.wallet.rescueHint}</p>
      <Cmd cmd="docker exec sudopay rescue" />
      <p className="a-hint">{t.wallet.exportHint}</p>
      <Cmd cmd={`docker exec sudopay rescue export-key ${t.wallet.addressPlaceholder}`} />
      <p className="a-hint">{t.wallet.btcRescue}</p>
      <ReauthModal
        open={asking}
        onClose={() => setAsking(false)}
        title={t.wallet.withdrawTitle}
        text={t.wallet.withdrawConfirm}
        confirmLabel={t.wallet.withdrawGo}
        twoFa={s.twoFa}
        onConfirm={async (r) => {
          await api.withdrawAll(r);
          setAsking(false);
          setStarted(true);
        }}
      />
    </Card>
  );
}
