import { useState } from "react";
import { api, downloadBackup, type Reauth } from "../api";
import { navigate } from "../router";
import { useSession } from "../session";
import { Badge, Card, Cmd, Field, FormError, How, Modal, QrCode, ReauthField, ReauthModal, reauthFilled, Spinner, useAction, useT } from "../ui";

export function AccessSettings() {
  const t = useT();
  return (
    <div className="a-col">
      <How>{t.access.how}</How>
      <PasswordCard />
      <TwoFaCard />
      <BackupCard />
    </div>
  );
}

function PasswordCard() {
  const t = useT();
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [repeat, setRepeat] = useState("");
  const act = useAction();
  const short = next.length > 0 && next.length < 10;
  const mismatch = repeat.length > 0 && repeat !== next;
  return (
    <Card title={t.access.passwordTitle}>
      <form
        className="a-stack"
        onSubmit={async (e) => {
          e.preventDefault();
          const r = await act.run(() => api.changePassword({ current, password: next }));
          if (r) navigate("/login?changed=1", { replace: true });
        }}
      >
        <div className="a-form-grid">
          <Field label={t.access.current}>
            <input className="a-input" type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} required />
          </Field>
          <span className="a-desk-spacer" />
          <Field label={t.access.newPassword} hint={t.access.passwordRule} error={short ? t.access.passwordRule : null}>
            <input className="a-input" type="password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} required />
          </Field>
          <Field label={t.access.repeat} error={mismatch ? t.access.mismatch : null}>
            <input className="a-input" type="password" autoComplete="new-password" value={repeat} onChange={(e) => setRepeat(e.target.value)} required />
          </Field>
        </div>
        <p className="a-hint">{t.access.logoutNote}</p>
        <FormError error={act.error} />
        <div className="a-row a-end">
          <button type="submit" className="a-btn primary" disabled={act.busy || !current || next.length < 10 || next !== repeat}>
            {act.busy && <Spinner />}
            {t.access.change}
          </button>
        </div>
      </form>
      <p className="a-hint">{t.access.forgot}</p>
      <Cmd cmd="docker exec sudopay reset-password" />
    </Card>
  );
}

function TwoFaCard() {
  const t = useT();
  const s = useSession();
  const [setup, setSetup] = useState<{ secret: string; otpauth_url: string } | null>(null);
  const [disabling, setDisabling] = useState(false);
  const act = useAction();
  return (
    <Card title={t.access.twoFaTitle} id="twofa" aside={s.twoFa ? <Badge tone="green">{t.access.on}</Badge> : <Badge tone="amber">{t.access.off}</Badge>}>
      <p className="a-text a-sec">{s.twoFa ? t.access.twoFaOnText : t.access.twoFaOffText}</p>
      <FormError error={act.error} />
      <div className="a-row">
        {s.twoFa ? (
          <button type="button" className="a-btn" onClick={() => setDisabling(true)}>
            {t.access.disable}
          </button>
        ) : (
          <button
            type="button"
            className="a-btn primary"
            disabled={act.busy}
            onClick={async () => {
              const r = await act.run(() => api.twoFaSetup());
              if (r) setSetup(r);
            }}
          >
            {act.busy && <Spinner />}
            {t.access.enable}
          </button>
        )}
      </div>
      {setup && (
        <Modal open onClose={() => setSetup(null)} title={t.access.enable}>
          <TwoFaSetup
            setup={setup}
            onEnabled={() => {
              setSetup(null);
              s.refresh();
            }}
          />
        </Modal>
      )}
      <ReauthModal
        open={disabling}
        onClose={() => setDisabling(false)}
        title={t.access.disable}
        text={t.access.disableText}
        confirmLabel={t.access.disable}
        twoFa
        onConfirm={async (r) => {
          await api.twoFaDisable(r);
          setDisabling(false);
          s.refresh();
        }}
      />
    </Card>
  );
}

/** QR + secret + the first code. Used here and in the setup wizard. */
export function TwoFaSetup({ setup, onEnabled }: { setup: { secret: string; otpauth_url: string }; onEnabled: () => void }) {
  const t = useT();
  const [code, setCode] = useState("");
  const act = useAction();
  return (
    <form
      className="a-stack"
      onSubmit={async (e) => {
        e.preventDefault();
        const ok = await act.run(() => api.twoFaEnable(code));
        if (ok) onEnabled();
      }}
    >
      <p className="a-text">{t.access.scan}</p>
      <div className="a-twofa">
        <QrCode value={setup.otpauth_url} size={160} label={t.access.qrAlt} />
        <div className="a-stack-sm">
          <span className="a-lbl">{t.access.orKey}</span>
          <span className="a-mono a-secret">{setup.secret.replace(/(.{4})/g, "$1 ").trim()}</span>
          <Field label={t.access.code}>
            <input
              className="a-input a-mono a-otp"
              inputMode="numeric"
              autoComplete="one-time-code"
              value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
              autoFocus
            />
          </Field>
        </div>
      </div>
      <FormError error={act.error} />
      <div className="a-row a-end">
        <button type="submit" className="a-btn primary" disabled={act.busy || code.length !== 6}>
          {act.busy && <Spinner />}
          {t.access.turnOn}
        </button>
      </div>
    </form>
  );
}

function BackupCard() {
  const t = useT();
  const s = useSession();
  const [pw, setPw] = useState("");
  const [pw2, setPw2] = useState("");
  const [r, setR] = useState<Reauth>({});
  const [done, setDone] = useState(false);
  const act = useAction();
  const short = pw.length > 0 && pw.length < 10;
  const mismatch = pw2.length > 0 && pw2 !== pw;
  return (
    <Card title={t.access.backupTitle}>
      <p className="a-text a-sec">{t.access.backupText}</p>
      <form
        className="a-stack"
        onSubmit={async (e) => {
          e.preventDefault();
          setDone(false);
          const ok = await act.run(async () => {
            await downloadBackup({ backup_password: pw, ...r });
            return true;
          });
          if (ok) {
            setDone(true);
            setPw("");
            setPw2("");
            setR({});
          }
        }}
      >
        <div className="a-form-grid">
          <Field label={t.access.backupPassword} hint={t.access.backupPasswordHint} error={short ? t.access.passwordRule : null}>
            <input className="a-input" type="password" autoComplete="new-password" value={pw} onChange={(e) => setPw(e.target.value)} />
          </Field>
          <Field label={t.access.repeat} error={mismatch ? t.access.mismatch : null}>
            <input className="a-input" type="password" autoComplete="new-password" value={pw2} onChange={(e) => setPw2(e.target.value)} />
          </Field>
          <ReauthField twoFa={s.twoFa} value={r} onChange={setR} />
        </div>
        <FormError error={act.error} />
        <div className="a-row a-end">
          {done && <span className="a-grn">{t.access.backupDone}</span>}
          <span className="a-hint a-grow">{t.access.autoBackups}</span>
          <button type="submit" className="a-btn primary" disabled={act.busy || pw.length < 10 || pw !== pw2 || !reauthFilled(r, s.twoFa)}>
            {act.busy && <Spinner />}
            {t.access.download}
          </button>
        </div>
      </form>
      <p className="a-hint">{t.access.moving}</p>
    </Card>
  );
}
