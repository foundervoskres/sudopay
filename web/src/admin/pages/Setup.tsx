import { useEffect, useRef, useState, type ReactNode } from "react";
import { api, ApiError, type NetworkId, type Networks, type Reauth } from "../api";
import { cents, coinOf, isEvm, isTron, NETWORK_ORDER, TOKEN_NETS } from "../fmt";
import { navigate } from "../router";
import { Addr, Badge, Callout, Cmd, CopyButton, Ends, ExtLink, Field, FormError, Loading, QrCode, ReauthField, reauthFilled, Spinner, Switch, useAction, useI18n, useT } from "../ui";
import { Splash } from "../../Splash";
import { AuthFrame } from "./AuthFrame";
import { TwoFaSetup } from "../settings/Access";
import { ShowWords } from "../settings/Backup";
import { WordCheck, WordGrid } from "../words";
import { CoinName } from "./Wallet";
import { gasCoin, needsType } from "./WalletParts";
import { NetIcon } from "../../NetIcon";
import { ModeSwitch, NetLabel } from "../NetworkMode";
import { TestnetCoins } from "../TestnetCoins";
import { IcCheck, IcCode, IcGas, IcInvoices, IcWallet } from "../icons";
import { OwnServer, useCloud } from "../hosting";

type Step = "code" | "owner" | "wallet" | "done";
const STEPS: Step[] = ["code", "owner", "wallet", "done"];
const KEY = "sudopay:setup";

interface Saved {
  step: Step;
  ownerCreated: boolean;
  username: string;
  twoFa: boolean;
  selected: NetworkId[];
}

const loadSaved = (): Saved | null => {
  try {
    return JSON.parse(sessionStorage.getItem(KEY) ?? "null") as Saved | null;
  } catch {
    return null;
  }
};
const save = (s: Saved | null) => {
  try {
    if (s) sessionStorage.setItem(KEY, JSON.stringify(s));
    else sessionStorage.removeItem(KEY);
  } catch {
    /* private mode */
  }
};

/** A link with the install code in it (/setup#code=...) skips the first step. After the # it never reaches a server log. */
const codeFromLink = () => new URLSearchParams(window.location.hash.slice(1)).get("code") ?? "";

const isHttp = () => window.location.protocol === "http:" && !["localhost", "127.0.0.1", "[::1]"].includes(window.location.hostname);

export function Setup() {
  const t = useT();
  const [state, setState] = useState<Saved | null>(null);
  const [restore, setRestore] = useState(false);
  const [code, setCode] = useState(codeFromLink);
  const [codeError, setCodeError] = useState<string | null>(null);
  /** Kept in memory only, for the wallet step's confirmation. */
  const password = useRef("");

  useEffect(() => {
    document.title = `${t.setup.title} — SudoPay`;
  }, [t]);

  useEffect(() => {
    (async () => {
      const saved = loadSaved();
      const needed = await api.setupNeeded().then((r) => r.needed, () => true);
      if (needed) {
        save(null);
        setState({ step: codeFromLink() ? "owner" : "code", ownerCreated: false, username: "", twoFa: false, selected: [] });
        return;
      }
      const me = await api.me().catch(() => null);
      if (me && saved && saved.ownerCreated) setState({ ...saved, step: STEPS.includes(saved.step) ? saved.step : "wallet" });
      else navigate(me ? "/admin" : "/login", { replace: true });
    })();
  }, []);

  const go = (patch: Partial<Saved>) => {
    setState((cur) => {
      const next = { ...cur!, ...patch };
      save(next);
      return next;
    });
    window.scrollTo(0, 0);
  };

  if (!state) return <Splash />;

  const idx = STEPS.indexOf(state.step);
  return (
    <AuthFrame size="wide" top={<span className="a-sec">· {t.setup.title}</span>}>
      {isHttp() && (
        <div className="a-banner a-banner-full">
          <p className="a-banner-text">
            <b>{t.banner.httpTitle}</b> {t.setup.httpNote}
          </p>
        </div>
      )}
      {!restore && (
        <ol className="a-wsteps" aria-label={t.setup.title}>
          {STEPS.map((s, i) => (
            <li key={s} className={i < idx ? "is-done" : i === idx ? "is-on" : ""} aria-current={i === idx ? "step" : undefined}>
              <i />
              <span>
                {i < idx && <IcCheck />}
                {t.setup.steps[s]}
              </span>
            </li>
          ))}
        </ol>
      )}
      <div className="a-wcard">
        {restore ? (
          <RestoreStep code={code} setCode={setCode} onBack={() => setRestore(false)} />
        ) : state.step === "code" ? (
          <CodeStep
            code={code}
            setCode={setCode}
            error={codeError}
            onNext={() => {
              setCodeError(null);
              go({ step: "owner" });
            }}
            onRestore={() => setRestore(true)}
          />
        ) : state.step === "owner" ? (
          <OwnerStep
            state={state}
            code={code}
            password={password.current}
            onBadCode={(msg) => {
              setCodeError(msg);
              go({ step: "code" });
            }}
            onCreated={(username, pw) => {
              password.current = pw;
              go({ ownerCreated: true, username });
            }}
            onTwoFa={() => go({ twoFa: true })}
            onNext={() => go({ step: "wallet" })}
            onRestore={() => setRestore(true)}
          />
        ) : state.step === "wallet" ? (
          <WalletStep state={state} password={password.current} onNext={(selected) => go({ step: "done", selected })} onBack={() => go({ step: "owner" })} />
        ) : (
          <DoneStep
            selected={state.selected}
            twoFa={state.twoFa}
            onBack={() => go({ step: "wallet" })}
            onFinish={() => {
              save(null);
              navigate("/admin", { replace: true });
            }}
          />
        )}
      </div>
    </AuthFrame>
  );
}

function StepHead({ title, text }: { title: string; text?: string }) {
  return (
    <header className="a-whead">
      <h1 className="a-h1">{title}</h1>
      {text && <p className="a-sec">{text}</p>}
    </header>
  );
}

/** Step footer. The next button submits the step's form; `plain` = no form around, it just calls `next`. */
function Nav({
  onBack,
  next,
  nextLabel,
  disabled,
  busy,
  extra,
  plain,
}: {
  onBack?: () => void;
  next?: () => void;
  nextLabel?: string;
  disabled?: boolean;
  busy?: boolean;
  extra?: ReactNode;
  plain?: boolean;
}) {
  const t = useT();
  return (
    <footer className="a-wnav">
      {onBack ? (
        <button type="button" className="a-btn" onClick={onBack}>
          {t.back}
        </button>
      ) : (
        <span />
      )}
      <div className="a-row a-gap-sm">
        {extra}
        {next && (
          <button type={plain ? "button" : "submit"} onClick={plain ? next : undefined} className="a-btn primary" disabled={disabled || busy}>
            {busy && <Spinner />}
            {nextLabel ?? t.next}
          </button>
        )}
      </div>
    </footer>
  );
}

// ---- 0. install code ------------------------------------------------------------------------

function CodeStep({ code, setCode, error, onNext, onRestore }: { code: string; setCode: (c: string) => void; error: string | null; onNext: () => void; onRestore: () => void }) {
  const t = useT();
  const cloud = useCloud();
  return (
    <form
      className="a-stack-lg"
      onSubmit={(e) => {
        e.preventDefault();
        if (code.trim()) onNext();
      }}
    >
      <StepHead title={t.setup.codeTitle} text={cloud ? t.cloud.codeText : t.setup.codeText} />
      <Field label={t.setup.code} error={error}>
        <input className="a-input a-mono a-code-input" value={code} onChange={(e) => setCode(e.target.value)} autoFocus autoComplete="off" spellCheck={false} />
      </Field>
      <OwnServer>
        <div className="a-stack-sm">
          <span className="a-hint">{t.setup.codeWhere}</span>
          <Cmd cmd="docker logs sudopay 2>&1 | grep -A1 'install code'" />
        </div>
      </OwnServer>
      <p className="a-text">
        {t.setup.moving}{" "}
        <button type="button" className="a-link-btn" onClick={onRestore}>
          {t.setup.restore}
        </button>
      </p>
      <Nav next={onNext} disabled={!code.trim()} />
    </form>
  );
}

// ---- 1. owner + 2FA -------------------------------------------------------------------------

function OwnerStep({
  state,
  code,
  password,
  onBadCode,
  onCreated,
  onTwoFa,
  onNext,
  onRestore,
}: {
  state: Saved;
  code: string;
  password: string;
  onBadCode: (msg: string) => void;
  onCreated: (username: string, password: string) => void;
  onTwoFa: () => void;
  onNext: () => void;
  onRestore: () => void;
}) {
  const t = useT();
  const [username, setUsername] = useState("owner");
  const [pw, setPw] = useState("");
  const [pw2, setPw2] = useState("");
  const [setup, setSetup] = useState<{ secret: string; otpauth_url: string } | null>(null);
  const [skipped, setSkipped] = useState(false);
  const [r, setR] = useState<Reauth>({});
  const reauth: Reauth = password ? { password } : r;
  const act = useAction();
  const twoFaAct = useAction();
  const cloud = useCloud();

  if (!state.ownerCreated) {
    const short = pw.length > 0 && pw.length < 10;
    const mismatch = pw2.length > 0 && pw2 !== pw;
    return (
      <form
        className="a-stack-lg"
        onSubmit={async (e) => {
          e.preventDefault();
          const ok = await act.run(async () => {
            try {
              return await api.setup({ code: code.trim(), username: username.trim(), password: pw });
            } catch (err) {
              if (err instanceof ApiError && err.code === "invalid_setup_code") {
                onBadCode(t.err.invalid_setup_code);
                return undefined;
              }
              throw err;
            }
          });
          if (ok) onCreated(username.trim(), pw);
        }}
      >
        <StepHead title={t.setup.ownerTitle} text={cloud ? t.cloud.ownerText : t.setup.ownerText} />
        <p className="a-text">
          {t.setup.moving}{" "}
          <button type="button" className="a-link-btn" onClick={onRestore}>
            {t.setup.restore}
          </button>
        </p>
        <div className="a-form-grid">
          <Field label={t.login.username}>
            <input className="a-input" autoComplete="username" value={username} onChange={(e) => setUsername(e.target.value)} required maxLength={64} />
          </Field>
          <span className="a-desk-spacer" />
          <Field label={t.login.password} hint={t.access.passwordRule} error={short ? t.access.passwordRule : null}>
            <input className="a-input" type="password" autoComplete="new-password" value={pw} onChange={(e) => setPw(e.target.value)} required autoFocus />
          </Field>
          <Field label={t.access.repeat} error={mismatch ? t.access.mismatch : null}>
            <input className="a-input" type="password" autoComplete="new-password" value={pw2} onChange={(e) => setPw2(e.target.value)} required />
          </Field>
        </div>
        <FormError error={act.error} />
        <Nav next={() => undefined} nextLabel={t.setup.createOwner} disabled={!username.trim() || pw.length < 10 || pw !== pw2} busy={act.busy} />
      </form>
    );
  }

  return (
    <div className="a-stack-lg">
      <StepHead title={t.setup.ownerTitle} />
      <p className="a-note-ok">
        <IcCheck /> {t.setup.ownerCreated(state.username)}
      </p>
      <section className="a-wblock">
        <div className="a-row a-between a-wrap">
          <span className="a-strong">{t.setup.twoFaTitle}</span>
          {state.twoFa ? <Badge tone="green">{t.access.on}</Badge> : <Badge tone="green">{t.setup.recommended}</Badge>}
        </div>
        {state.twoFa ? (
          <p className="a-sec">{t.setup.twoFaOn}</p>
        ) : setup ? (
          <TwoFaSetup setup={setup} onEnabled={onTwoFa} />
        ) : (
          <>
            <p className="a-sec">{t.setup.twoFaText}</p>
            <StepReauth twoFa={false} password={password} value={r} onChange={setR} />
            <FormError error={twoFaAct.error} />
            <div className="a-row a-wrap">
              <button
                type="button"
                className="a-btn primary"
                disabled={twoFaAct.busy || !reauthFilled(reauth, false)}
                onClick={async () => {
                  const s = await twoFaAct.run(() => api.twoFaSetup(reauth));
                  if (s) setSetup(s);
                }}
              >
                {twoFaAct.busy && <Spinner />}
                {t.setup.twoFaNow}
              </button>
              {!skipped && (
                <button type="button" className="a-btn" onClick={() => setSkipped(true)}>
                  {t.setup.twoFaSkip}
                </button>
              )}
            </div>
          </>
        )}
      </section>
      {skipped && !state.twoFa && <Callout title={t.setup.no2faTitle} what={t.banner.twoFaText} todo={t.setup.no2faTodo} />}
      <Nav next={onNext} plain disabled={!state.twoFa && !skipped && !setup} />
    </div>
  );
}

// ---- 2. coins and where their money goes ----------------------------------------------------

type Values = { usdt_trc20: string; usdt_bep20: string; btc: string; ltc: string };
const isKeyCoin = (n: NetworkId): n is "btc" | "ltc" => n === "btc" || n === "ltc";

/** The same coins and the same mode switch as on the Wallet page: switch a coin on, say where its money goes. */
function WalletStep({ state, password, onNext, onBack }: { state: Saved; password: string; onNext: (selected: NetworkId[]) => void; onBack: () => void }) {
  const t = useT();
  const twoFa = state.twoFa;
  const cloud = useCloud();
  const [nets, setNets] = useState<Networks | null>(null);
  const [selected, setSelected] = useState<NetworkId[]>(state.selected);
  const [creating, setCreating] = useState(false);
  const [v, setV] = useState<Values>({ usdt_trc20: "", usdt_bep20: "", btc: "", ltc: "" });
  const [r, setR] = useState<Reauth>({});
  const [errors, setErrors] = useState<Partial<Record<NetworkId, unknown>>>({});
  const [first, setFirst] = useState<Partial<Record<"btc" | "ltc", string[]>> | null>(null);
  const [busy, setBusy] = useState(false);
  const act = useAction();

  useEffect(() => {
    api.networks().then((n) => {
      setNets(n);
      if (!state.selected.length) setSelected(n.enabled);
    }, act.setError);
    // Back from the last step: what was saved is still in the fields.
    api.wallet().then((w) => setV({ usdt_trc20: w.collect.usdt_trc20 ?? "", usdt_bep20: w.collect.usdt_bep20 ?? "", btc: w.xpubs.btc?.xpub ?? "", ltc: w.xpubs.ltc?.xpub ?? "" }), () => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  if (!nets) return act.error ? <FormError error={act.error} /> : <Loading />;

  const here = (id: NetworkId) => !!nets.available.find((n) => n.id === id)?.released;
  // Litecoin stays picked while test mode is on, but goes no further than this step.
  const sel = selected.filter(here);
  const toggle = (id: NetworkId, on: boolean) => setSelected(on ? NETWORK_ORDER.filter((n) => n === id || selected.includes(n)) : selected.filter((n) => n !== id));
  const valid = (n: NetworkId) => (n === "usdt_trc20" ? isTron(v[n]) : n === "usdt_bep20" ? isEvm(v[n]) : v[n].trim().length >= 20);
  const reauth: Reauth = !twoFa && password ? { password } : r;

  // Whoever comes to the hosting rarely has an xpub at hand: there the button comes before the fields.
  const create = (
    <div className="a-row a-between a-wrap">
      <span className="a-sec">{t.setup.noWallet}</span>
      <button type="button" className="a-link-btn a-strong" onClick={() => setCreating(true)}>
        {t.setup.createHere}
      </button>
    </div>
  );

  if (first) return <FirstAddresses first={first} onNext={() => onNext(sel)} />;
  if (creating) return <CreateWallet sel={sel} testnet={nets.testnet} twoFa={twoFa} password={password} onNext={() => onNext(sel)} onBack={() => setCreating(false)} />;

  return (
    <form
      className="a-stack-lg"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        const res = await saveWallet(sel, v, reauth);
        setBusy(false);
        setErrors(res.errors);
        if (Object.keys(res.errors).length) return;
        if (Object.keys(res.first).length) setFirst(res.first);
        else onNext(sel);
      }}
    >
      <StepHead title={t.setup.whereMoney} text={t.setup.whereMoneyText} />
      <div className="a-stack-sm">
        <ModeSwitch
          testnet={nets.testnet}
          disabled={act.busy}
          onChange={async (on) => {
            const ok = await act.run(() => api.saveNetworks({ testnet: on }));
            if (ok) setNets(await api.networks());
          }}
        />
        {nets.testnet && <p className="a-hint">{t.nets.testNote}</p>}
      </div>
      {!!sel.length && cloud && create}
      <section className="a-wblock a-scoins">
        {NETWORK_ORDER.map((n) => {
          const on = here(n) && selected.includes(n);
          return (
            <div key={n} className={`a-scoin${here(n) ? "" : " is-off"}`}>
              <div className="a-scoin-head">
                <NetIcon id={n} size={32} />
                <div className="a-wcoin-name">
                  <CoinName id={n} />
                  {!on && <span className="a-sub">{!here(n) ? t.nets.subTest[n] : isKeyCoin(n) ? t.setup.needsKey : t.setup.needsAddress}</span>}
                </div>
                <Switch label={t.wallet.accept(coinOf(n))} checked={on} disabled={!here(n)} onChange={(x) => toggle(n, x)} />
              </div>
              {on && (
                <Field
                  label={n === "usdt_trc20" ? t.setup.tronAddress : n === "usdt_bep20" ? t.setup.bscAddress : t.setup.keyField}
                  hint={isKeyCoin(n) ? t.setup.xpubText : undefined}
                  error={errors[n] ? <ErrLine err={errors[n]} /> : v[n] && !valid(n) && !isKeyCoin(n) ? (n === "usdt_trc20" ? t.wallet.notTron : t.wallet.notBsc) : null}
                >
                  {isKeyCoin(n) ? (
                    <textarea className="a-input a-mono a-textarea" rows={2} value={v[n]} onChange={(e) => setV({ ...v, [n]: e.target.value })} placeholder={nets.testnet ? "tpub… / vpub…" : "xpub… / zpub…"} spellCheck={false} />
                  ) : (
                    <input className="a-input a-mono" value={v[n]} onChange={(e) => setV({ ...v, [n]: e.target.value })} placeholder={n === "usdt_trc20" ? "T…" : "0x…"} spellCheck={false} />
                  )}
                  {valid(n) && !isKeyCoin(n) && !errors[n] && (
                    <span className="a-fits">
                      <IcCheck /> {t.setup.fits(`${v[n].trim().slice(0, 4)}\u00a0…\u00a0${v[n].trim().slice(-4)}`)}
                    </span>
                  )}
                </Field>
              )}
            </div>
          );
        })}
      </section>
      <StepReauth twoFa={twoFa} password={password} value={r} onChange={setR} />
      <FormError error={act.error} />
      {sel.length ? (
        !cloud && create
      ) : (
        <p className="a-hint a-amb">{t.setup.pickOne}</p>
      )}
      <Nav onBack={onBack} next={() => undefined} disabled={!sel.length || !sel.every(valid) || !reauthFilled(reauth, twoFa)} busy={busy} />
    </form>
  );
}

/** Saves addresses and keys, then the chosen networks. Errors come back per network. */
async function saveWallet(sel: NetworkId[], v: Values, r: Reauth): Promise<{ errors: Partial<Record<NetworkId, unknown>>; first: Partial<Record<"btc" | "ltc", string[]>> }> {
  const errors: Partial<Record<NetworkId, unknown>> = {};
  const first: Partial<Record<"btc" | "ltc", string[]>> = {};
  for (const n of sel) {
    try {
      if (n === "btc" || n === "ltc") {
        const res = await api.setXpub({ network: n, xpub: v[n].trim(), ...(needsType(v[n]) ? { type: "p2wpkh" } : {}), ...r });
        first[n] = res.first_addresses;
      } else {
        await api.setCollect({ network: n, address: v[n].trim(), ...r });
      }
    } catch (err) {
      errors[n] = err;
      if (err instanceof ApiError && err.code === "reauth_failed") break;
    }
  }
  if (!Object.keys(errors).length) {
    try {
      await api.saveNetworks({ enabled: sel });
    } catch (err) {
      errors[sel[0]!] = err;
    }
  }
  return { errors, first };
}

function StepReauth({ twoFa, password, value, onChange }: { twoFa: boolean; password: string; value: Reauth; onChange: (r: Reauth) => void }) {
  if (!twoFa && password) return null;
  return <ReauthField twoFa={twoFa} value={value} onChange={onChange} />;
}

function ErrLine({ err }: { err: unknown }) {
  return <FormErrorInline err={err} />;
}
function FormErrorInline({ err }: { err: unknown }) {
  const t = useT();
  return <>{err instanceof ApiError ? ((t.err as Record<string, unknown>)[err.code] as string | undefined) ?? err.message : String(err)}</>;
}

function FirstAddresses({ first, onNext }: { first: Partial<Record<"btc" | "ltc", string[]>>; onNext: () => void }) {
  const t = useT();
  return (
    <form
      className="a-stack-lg"
      onSubmit={(e) => {
        e.preventDefault();
        onNext();
      }}
    >
      <StepHead title={t.setup.compareTitle} text={t.wallet.compareFirst} />
      {(Object.entries(first) as ["btc" | "ltc", string[]][]).map(([c, list]) => (
        <section key={c} className="a-wblock">
          <span className="a-strong">
            <NetLabel id={c} />
          </span>
          <ol className="a-first-addrs">
            {list.map((a) => (
              <li key={a}>
                <Addr value={a} />
              </li>
            ))}
          </ol>
        </section>
      ))}
      <Nav next={onNext} nextLabel={t.setup.matches} />
    </form>
  );
}

function CreateWallet({ sel, testnet, twoFa, password, onNext, onBack }: { sel: NetworkId[]; testnet: boolean; twoFa: boolean; password: string; onNext: () => void; onBack: () => void }) {
  const t = useT();
  const [words, setWords] = useState<string[] | null>(null);
  const [stage, setStage] = useState<"show" | "check" | "derived">("show");
  const [positions] = useState(() => {
    const s = new Set<number>();
    while (s.size < 3) s.add(1 + Math.floor((crypto.getRandomValues(new Uint32Array(1))[0]! / 2 ** 32) * 12));
    return [...s].sort((a, b) => a - b);
  });
  const [checkError, setCheckError] = useState<unknown>(null);
  const [derived, setDerived] = useState<Values | null>(null);
  const [r, setR] = useState<Reauth>({});
  const [errors, setErrors] = useState<Partial<Record<NetworkId, unknown>>>({});
  const [busy, setBusy] = useState(false);
  const reauth: Reauth = !twoFa && password ? { password } : r;

  useEffect(() => {
    void import("../wallet-gen").then((g) => setWords(g.newPhrase()));
  }, []);

  if (!words) return <Loading />;

  if (stage === "show") {
    return (
      <div className="a-stack-lg">
        <StepHead title={t.setup.writePhrase} text={t.setup.writePhraseText} />
        {isHttp() && <p className="a-callout-mini">{t.setup.createHttp}</p>}
        <section className="a-wblock">
          <div className="a-row a-between">
            <span className="a-strong">{t.setup.phraseLabel}</span>
            <Badge tone="amber">{t.setup.yourMoney}</Badge>
          </div>
          <WordGrid words={words} />
          <div className="a-row">
            <CopyButton text={words.join(" ")} label={t.setup.phraseCopy} className="a-btn" />
          </div>
          <p className="a-hint">{t.setup.phraseWarn}</p>
        </section>
        <Nav
          onBack={onBack}
          extra={
            <button type="button" className="a-btn primary" onClick={() => setStage("check")}>
              {t.setup.checkWords}
            </button>
          }
        />
      </div>
    );
  }

  if (stage === "check") {
    return (
      <div className="a-stack-lg">
        <StepHead title={t.setup.checkTitle} />
        <WordCheck
          positions={positions}
          error={checkError}
          submitLabel={t.wallet.check}
          onSubmit={async (answers) => {
            const ok = positions.every((p) => (answers[p] ?? "").trim().toLowerCase() === words[p - 1]);
            if (!ok) return setCheckError(new ApiError(400, "wrong_words", ""));
            setCheckError(null);
            const g = await import("../wallet-gen");
            const d = g.deriveWallet(words, testnet);
            setDerived({ usdt_trc20: d.tron, usdt_bep20: d.bsc, btc: d.btc, ltc: d.ltc });
            setStage("derived");
          }}
        />
        <Nav onBack={() => setStage("show")} />
      </div>
    );
  }

  const v = derived!;
  return (
    <form
      className="a-stack-lg"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        const res = await saveWallet(sel, v, reauth);
        setBusy(false);
        setErrors(res.errors);
        if (Object.keys(res.errors).length) return;
        setWords(null); // forget the phrase
        onNext();
      }}
    >
      <StepHead title={t.setup.derivedTitle} text={t.setup.derivedText} />
      <section className="a-wblock a-derived">
        {sel.map((n) => (
          <div key={n} className="a-derived-row">
            <NetIcon id={n} size={32} />
            <div className="a-stack-sm">
              <div>
                <p className="a-strong">{coinOf(n)}</p>
                <p className="a-hint">{n === "btc" || n === "ltc" ? t.setup.derivedKey : t.setup.derivedAddress}</p>
              </div>
              {n === "btc" || n === "ltc" ? <span className="a-addr">{v[n]}</span> : <Addr value={v[n]} />}
              {n === "usdt_trc20" && <p className="a-hint">{t.setup.checkInTrust(`${v[n].slice(0, 4)} … ${v[n].slice(-4)}`)}</p>}
              {errors[n] ? (
                <span className="a-field-error">
                  <ErrLine err={errors[n]} />
                </span>
              ) : null}
            </div>
          </div>
        ))}
      </section>
      <StepReauth twoFa={twoFa} password={password} value={r} onChange={setR} />
      <Nav onBack={onBack} next={() => undefined} nextLabel={t.setup.saveAddresses} disabled={!reauthFilled(reauth, twoFa)} busy={busy} />
    </form>
  );
}

// ---- 3. done --------------------------------------------------------------------------------

/** Three things to do next, none of them required. */
function DoneStep({ selected, twoFa, onBack, onFinish }: { selected: NetworkId[]; twoFa: boolean; onBack: () => void; onFinish: () => void }) {
  const { t } = useI18n();
  const [nets, setNets] = useState<Networks | null>(null);
  const [gasOpen, setGasOpen] = useState(false);
  const [key, setKey] = useState<string | null>(null);
  const [checkout, setCheckout] = useState<string | null>(null);
  const [written, setWritten] = useState(false);
  const cloud = useCloud();
  const tokens = TOKEN_NETS.filter((n) => selected.includes(n));
  /** The hosting keeps the BNB wallet filled. */
  const gas = tokens.filter((n) => !(cloud && n === "usdt_bep20"));
  const see = useAction();
  const keyAct = useAction();
  useEffect(() => {
    api.networks().then(setNets, () => undefined);
  }, []);

  const openCheckout = async () => {
    const tab = window.open("", "_blank"); // opened on the click itself, or the browser blocks it
    const inv = await see.run(async () => {
      const { rules } = await api.rules();
      const mins = rules.enabledNetworks.map((n) => rules.minAmountCents[n]);
      return api.createInvoice({ amount: cents(Math.max(100, Math.min(...mins))), description: t.setup.testInvoice });
    });
    if (!inv) return tab?.close();
    setCheckout(inv.checkout_url);
    if (tab) {
      tab.opener = null;
      tab.location.href = inv.checkout_url;
    }
  };

  return (
    <div className="a-stack-lg">
      <span className="a-done-ic" aria-hidden>
        <IcCheck />
      </span>
      <StepHead title={t.setup.doneTitle} text={t.setup.doneText(selected.map((n) => coinOf(n)).join(", "))} />
      <section className="a-wblock a-scoins">
        <NextThing
          icon={<IcInvoices />}
          title={t.setup.seeCheckout}
          text={t.setup.seeCheckoutText}
          action={
            checkout ? (
              <ExtLink href={checkout} className="a-btn sm">
                {t.setup.open}
              </ExtLink>
            ) : (
              <button type="button" className="a-btn sm" disabled={see.busy} onClick={() => void openCheckout()}>
                {see.busy && <Spinner />}
                {t.setup.open}
              </button>
            )
          }
        >
          <FormError error={see.error} />
        </NextThing>
        {tokens.length > 0 && (
          <NextThing
            icon={<IcWallet />}
            title={t.setup.wordsTitle}
            text={t.setup.wordsText}
            action={written ? <Badge tone="green">{t.backup.written}</Badge> : <ShowWords twoFa={twoFa} onConfirmed={() => setWritten(true)} className="a-btn sm" />}
          />
        )}
        {gas.length > 0 && cloud !== undefined && (
          <NextThing
            icon={<IcGas />}
            title={t.setup.gasTitle}
            text={t.setup.gasText(gas.map(gasCoin).join(t.setup.and))}
            action={
              <button type="button" className="a-btn sm" aria-expanded={gasOpen} disabled={!nets} onClick={() => setGasOpen(!gasOpen)}>
                {gasOpen ? t.setup.hide : t.setup.showAddresses}
              </button>
            }
          >
            {gasOpen && nets && (
              <div className={gas.length > 1 ? "a-gas-grid" : undefined}>
                {gas.map((n) => {
                  const address = n === "usdt_trc20" ? nets.gas.tron : nets.gas.evm;
                  return (
                    <div key={n} className="a-inset a-gas">
                      <NetLabel id={n}>
                        {n === "usdt_trc20" ? "TRX · TRON" : "BNB · BSC"}
                      </NetLabel>
                      <QrCode value={address} size={132} label={address} />
                      <Addr value={address} />
                      <CopyButton text={address} />
                    </div>
                  );
                })}
              </div>
            )}
          </NextThing>
        )}
        <NextThing
          icon={<IcCode />}
          title={t.setup.apiKey}
          text={key ? t.setup.apiKeySave : t.setup.apiKeyHint}
          action={
            !key && (
              <button
                type="button"
                className="a-btn sm"
                disabled={keyAct.busy}
                onClick={async () => {
                  const k = await keyAct.run(() => api.rotateApiKey());
                  if (k) setKey(k.api_key);
                }}
              >
                {keyAct.busy && <Spinner />}
                {t.setup.show}
              </button>
            )
          }
        >
          {key && (
            <div className="a-linkbox">
              <span className="a-mono a-linkbox-url">{key}</span>
              <CopyButton text={key} className="a-btn sm primary" />
            </div>
          )}
          <FormError error={keyAct.error} />
        </NextThing>
      </section>
      {nets && <TestnetCoins nets={nets} />}
      <p className="a-hint">{t.setup.rest}</p>
      <Nav onBack={onBack} next={onFinish} nextLabel={t.setup.toAdmin} plain />
    </div>
  );
}

function NextThing({ icon, title, text, action, children }: { icon: ReactNode; title: string; text: string; action: ReactNode; children?: ReactNode }) {
  return (
    <div className="a-scoin">
      <div className="a-scoin-head">
        <span className="a-next-ic" aria-hidden>
          {icon}
        </span>
        <div className="a-wcoin-name">
          <span className="a-strong">{title}</span>
          <span className="a-sub">{text}</span>
        </div>
        {action}
      </div>
      {children}
    </div>
  );
}

// ---- restore from backup ------------------------------------------------------------------------

function RestoreStep({ code, setCode, onBack }: { code: string; setCode: (c: string) => void; onBack: () => void }) {
  const t = useT();
  const [file, setFile] = useState<File | null>(null);
  const [pw, setPw] = useState("");
  const [state, setState] = useState<"form" | "restarting" | "manual" | "ready">("form");
  const act = useAction();

  useEffect(() => {
    if (state !== "restarting") return;
    const id = setInterval(async () => {
      const r = await api.setupNeeded().catch(() => null);
      if (r && !r.needed) setState("ready");
    }, 2000);
    return () => clearInterval(id);
  }, [state]);

  if (state !== "form") {
    return (
      <div className="a-stack-lg">
        <StepHead title={t.setup.restoredTitle} text={state === "manual" ? t.setup.restoredManual : state === "restarting" ? t.setup.restoredRestarting : t.setup.restoredReady} />
        {state === "restarting" && <Loading />}
        {state !== "restarting" && (
          <div className="a-row">
            <button type="button" className="a-btn primary" onClick={() => navigate("/login", { replace: true })}>
              {t.login.submit}
            </button>
          </div>
        )}
      </div>
    );
  }

  return (
    <form
      className="a-stack-lg"
      onSubmit={async (e) => {
        e.preventDefault();
        if (!file) return;
        const res = await act.run(async () => {
          const b64 = await fileToBase64(file);
          return api.restore({ code: code.trim(), password: pw, file: b64 });
        });
        if (res) setState(res.restarting ? "restarting" : "manual");
      }}
    >
      <StepHead title={t.setup.restoreTitle} text={t.setup.restoreText} />
      <Field label={t.setup.code}>
        <input className="a-input a-mono" value={code} onChange={(e) => setCode(e.target.value)} autoComplete="off" required />
      </Field>
      <Field label={t.setup.backupFile} hint={t.setup.backupFileHint}>
        <input className="a-input a-file-input" type="file" accept=".sudopay,application/octet-stream" onChange={(e) => setFile(e.target.files?.[0] ?? null)} required />
      </Field>
      <Field label={t.setup.filePassword} hint={t.setup.filePasswordHint}>
        <input className="a-input" type="password" autoComplete="off" value={pw} onChange={(e) => setPw(e.target.value)} required />
      </Field>
      <FormError error={act.error} />
      <Nav onBack={onBack} next={() => undefined} nextLabel={t.setup.restoreGo} disabled={!file || !pw || !code.trim()} busy={act.busy} />
    </form>
  );
}

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).replace(/^data:[^,]*,/, ""));
    r.onerror = () => reject(r.error);
    r.readAsDataURL(file);
  });
}
