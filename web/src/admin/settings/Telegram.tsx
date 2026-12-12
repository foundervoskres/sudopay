import { useEffect, useState } from "react";
import { api, type Telegram } from "../api";
import { useSession } from "../session";
import { Async, Badge, Card, ConfirmModal, ExtLink, Field, FormError, How, Spinner, useAction, useLoad, useT } from "../ui";

export function TelegramSettings() {
  const load = useLoad(() => api.telegram(), []);
  return (
    <div className="a-col">
      <Async load={load}>{(tg) => <TelegramBody tg={tg} setTg={load.setData} reload={() => void load.reload()} />}</Async>
    </div>
  );
}

function TelegramBody({ tg, setTg, reload }: { tg: Telegram; setTg: (tg: Telegram) => void; reload: () => void }) {
  const t = useT();
  const s = useSession();
  const [token, setToken] = useState("");
  const [link, setLink] = useState<string | null>(null);
  const [disconnecting, setDisconnecting] = useState(false);
  const act = useAction();
  const tokenOk = /^\d+:[\w-]+$/.test(token.trim());
  const waiting = tg.connected && !tg.linked;
  const { refresh } = s;

  // Start is pressed in Telegram, so ask the server until the chat is linked. A failed request
  // (the server restarting) changes nothing: the next one tries again.
  useEffect(() => {
    if (!waiting) return;
    let stop = false;
    const id = setInterval(async () => {
      const next = await api.telegram().catch(() => null);
      if (stop || !next || (next.connected && !next.linked)) return;
      setTg(next);
      setLink(null);
      refresh();
    }, 2000);
    return () => {
      stop = true;
      clearInterval(id);
    };
  }, [waiting, setTg, refresh]);

  const connectForm = (
    <form
      className="a-stack"
      onSubmit={async (e) => {
        e.preventDefault();
        const r = await act.run(() => api.connectTelegram(token.trim()));
        if (r) {
          setLink(r.link);
          setToken("");
          reload();
        }
      }}
    >
      <ol className="a-steps">
        <li>
          {t.tg.step1} <ExtLink href="https://t.me/BotFather">@BotFather</ExtLink> {t.tg.step1b}
        </li>
        <li>{t.tg.step2}</li>
        <li>{t.tg.step3}</li>
      </ol>
      <Field label={t.tg.token} hint={t.tg.tokenHint} error={token && !tokenOk ? t.tg.tokenInvalid : null}>
        <input className="a-input a-mono" value={token} onChange={(e) => setToken(e.target.value)} placeholder="123456789:AA…" autoComplete="off" spellCheck={false} />
      </Field>
      <FormError error={act.error} />
      <div className="a-row a-end">
        <button type="submit" className="a-btn primary" disabled={act.busy || !tokenOk}>
          {act.busy && <Spinner />}
          {t.tg.connect}
        </button>
      </div>
    </form>
  );

  return (
    <>
      <How>{t.tg.how}</How>
      <Card
        title={t.tg.title}
        aside={tg.connected ? tg.linked ? <Badge tone="green">{t.tg.linked}</Badge> : <Badge tone="amber">{t.tg.notLinked}</Badge> : <Badge>{t.tg.off}</Badge>}
      >
        {link && (
          <div className="a-callout is-hot">
            <div className="a-callout-text">
              <p className="a-callout-title">{t.tg.linkTitle}</p>
              <p>{t.tg.linkText}</p>
            </div>
            <div className="a-callout-actions">
              <a className="a-btn primary sm" href={link} target="_blank" rel="noopener noreferrer">
                {t.tg.openBot} ↗
              </a>
            </div>
          </div>
        )}
        {tg.connected ? (
          <div className="a-stack">
            <div className="a-kvs">
              <div className="a-kv">
                <span className="a-kv-k">{t.tg.bot}</span>
                <span className="a-kv-v">
                  <ExtLink href={`https://t.me/${tg.bot}`}>@{tg.bot}</ExtLink>
                </span>
              </div>
              <div className="a-kv">
                <span className="a-kv-k">{t.tg.chat}</span>
                <span className="a-kv-v">
                  {tg.linked ? (
                    t.tg.chatLinked
                  ) : (
                    <>
                      <Spinner /> {t.tg.chatWaiting}
                    </>
                  )}
                </span>
              </div>
            </div>
            {!tg.linked && !link && <p className="a-hint">{t.tg.relinkHint}</p>}
            <p className="a-hint">{t.tg.what}</p>
            <div className="a-row a-end">
              <button type="button" className="a-btn" onClick={() => setDisconnecting(true)}>
                {t.tg.disconnect}
              </button>
            </div>
            {!tg.linked && connectForm}
          </div>
        ) : (
          connectForm
        )}
      </Card>
      <ConfirmModal
        open={disconnecting}
        onClose={() => setDisconnecting(false)}
        title={t.tg.disconnect}
        text={t.tg.disconnectText}
        confirmLabel={t.tg.disconnect}
        onConfirm={async () => {
          await api.disconnectTelegram();
          setDisconnecting(false);
          setLink(null);
          reload();
          s.refresh();
        }}
      />
    </>
  );
}
