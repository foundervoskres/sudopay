import { useState } from "react";
import { Link } from "../router";
import { api, downloadBackup, type Backup } from "../api";
import { ago, dt, fileSize } from "../fmt";
import { IcFile, IcLock } from "../icons";
import { OwnServer } from "../hosting";
import { useSession } from "../session";
import { Async, Badge, Card, Cmd, Field, FormError, Modal, ReauthModal, Spinner, Switch, useAction, useI18n, useLoad, useT } from "../ui";
import { WordCheck, WordGrid } from "../words";

/** What brings the shop back when the server is gone: the file (everything) and the words (the money only). */
export function BackupSettings() {
  const t = useT();
  const load = useLoad(() => api.backup(), []);
  const reload = () => void load.reload();
  return (
    <div className="a-col">
      <Async load={load}>
        {(b) => (
          <>
            <FileCard b={b} reload={reload} />
            <DailyCard b={b} reload={reload} />
            <LockCard />
            <WordsCard confirmed={b.key_confirmed} reload={reload} />
            <OwnServer>
              <LostCard />
            </OwnServer>
            <WithdrawCard />
            <AutoNote auto={b.auto} />
          </>
        )}
      </Async>
    </div>
  );
}

/** "Locked with your admin password": the same line under both files. */
function Locked() {
  const t = useT();
  return (
    <span className="a-locked">
      <IcLock /> {t.backup.locked}
    </span>
  );
}

function FileCard({ b, reload }: { b: Backup; reload: () => void }) {
  const t = useT();
  const s = useSession();
  const act = useAction();
  const at = b.downloaded_at;
  const safe = !!at || !!b.telegram.last_at;
  const done = () => {
    reload();
    s.refresh();
  };
  return (
    <Card title={t.backup.fileTitle} id="file" aside={at ? <Badge tone="green">{t.backup.downloaded(ago(at, t))}</Badge> : safe ? null : <Badge tone="amber">{t.backup.never}</Badge>}>
      <p className="a-text a-sec">{t.backup.fileText}</p>
      <div className="a-file">
        <span className="a-file-ic" aria-hidden="true">
          <IcFile />
        </span>
        <span className="a-file-text">
          <span className="a-file-size">{b.size === null ? t.backup.fileName : `≈ ${fileSize(b.size, t)}`}</span>
          <Locked />
        </span>
        <button
          type="button"
          className={`a-btn${safe ? "" : " primary"}`}
          disabled={act.busy}
          onClick={async () => {
            if (await act.run(() => downloadBackup().then(() => true))) done();
          }}
        >
          {act.busy && <Spinner />}
          {t.backup.download}
        </button>
      </div>
      <FormError error={act.error} />
    </Card>
  );
}

/** The same file to the linked Telegram chat once a day, so there is always a fresh one off the server. */
function DailyCard({ b, reload }: { b: Backup; reload: () => void }) {
  const t = useT();
  const s = useSession();
  const d = t.backup;
  const tg = b.telegram;
  const act = useAction();
  const done = () => {
    reload();
    s.refresh();
  };
  return (
    <Card
      title={d.dailyTitle}
      id="daily"
      aside={
        (tg.linked || tg.on) && (
          <span className="a-row">
            {act.busy && <Spinner />}
            <Switch
              label={d.dailyTitle}
              checked={tg.on}
              disabled={act.busy}
              onChange={async (on) => {
                if (await act.run<unknown>(() => (on ? api.startDailyBackup() : api.stopDailyBackup()))) done();
              }}
            />
          </span>
        )
      }
    >
      <p className="a-text a-sec">{d.dailyText}</p>
      <Locked />
      {b.size !== null && <Limit size={b.size} max={tg.max_size} />}
      {!tg.linked ? (
        <div className="a-row">
          <span className="a-hint">{d.dailyNoTg}</span>
          <Link className="a-btn sm" to="/admin/settings/telegram">
            {d.dailyLink}
          </Link>
        </div>
      ) : (
        tg.on && (
          <>
            {tg.error && <div className="a-callout-mini">{tg.error.code === "telegram" ? d.dailyError.telegram(tg.error.text ?? "") : d.dailyError[tg.error.code]}</div>}
            {tg.last_at && <p className="a-hint">{d.dailyLast(ago(tg.last_at, t))}</p>}
          </>
        )
      )}
      <FormError error={act.error} />
    </Card>
  );
}

/** How close the file is to the largest one a bot may send. */
function Limit({ size, max }: { size: number; max: number }) {
  const t = useT();
  const b = t.backup;
  const pct = (size / max) * 100;
  const [tone, text] = pct > 100 ? ["red", b.limitOver] : pct > 80 ? ["amber", b.limitNear] : ["green", b.limitFar];
  return (
    <div className="a-limit">
      <div className="a-limit-top">
        <span>{b.limitTitle}</span>
        <span>
          <b>{fileSize(size, t)}</b> {b.limitOf(fileSize(max, t))}
        </span>
      </div>
      <div className={`a-limit-bar tone-${tone}`} aria-hidden="true">
        <i style={{ width: `${Math.min(100, pct)}%` }} />
      </div>
      <p className="a-hint">{text}</p>
    </div>
  );
}

/** What opens the files, and what a new password changes. */
function LockCard() {
  const t = useT();
  const b = t.backup;
  return (
    <Card title={b.lockTitle} id="lock">
      <p className="a-text a-sec">{b.lockText}</p>
      <div className="a-keys">
        <div className="a-keys-col">
          <span className="a-keys-when">{b.before}</span>
          <span className="a-keys-what">
            <IcLock size={15} /> {b.oldPassword}
          </span>
          <span className="a-hint">{b.beforeText}</span>
        </div>
        <div className="a-keys-mid">{b.changed}</div>
        <div className="a-keys-col is-new">
          <span className="a-keys-when">{b.after}</span>
          <span className="a-keys-what">
            <IcLock size={15} /> {b.newPassword}
          </span>
          <span className="a-hint">{b.afterText}</span>
        </div>
      </div>
      <p className="a-hint">{b.forgotText}</p>
    </Card>
  );
}

function WordsCard({ confirmed, reload }: { confirmed: boolean; reload: () => void }) {
  const t = useT();
  const s = useSession();
  return (
    <Card title={t.backup.wordsTitle} id="words" aside={confirmed ? <Badge tone="green">{t.backup.written}</Badge> : <Badge tone="amber">{t.backup.notWritten}</Badge>}>
      <p className="a-text a-sec">{t.backup.wordsText}</p>
      <div className="a-row">
        <ShowWords
          twoFa={s.twoFa}
          onConfirmed={() => {
            reload();
            s.refresh();
          }}
        />
      </div>
    </Card>
  );
}

/** The button, "confirm it's you", the twelve words and the check that they are written down. */
export function ShowWords({ twoFa, onConfirmed, className = "a-btn" }: { twoFa: boolean; onConfirmed: () => void; className?: string }) {
  const t = useT();
  const [asking, setAsking] = useState(false);
  const [shown, setShown] = useState<{ words: string[]; confirm_positions: number[] } | null>(null);
  return (
    <>
      <button type="button" className={className} onClick={() => setAsking(true)}>
        {t.backup.showWords}
      </button>
      <ReauthModal
        open={asking}
        onClose={() => setAsking(false)}
        title={t.backup.showWords}
        confirmLabel={t.backup.show}
        twoFa={twoFa}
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
            onConfirmed();
          }}
        />
      )}
    </>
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

/** Not for every day: USDT leaves for the owner's wallet by itself after each payment. */
function WithdrawCard() {
  const t = useT();
  const s = useSession();
  const [asking, setAsking] = useState(false);
  const [started, setStarted] = useState(false);
  return (
    <Card title={t.wallet.withdrawTitle} id="withdraw">
      <p className="a-text a-sec">{t.wallet.withdrawText}</p>
      <div className="a-row a-wrap">
        <button type="button" className="a-btn" onClick={() => setAsking(true)} disabled={started}>
          {t.wallet.withdrawTitle}
        </button>
        {started && <span className="a-grn">{t.wallet.withdrawStarted}</span>}
      </div>
      <OwnServer>
        <p className="a-hint">{t.wallet.rescueHint}</p>
        <Cmd cmd="docker exec sudopay rescue" />
        <p className="a-hint">{t.wallet.exportHint}</p>
        <Cmd cmd={`docker exec sudopay rescue export-key ${t.wallet.addressPlaceholder}`} />
      </OwnServer>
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

function AutoNote({ auto }: { auto: Backup["auto"] }) {
  const { t, lang } = useI18n();
  return (
    <p className="a-hint">
      {t.backup.auto(auto.keep)} {auto.last_at && t.backup.autoLast(dt(auto.last_at, lang))} {t.backup.autoWarn}
    </p>
  );
}
