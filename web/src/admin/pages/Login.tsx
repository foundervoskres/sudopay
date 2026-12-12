import { useEffect, useState } from "react";
import { api, ApiError } from "../api";
import { navigate, useLocation } from "../router";
import { Cmd, Field, FormError, Spinner, useAction, useI18n } from "../ui";
import { AuthFrame } from "./AuthFrame";

export function Login() {
  const { t } = useI18n();
  const loc = useLocation();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [needCode, setNeedCode] = useState(false);
  const [forgot, setForgot] = useState(false);
  // null: not known yet. Neither form is shown until then, so the password form doesn't flash in the demo.
  const [demo, setDemo] = useState<boolean | null>(null);
  const act = useAction();

  useEffect(() => {
    document.title = `${t.login.title} — SudoPay`;
    api.setupNeeded().then(
      (r) => {
        if (r.needed) navigate("/setup", { replace: true });
        else setDemo(!!r.demo);
      },
      () => setDemo(false),
    );
  }, [t]);

  const next = loc.query.get("next");
  const target = next && next.startsWith("/admin") ? next : "/admin";

  if (demo === null) return <AuthFrame>{null}</AuthFrame>;

  if (demo)
    return (
      <AuthFrame>
        <div className="a-auth-card">
          <div className="a-auth-head">
            <span className="a-brand-logo" aria-hidden="true">
              S
            </span>
            <div>
              <h1 className="a-h1 a-h1-sm">{t.login.demoTitle}</h1>
              <p className="a-sec">{t.login.demoSub}</p>
            </div>
          </div>
          <div className="a-stack">
            <FormError error={act.error} />
            <button
              type="button"
              className="a-btn primary a-full"
              disabled={act.busy}
              autoFocus
              onClick={async () => {
                if (await act.run(() => api.demoLogin())) navigate(target, { replace: true });
              }}
            >
              {act.busy && <Spinner />}
              {t.login.demoEnter}
            </button>
            <a className="a-btn a-full" href="/demo/pay">
              {t.login.demoPay}
            </a>
          </div>
        </div>
      </AuthFrame>
    );

  return (
    <AuthFrame>
      <div className="a-auth-card">
        <div className="a-auth-head">
          <span className="a-brand-logo" aria-hidden="true">
            S
          </span>
          <div>
            <h1 className="a-h1 a-h1-sm">{t.login.title}</h1>
            <p className="a-sec">{t.login.sub}</p>
          </div>
        </div>
        {loc.query.get("changed") && <p className="a-note-ok">{t.login.passwordChanged}</p>}
        <form
          className="a-stack"
          onSubmit={async (e) => {
            e.preventDefault();
            const ok = await act.run(async () => {
              try {
                return await api.login({ username: username.trim(), password, ...(needCode && code ? { code } : {}) });
              } catch (err) {
                if (err instanceof ApiError && err.code === "totp_required") {
                  if (!needCode) {
                    setNeedCode(true);
                    return undefined;
                  }
                }
                throw err;
              }
            });
            if (ok) navigate(target, { replace: true });
          }}
        >
          <Field label={t.login.username}>
            <input className="a-input" autoComplete="username" value={username} onChange={(e) => setUsername(e.target.value)} required autoFocus />
          </Field>
          <Field label={t.login.password}>
            <input className="a-input" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
          </Field>
          {needCode && (
            <Field label={t.login.code} hint={t.login.codeHint}>
              <input
                className="a-input a-mono a-otp"
                inputMode="numeric"
                autoComplete="one-time-code"
                value={code}
                onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
                autoFocus
              />
            </Field>
          )}
          <FormError error={act.error} />
          <button type="submit" className="a-btn primary a-full" disabled={act.busy || !username || !password || (needCode && code.length !== 6)}>
            {act.busy && <Spinner />}
            {t.login.submit}
          </button>
        </form>
        <button type="button" className="a-link-btn" onClick={() => setForgot(!forgot)} aria-expanded={forgot}>
          {t.login.forgot}
        </button>
        {forgot && (
          <div className="a-stack-sm">
            <p className="a-hint">{t.login.forgotText}</p>
            <Cmd cmd="docker exec sudopay reset-password" />
          </div>
        )}
      </div>
    </AuthFrame>
  );
}
