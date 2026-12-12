import { useEffect, useRef, useState, type ReactNode } from "react";
import { api, ApiError, type NetworkId, type Networks, type Reauth } from "../api";
import { NETWORK_ORDER, isEvm, isTron, TOKEN_NETS, cents } from "../fmt";
import { navigate } from "../router";
import { Addr, Badge, Callout, Cmd, CopyButton, Ends, ExtLink, Field, FormError, Loading, QrCode, ReauthField, reauthFilled, Spinner, ToggleRow, useAction, useI18n, useT } from "../ui";
import { AuthFrame } from "./AuthFrame";
import { TwoFaSetup } from "../settings/Access";
import { needsType, WordCheck, WordGrid } from "../settings/Wallet";
import { NetIcon } from "../../NetIcon";
import { ModeSwitch, NetLabel, useNetSub } from "../NetworkMode";
import { TestnetCoins } from "../TestnetCoins";
import { IcCheck } from "../icons";

type Step = "code" | "owner" | "networks" | "wallet" | "gas" | "done";
const STEPS: Step[] = ["code", "owner", "networks", "wallet", "gas", "done"];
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

const isHttp = () => window.location.protocol === "http:" && !["localhost", "127.0.0.1", "[::1]"].includes(window.location.hostname);

export function Setup() {
  const t = useT();
  const [state, setState] = useState<Saved | null>(null);
  const [restore, setRestore] = useState(false);
  const [code, setCode] = useState("");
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
        setState({ step: "code", ownerCreated: false, username: "", twoFa: false, selected: [] });
        return;
      }
      const me = await api.me().catch(() => null);
      if (me && saved && saved.ownerCreated) setState(saved);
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

  if (!state) {
    return (
      <AuthFrame>
        <Loading />
      </AuthFrame>
    );
  }

  const idx = STEPS.indexOf(state.step);
  return (
    <AuthFrame wide top={<span className="a-sec">· {t.setup.title}</span>}>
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
            onBadCode={(msg) => {
              setCodeError(msg);
              go({ step: "code" });
            }}
            onCreated={(username, pw) => {
              password.current = pw;
              go({ ownerCreated: true, username });
            }}
            onTwoFa={() => go({ twoFa: true })}
            onNext={() => go({ step: "networks" })}
            onRestore={() => setRestore(true)}
          />
        ) : state.step === "networks" ? (
          <NetworksStep selected={state.selected} onNext={(selected) => go({ step: "wallet", selected })} onBack={() => go({ step: "owner" })} />
        ) : state.step === "wallet" ? (
          <WalletStep state={state} password={password.current} onNext={() => go({ step: "gas" })} onBack={() => go({ step: "networks" })} />
        ) : state.step === "gas" ? (
          <GasStep selected={state.selected} onNext={() => go({ step: "done" })} onBack={() => go({ step: "wallet" })} />
        ) : (
          <DoneStep
            selected={state.selected}
            onBack={() => go({ step: "gas" })}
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

function StepHead({ n, title, text }: { n?: number; title: string; text?: string }) {
  const t = useT();
  return (
    <header className="a-whead">
      {n !== undefined && <span className="a-lbl">{t.setup.stepOf(n, 5)}</span>}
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
  return (
    <form
      className="a-stack-lg"
      onSubmit={(e) => {
        e.preventDefault();
        if (code.trim()) onNext();
      }}
    >
      <StepHead title={t.setup.codeTitle} text={t.setup.codeText} />
      <Field label={t.setup.code} error={error}>
        <input className="a-input a-mono a-code-input" value={code} onChange={(e) => setCode(e.target.value)} autoFocus autoComplete="off" spellCheck={false} />
      </Field>
      <div className="a-stack-sm">
        <span className="a-hint">{t.setup.codeWhere}</span>
        <Cmd cmd="docker logs sudopay 2>&1 | grep -A1 'install code'" />
      </div>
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
  onBadCode,
  onCreated,
  onTwoFa,
  onNext,
  onRestore,
}: {
  state: Saved;
  code: string;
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
  const act = useAction();
  const twoFaAct = useAction();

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
        <StepHead n={1} title={t.setup.ownerTitle} text={t.setup.ownerText} />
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
      <StepHead n={1} title={t.setup.ownerTitle} />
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
            <FormError error={twoFaAct.error} />
            <div className="a-row a-wrap">
              <button
                type="button"
                className="a-btn primary"
                disabled={twoFaAct.busy}
                onClick={async () => {
                  const r = await twoFaAct.run(() => api.twoFaSetup());
                  if (r) setSetup(r);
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

// ---- 2. networks ---------------------------------------------------------------------------

function NetworksStep({ selected: initial, onNext, onBack }: { selected: NetworkId[]; onNext: (s: NetworkId[]) => void; onBack: () => void }) {
  const t = useT();
  const [nets, setNets] = useState<Networks | null>(null);
  const [selected, setSelected] = useState<NetworkId[]>(initial);
  const netSub = useNetSub();
  const act = useAction();
  useEffect(() => {
    api.networks().then((n) => {
      setNets(n);
      if (!initial.length) setSelected(n.enabled.filter((id) => TOKEN_NETS.includes(id)));
    }, act.setError);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  if (!nets) return act.error ? <FormError error={act.error} /> : <Loading />;
  const here = (id: NetworkId) => !!nets.available.find((n) => n.id === id)?.released;
  // Litecoin stays picked while test mode is on, but goes no further than this step.
  const usable = selected.filter(here);
  const toggle = (id: NetworkId, on: boolean) => setSelected(on ? NETWORK_ORDER.filter((n) => n === id || selected.includes(n)) : selected.filter((n) => n !== id));
  return (
    <form
      className="a-stack-lg"
      onSubmit={(e) => {
        e.preventDefault();
        onNext(usable);
      }}
    >
      <StepHead n={2} title={t.setup.netTitle} text={t.setup.netText} />
      <ModeSwitch
        testnet={nets.testnet}
        disabled={act.busy}
        onChange={async (v) => {
          const ok = await act.run(() => api.saveNetworks({ testnet: v }));
          if (ok) setNets(await api.networks());
        }}
      />
      <div className="a-toggles">
        {NETWORK_ORDER.map((id) => {
          const base = netSub(id, nets.testnet);
          return (
            <ToggleRow
              key={id}
              icon={<NetIcon id={id} />}
              title={t.nets.title[id]}
              sub={here(id) && (id === "btc" || id === "ltc") ? `${base} · ${t.setup.xpubLater}` : base}
              checked={selected.includes(id)}
              off={here(id) ? undefined : t.nets.notInTest}
              onChange={(v) => toggle(id, v)}
            />
          );
        })}
      </div>
      <FormError error={act.error} />
      {!usable.length && <p className="a-hint a-amb">{t.setup.pickOne}</p>}
      <Nav onBack={onBack} next={() => undefined} disabled={!usable.length} />
    </form>
  );
}

// ---- 3. wallet ------------------------------------------------------------------------------

type Values = { usdt_trc20: string; usdt_bep20: string; btc: string; ltc: string };

function WalletStep({ state, password, onNext, onBack }: { state: Saved; password: string; onNext: () => void; onBack: () => void }) {
  const t = useT();
  const [mode, setMode] = useState<"have" | "create" | null>(null);
  const [testnet, setTestnet] = useState(false);
  useEffect(() => {
    api.networks().then((n) => setTestnet(n.testnet), () => undefined);
  }, []);
  const sel = state.selected;
  if (!mode) {
    return (
      <div className="a-stack-lg">
        <StepHead n={3} title={t.setup.walletTitle} text={t.setup.walletText} />
        <div className="a-choice-grid">
          <button type="button" className="a-choice a-choice-lg" onClick={() => setMode("have")}>
            <span className="a-row a-between">
              <span className="a-strong">{t.setup.haveWallet}</span>
              <Badge tone="green">{t.setup.recommended}</Badge>
            </span>
            <span className="a-sub">{t.setup.haveWalletText}</span>
            <span className="a-hint">{t.setup.noWallet}</span>
          </button>
          <button type="button" className="a-choice a-choice-lg" onClick={() => setMode("create")}>
            <span className="a-strong">{t.setup.createWallet}</span>
            <span className="a-sub">{t.setup.createWalletText}</span>
            {isHttp() && <span className="a-callout-mini">{t.setup.createHttp}</span>}
          </button>
        </div>
        <p className="a-hint">{t.setup.separateWallet}</p>
        <Nav onBack={onBack} />
      </div>
    );
  }
  return mode === "have" ? (
    <HaveWallet sel={sel} twoFa={state.twoFa} password={password} onNext={onNext} onBack={() => setMode(null)} />
  ) : (
    <CreateWallet sel={sel} testnet={testnet} twoFa={state.twoFa} password={password} onNext={onNext} onBack={() => setMode(null)} />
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

function WalletReauth({ twoFa, password, value, onChange }: { twoFa: boolean; password: string; value: Reauth; onChange: (r: Reauth) => void }) {
  if (!twoFa && password) return null;
  return <ReauthField twoFa={twoFa} value={value} onChange={onChange} />;
}

function HaveWallet({ sel, twoFa, password, onNext, onBack }: { sel: NetworkId[]; twoFa: boolean; password: string; onNext: () => void; onBack: () => void }) {
  const t = useT();
  const [v, setV] = useState<Values>({ usdt_trc20: "", usdt_bep20: "", btc: "", ltc: "" });
  const [r, setR] = useState<Reauth>({});
  const [errors, setErrors] = useState<Partial<Record<NetworkId, unknown>>>({});
  const [first, setFirst] = useState<Partial<Record<"btc" | "ltc", string[]>> | null>(null);
  const [busy, setBusy] = useState(false);
  const reauth: Reauth = !twoFa && password ? { password } : r;
  const valid = (n: NetworkId) => (n === "usdt_trc20" ? isTron(v[n]) : n === "usdt_bep20" ? isEvm(v[n]) : v[n].trim().length >= 20);
  const allValid = sel.every(valid) && reauthFilled(reauth, twoFa);

  if (first) return <FirstAddresses first={first} onNext={onNext} />;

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
        else onNext();
      }}
    >
      <StepHead n={3} title={t.setup.whereMoney} text={t.setup.whereMoneyText} />
      {sel.some((n) => TOKEN_NETS.includes(n)) && (
        <section className="a-wblock">
          <span className="a-strong">{t.setup.usdtWhere}</span>
          <span className="a-sec">{t.setup.usdtWhereText}</span>
          {sel
            .filter((n) => TOKEN_NETS.includes(n))
            .map((n) => (
              <Field key={n} label={<NetLabel id={n}>{n === "usdt_trc20" ? t.setup.tronAddress : t.setup.bscAddress}</NetLabel>} error={errors[n] ? <ErrLine err={errors[n]} /> : v[n] && !valid(n) ? (n === "usdt_trc20" ? t.wallet.notTron : t.wallet.notBsc) : null}>
                <input className="a-input a-mono" value={v[n]} onChange={(e) => setV({ ...v, [n]: e.target.value })} placeholder={n === "usdt_trc20" ? "T…" : "0x…"} spellCheck={false} />
                {valid(n) && <Ends value={v[n].trim()} />}
              </Field>
            ))}
        </section>
      )}
      {sel.some((n) => n === "btc" || n === "ltc") && (
        <section className="a-wblock">
          <span className="a-strong">{t.setup.xpubTitle}</span>
          <span className="a-sec">{t.setup.xpubText}</span>
          {sel
            .filter((n): n is "btc" | "ltc" => n === "btc" || n === "ltc")
            .map((n) => (
              <Field key={n} label={<NetLabel id={n}>{n.toUpperCase()} · xpub / zpub</NetLabel>} error={errors[n] ? <ErrLine err={errors[n]} /> : null}>
                <textarea className="a-input a-mono a-textarea" rows={2} value={v[n]} onChange={(e) => setV({ ...v, [n]: e.target.value })} spellCheck={false} />
              </Field>
            ))}
        </section>
      )}
      <WalletReauth twoFa={twoFa} password={password} value={r} onChange={setR} />
      <p className="a-hint">{t.setup.noWallet}</p>
      <Nav onBack={onBack} next={() => undefined} disabled={!allValid} busy={busy} />
    </form>
  );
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
      <StepHead n={3} title={t.setup.compareTitle} text={t.wallet.compareFirst} />
      {(Object.entries(first) as ["btc" | "ltc", string[]][]).map(([c, list]) => (
        <section key={c} className="a-wblock">
          <span className="a-strong">
            <NetLabel id={c} size={20} />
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
        <StepHead n={3} title={t.setup.writePhrase} text={t.setup.writePhraseText} />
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
        <StepHead n={3} title={t.setup.checkTitle} />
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
      <StepHead n={3} title={t.setup.derivedTitle} text={t.setup.derivedText} />
      <section className="a-wblock a-derived">
        {sel.map((n) => (
          <div key={n} className="a-derived-row">
            <NetIcon id={n} />
            <div className="a-stack-sm">
              <div>
                <p className="a-strong">{t.nets.title[n]}</p>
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
      <WalletReauth twoFa={twoFa} password={password} value={r} onChange={setR} />
      <Nav onBack={onBack} next={() => undefined} nextLabel={t.setup.saveAddresses} disabled={!reauthFilled(reauth, twoFa)} busy={busy} />
    </form>
  );
}

// ---- 4. gas ---------------------------------------------------------------------------------

function GasStep({ selected, onNext, onBack }: { selected: NetworkId[]; onNext: () => void; onBack: () => void }) {
  const t = useT();
  const [nets, setNets] = useState<Networks | null>(null);
  useEffect(() => {
    api.networks().then(setNets, () => undefined);
  }, []);
  const tokens = TOKEN_NETS.filter((n) => selected.includes(n));
  return (
    <form
      className="a-stack-lg"
      onSubmit={(e) => {
        e.preventDefault();
        onNext();
      }}
    >
      <StepHead n={4} title={t.setup.gasTitle} text={tokens.length ? t.setup.gasText : t.setup.gasNone} />
      {!nets ? (
        <Loading />
      ) : (
        <>
          {tokens.length > 0 && (
            <>
              <div className="a-gas-grid">
                {tokens.map((n) => {
                  const tron = n === "usdt_trc20";
                  const address = tron ? nets.gas.tron : nets.gas.evm;
                  return (
                    <section key={n} className="a-wblock a-gas">
                      <div className="a-row a-gas-net">
                        <NetIcon id={n} />
                        <div>
                          <p className="a-strong">{tron ? t.setup.gasPutTron : t.setup.gasPutBsc}</p>
                          <p className="a-hint">{tron ? t.setup.gasForTron : t.setup.gasForBsc}</p>
                        </div>
                      </div>
                      <QrCode value={address} size={140} label={address} />
                      <Addr value={address} />
                      <CopyButton text={address} />
                    </section>
                  );
                })}
              </div>
              <p className="a-hint">{t.setup.gasSkip}</p>
            </>
          )}
          <TestnetCoins nets={nets} />
        </>
      )}
      <Nav
        onBack={onBack}
        next={onNext}
        extra={
          tokens.length > 0 && (
            <button type="button" className="a-btn" onClick={onNext}>
              {t.setup.skip}
            </button>
          )
        }
      />
    </form>
  );
}

// ---- 5. done --------------------------------------------------------------------------------

function DoneStep({ selected, onBack, onFinish }: { selected: NetworkId[]; onBack: () => void; onFinish: () => void }) {
  const { t } = useI18n();
  const [key, setKey] = useState<string | null>(null);
  const [keyError, setKeyError] = useState<unknown>(null);
  const [checkout, setCheckout] = useState<string | null>(null);
  const asked = useRef(false);
  const act = useAction();

  useEffect(() => {
    if (asked.current) return;
    asked.current = true;
    api.rotateApiKey().then((r) => setKey(r.api_key), setKeyError);
  }, []);

  const createTest = async () => {
    const inv = await act.run(async () => {
      const r = await api.rules();
      const mins = r.rules.enabledNetworks.map((n) => r.rules.minAmountCents[n]);
      const amount = cents(Math.max(100, Math.min(...mins)));
      return api.createInvoice({ amount, description: t.setup.testInvoice });
    });
    if (inv) setCheckout(inv.checkout_url);
  };

  return (
    <form
      className="a-stack-lg"
      onSubmit={(e) => {
        e.preventDefault();
        onFinish();
      }}
    >
      <StepHead n={5} title={t.setup.doneTitle} text={t.setup.doneText(selected.map((n) => t.nets.short[n]).join(", "))} />
      <section className="a-wblock">
        <div className="a-row a-between">
          <span className="a-strong">{t.setup.apiKey}</span>
          <Badge tone="amber">{t.setup.shownOnce}</Badge>
        </div>
        {key ? (
          <div className="a-linkbox">
            <span className="a-mono a-linkbox-url">{key}</span>
            <CopyButton text={key} className="a-btn sm primary" />
          </div>
        ) : keyError ? (
          <FormError error={keyError} />
        ) : (
          <Loading />
        )}
        <p className="a-hint">{t.setup.apiKeyHint}</p>
      </section>
      <section className="a-wblock">
        <span className="a-strong">{t.setup.seeCheckout}</span>
        <span className="a-sec">{t.setup.seeCheckoutText}</span>
        <FormError error={act.error} />
        <div className="a-row a-wrap">
          {checkout ? (
            <ExtLink href={checkout} className="a-btn primary">
              {t.setup.openCheckout}
            </ExtLink>
          ) : (
            <button type="button" className="a-btn" disabled={act.busy} onClick={() => void createTest()}>
              {act.busy && <Spinner />}
              {t.setup.createTest}
            </button>
          )}
        </div>
        <p className="a-hint">{t.setup.firstTest}</p>
      </section>
      <p className="a-hint">{t.setup.rest}</p>
      <Nav onBack={onBack} next={onFinish} nextLabel={t.setup.toAdmin} />
    </form>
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
