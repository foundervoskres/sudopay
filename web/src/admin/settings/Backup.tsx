import { useState } from "react";
import { api, downloadBackup, type Backup } from "../api";
import { ago, dt } from "../fmt";
import { useSession } from "../session";
import { Async, Badge, Card, Cmd, Field, FormError, How, Modal, ReauthField, ReauthModal, reauthFilled, Spinner, useAction, useI18n, useLoad, useT } from "../ui";
import { WordCheck, WordGrid } from "./Wallet";

/** What brings the shop back when the server is gone: the file (everything) and the words (the money only). */
export function BackupSettings() {
  const t = useT();
  const load = useLoad(() => api.backup(), []);
  const reload = () => void load.reload();
  return (
    <div className="a-col">
      <How>{t.backup.how}</How>
      <Async load={load}>
        {(b) => (
          <>
            <FileCard at={b.downloaded_at} reload={reload} />
            <WordsCard confirmed={b.key_confirmed} reload={reload} />
            <LostCard />
            <AutoNote auto={b.auto} />
          </>
        )}
      </Async>
    </div>
  );
}

function FileCard({ at, reload }: { at: number | null; reload: () => void }) {
  const t = useT();
  const s = useSession();
  const [open, setOpen] = useState(false);
  return (
    <Card title={t.backup.fileTitle} id="file" aside={at ? <Badge tone="green">{t.backup.downloaded(ago(at, t))}</Badge> : <Badge tone="amber">{t.backup.never}</Badge>}>
      <p className="a-text a-sec">{t.backup.fileText}</p>
      <div className="a-row">
        <button type="button" className={`a-btn${at ? "" : " primary"}`} onClick={() => setOpen(true)}>
          {t.backup.download}
        </button>
      </div>
      {open && (
        <DownloadModal
          onClose={() => setOpen(false)}
          onDone={() => {
            setOpen(false);
            reload();
            s.refresh();
          }}
        />
      )}
    </Card>
  );
}

/** The login password locks the file, so there is nothing new to make up or remember. */
function DownloadModal({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const t = useT();
  const s = useSession();
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const act = useAction();
  return (
    <Modal open onClose={onClose} title={t.backup.download}>
      <form
        className="a-stack"
        onSubmit={async (e) => {
          e.preventDefault();
          const ok = await act.run(async () => {
            await downloadBackup({ password, ...(s.twoFa ? { code } : {}) });
            return true;
          });
          if (ok) onDone();
        }}
      >
        <p className="a-text">{t.backup.lockText}</p>
        <Field label={t.reauth.password}>
          <input className="a-input" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} autoFocus required />
        </Field>
        {s.twoFa && <ReauthField twoFa value={{ code }} onChange={(r) => setCode(r.code ?? "")} />}
        <p className="a-hint">{t.backup.lockNote}</p>
        <FormError error={act.error} />
        <div className="a-row a-end">
          <button type="button" className="a-btn" onClick={onClose}>
            {t.cancel}
          </button>
          <button type="submit" className="a-btn primary" disabled={act.busy || !password || (s.twoFa && !reauthFilled({ code }, true))}>
            {act.busy && <Spinner />}
            {t.backup.downloadGo}
          </button>
        </div>
      </form>
    </Modal>
  );
}

function WordsCard({ confirmed, reload }: { confirmed: boolean; reload: () => void }) {
  const t = useT();
  const s = useSession();
  const [asking, setAsking] = useState(false);
  const [shown, setShown] = useState<{ words: string[]; confirm_positions: number[] } | null>(null);
  return (
    <Card title={t.backup.wordsTitle} id="words" aside={confirmed ? <Badge tone="green">{t.backup.written}</Badge> : <Badge tone="amber">{t.backup.notWritten}</Badge>}>
      <p className="a-text a-sec">{t.backup.wordsText}</p>
      <div className="a-row">
        <button type="button" className="a-btn" onClick={() => setAsking(true)}>
          {t.backup.showWords}
        </button>
      </div>
      <ReauthModal
        open={asking}
        onClose={() => setAsking(false)}
        title={t.backup.showWords}
        confirmLabel={t.backup.show}
        twoFa={s.twoFa}
        onConfirm={async (r) => {
          const res = await api.showBackupKey(r);
          setAsking(false);
          setShown(res);
        }}
      />
      {shown && (
        <WordsModal
          data={shown}
          onClose={() => setShown(null)}
          onConfirmed={() => {
            setShown(null);
            reload();
            s.refresh();
          }}
        />
      )}
    </Card>
  );
}

function WordsModal({ data, onClose, onConfirmed }: { data: { words: string[]; confirm_positions: number[] }; onClose: () => void; onConfirmed: () => void }) {
  const t = useT();
  const [step, setStep] = useState<"show" | "check">("show");
  const act = useAction();
  return (
    <Modal open onClose={onClose} title={t.backup.wordsTitle} wide>
      {step === "show" ? (
        <div className="a-stack">
          <p className="a-text">{t.backup.wordsModalText}</p>
          <WordGrid words={data.words} />
          <p className="a-hint">{t.backup.writeOnPaper(data.confirm_positions.map((p) => `№${p}`).join(", "))}</p>
          <div className="a-row a-end">
            <button type="button" className="a-btn" onClick={onClose}>
              {t.cancel}
            </button>
            <button type="button" className="a-btn primary" onClick={() => setStep("check")}>
              {t.backup.iWroteIt}
            </button>
          </div>
        </div>
      ) : (
        <WordCheck
          positions={data.confirm_positions}
          busy={act.busy}
          error={act.error}
          submitLabel={t.wallet.check}
          onSubmit={async (answers) => {
            const ok = await act.run(() => api.confirmBackupKey(answers));
            if (ok) onConfirmed();
          }}
        />
      )}
    </Modal>
  );
}

function LostCard() {
  const t = useT();
  const b = t.backup;
  return (
    <Card title={b.lostTitle}>
      <dl className="a-lost">
        <dt>{b.haveFile}</dt>
        <dd>{b.haveFileText}</dd>
        <dt>{b.haveWords}</dt>
        <dd>
          {b.haveWordsText}
          <Cmd cmd="docker exec -it sudopay rescue words" />
        </dd>
        <dt>{b.haveNothing}</dt>
        <dd>{b.haveNothingText}</dd>
      </dl>
    </Card>
  );
}

function AutoNote({ auto }: { auto: Backup["auto"] }) {
  const { t, lang } = useI18n();
  return (
    <p className="a-hint">
      {t.backup.auto(auto.keep)} {auto.last_at && t.backup.autoLast(dt(auto.last_at, lang))} {t.backup.autoWarn}
    </p>
  );
}
