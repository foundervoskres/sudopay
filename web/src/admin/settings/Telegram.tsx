import { useEffect, useState } from "react";
import { api, type Telegram } from "../api";
import { useCloud } from "../hosting";
import { useSession } from "../session";
import { Async, Badge, Card, ConfirmModal, ExtLink, Field, FormError, Segmented, Spinner, useAction, useI18n, useLoad, useT } from "../ui";

export function TelegramSettings() {
  const load = useLoad(() => api.telegram(), []);
  return (
    <div className="a-col">
      <Async load={load}>{(tg) => <TelegramBody tg={tg} setTg={load.setData} reload={() => void load.reload()} />}</Async>
      <WhatComes />
    </div>
  );
}

function TelegramBody({ tg, setTg, reload }: { tg: Telegram; setTg: (tg: Telegram) => void; reload: () => void }) {
  const { t, lang } = useI18n();
  const s = useSession();
  const langAct = useAction();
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
        const r = await act.run(() => api.connectTelegram(token.trim(), lang));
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
              <div className="a-kv a-kv-mid">
                <span className="a-kv-k">{t.tg.bot}</span>
                <span className="a-kv-v a-between">
                  <ExtLink href={`https://t.me/${tg.bot}`}>@{tg.bot}</ExtLink>
                  <button type="button" className="a-btn sm" onClick={() => setDisconnecting(true)}>
                    {t.tg.disconnect}
                  </button>
                </span>
              </div>
              <div className="a-kv">
                <span className="a-kv-k">{t.tg.chat}</span>
                <span className="a-kv-v">
                  {tg.linked ? (
                    <Recipient tg={tg} />
                  ) : (
                    <>
                      <Spinner /> {t.tg.chatWaiting}
                    </>
                  )}
                </span>
              </div>
              <div className="a-kv a-kv-mid">
                <span className="a-kv-k">{t.tg.lang}</span>
                <span className="a-kv-v">
                  <Segmented
                    label={t.tg.lang}
                    value={tg.lang}
                    options={[
                      { value: "ru", label: "RU" },
                      { value: "en", label: "EN" },
                    ]}
                    onChange={async (v) => {
                      const r = await langAct.run(() => api.telegramLang(v));
                      if (r) setTg({ ...tg, lang: r.lang });
                    }}
                  />
                </span>
              </div>
            </div>
            <FormError error={langAct.error} />
            {!tg.linked && !link && <p className="a-hint">{t.tg.relinkHint}</p>}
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

/** Who gets the messages, in one line: the name, the @tag when there is one, and the id. */
function Recipient({ tg }: { tg: Extract<Telegram, { connected: true }> }) {
  const t = useT();
  return (
    <span>
      {tg.name || (!tg.username && t.tg.chatLinked)}
      {tg.name && tg.username && " · "}
      {tg.username && <ExtLink href={`https://t.me/${tg.username}`}>@{tg.username}</ExtLink>}
      {" · "}
      <span className="a-sec">
        ID&nbsp;<span className="a-mono">{tg.chat_id}</span>
      </span>
    </span>
  );
}

/** Every message the bot sends (src/notify/messages.ts), with the same dots. */
function WhatComes() {
  const { t, lang } = useI18n();
  const cloud = useCloud();
  const g = t.tg;
  // The summary goes out at 07:00 UTC; shown in the owner's time.
  const time = new Date(Date.UTC(2026, 0, 1, 7)).toLocaleTimeString(lang, { hour: "2-digit", minute: "2-digit" });
  const groups: [title: string, items: [tone: "green" | "amber" | "red" | "blue", name: string, text: string][]][] = [
    [g.money, [["green", g.paid, g.paidText], ["green", g.topUp, g.topUpText]]],
    [
      g.decide,
      [
        ["amber", g.under, g.underText],
        ["amber", g.closed, g.closedText],
        ["amber", g.held, g.heldText],
        ["amber", g.sweep, g.sweepText],
        ["amber", g.gap, g.gapText],
      ],
    ],
    [g.urgent, [["red", g.address, g.addressText], ["red", g.gas, g.gasText]]],
    [g.state, [["amber", g.silent, g.silentText], ["blue", g.daily, g.dailyText(time)], ["blue", g.backup, g.backupText], ...(cloud === null ? ([["blue", g.version, g.versionText]] as ["blue", string, string][]) : [])]],
  ];
  return (
    <Card title={g.listTitle}>
      <div className="a-tg-groups">
        {groups.map(([title, items]) => (
          <section key={title}>
            <h3 className="a-tg-group">{title}</h3>
            <ul className="a-tg-list">
              {items.map(([tone, name, text]) => (
                <li key={name}>
                  <i className={`a-dot tone-${tone}`} aria-hidden="true" />
                  <span className="a-tg-name">{name}</span>
                  <span className="a-tg-text">{text}</span>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    </Card>
  );
}
