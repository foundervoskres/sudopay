import { useState } from "react";
import { api, type Webhooks } from "../api";
import { dt, shortId } from "../fmt";
import { useSession } from "../session";
import { Link, type Loc } from "../router";
import { SaveRow, useSaved, useScrollToHash } from "../settings/parts";
import { Page } from "../Shell";
import { Async, Badge, Card, Cmd, ConfirmModal, CopyButton, Empty, Field, FormError, More, ReauthModal, Spinner, useAction, useI18n, useLoad, usePages, useT, type Tone } from "../ui";

/** For the developer who connects the shop: the key, webhooks and what was delivered. */
export function ApiPage({ loc }: { loc: Loc }) {
  const t = useT();
  const hooks = useLoad(() => api.webhooks(), []);
  useScrollToHash(loc.hash);
  return (
    <Page title={t.apiS.title} how={t.apiS.how}>
      <ApiKeyCard />
      <Async load={hooks}>{(h) => <WebhooksCard h={h} reload={() => void hooks.reload()} />}</Async>
    </Page>
  );
}

function ApiKeyCard() {
  const t = useT();
  const [confirm, setConfirm] = useState(false);
  const [key, setKey] = useState<string | null>(null);
  const origin = window.location.origin;
  return (
    <Card title={t.apiS.keyTitle}>
      <p className="a-text a-sec">{t.apiS.keyText}</p>
      {key ? (
        <div className="a-stack-sm">
          <div className="a-linkbox">
            <span className="a-mono a-linkbox-url">{key}</span>
            <CopyButton text={key} className="a-btn sm primary" />
          </div>
          <span className="a-hint a-amb">{t.apiS.shownOnce}</span>
        </div>
      ) : (
        <div className="a-row">
          <button type="button" className="a-btn" onClick={() => setConfirm(true)}>
            {t.apiS.newKey}
          </button>
        </div>
      )}
      <span className="a-label">{t.apiS.example}</span>
      <Cmd cmd={`curl -X POST ${origin}/v1/invoices -H "Authorization: Bearer $SUDOPAY_KEY" -H "content-type: application/json" -d '{"amount":"49.00","order_id":"1042"}'`} />
      <p className="a-hint">{t.apiS.exampleHint}</p>
      <ConfirmModal
        open={confirm}
        onClose={() => setConfirm(false)}
        title={t.apiS.newKey}
        text={t.apiS.newKeyConfirm}
        confirmLabel={t.apiS.newKeyGo}
        onConfirm={async () => {
          const r = await api.rotateApiKey();
          setKey(r.api_key);
          setConfirm(false);
        }}
      />
    </Card>
  );
}

function WebhooksCard({ h, reload }: { h: Webhooks; reload: () => void }) {
  const t = useT();
  const [url, setUrl] = useState(h.url ?? "");
  const [saved, flashSaved] = useSaved();
  const act = useAction();
  const [asking, setAsking] = useState(false);
  const twoFa = useSession().twoFa;
  const u = url.trim();
  const urlOk = !u || /^https?:\/\/\S+$/i.test(u);
  return (
    <Card title={t.apiS.hooksTitle} id="webhooks">
      <form
        className="a-stack"
        onSubmit={async (e) => {
          e.preventDefault();
          const ok = await act.run(() => api.saveWebhook(u || null));
          if (ok) {
            flashSaved();
            reload();
          }
        }}
      >
        <Field label={t.apiS.url} hint={t.apiS.urlHint} error={urlOk ? null : t.apiS.urlInvalid}>
          <input className="a-input a-mono" type="url" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://shop.example.com/hooks/sudopay" />
        </Field>
        <FormError error={act.error} />
        <SaveRow busy={act.busy} saved={saved} disabled={!urlOk} />
      </form>
      <div className="a-field">
        <span className="a-label">{t.apiS.secret}</span>
        <div className="a-linkbox">
          <span className="a-mono a-linkbox-url">{h.secret}</span>
          <CopyButton text={h.secret} />
        </div>
        <span className="a-hint">{t.apiS.secretHint}</span>
        <div className="a-row">
          <button type="button" className="a-btn sm" onClick={() => setAsking(true)}>
            {t.apiS.newSecret}
          </button>
        </div>
      </div>
      <ReauthModal
        open={asking}
        onClose={() => setAsking(false)}
        title={t.apiS.newSecret}
        text={t.apiS.newSecretText}
        confirmLabel={t.apiS.newSecret}
        twoFa={twoFa}
        onConfirm={async (r) => {
          await api.newWebhookSecret(r);
          setAsking(false);
          reload();
        }}
      />
      <span className="a-label">{t.apiS.journal}</span>
      {h.url && <p className="a-hint">{t.apiS.retries}</p>}
      <EventLog hasUrl={!!h.url} />
    </Card>
  );
}

function EventLog({ hasUrl }: { hasUrl: boolean }) {
  const { t, lang } = useI18n();
  const [busy, setBusy] = useState<string | null>(null);
  const list = usePages((before) => api.webhookEvents({ limit: before ? 50 : 10, before }), []);
  return (
    <>
      <Async load={list}>
        {(rows) =>
          rows.length ? (
            <div className="a-table a-hook-table" role="table">
              <div className="a-tr a-th" role="row">
                <span>{t.col.time}</span>
                <span>{t.apiS.event}</span>
                <span>{t.col.invoice}</span>
                <span>{t.col.status}</span>
                <span>{t.apiS.response}</span>
                <span />
              </div>
              {rows.map((e) => {
                const tone: Tone = e.status === "delivered" ? "green" : e.status === "failed" ? "amber" : "blue";
                return (
                  <div key={e.id} className="a-tr" role="row">
                    <span className="a-time a-sec">{dt(e.created_at, lang)}</span>
                    <span className="a-mono">{e.type}</span>
                    <span className="a-mono">
                      {e.invoice_id ? (
                        <Link to={`/admin/invoices/${e.invoice_id}`} className="a-link">
                          {shortId(e.invoice_id)}
                        </Link>
                      ) : (
                        "—"
                      )}
                    </span>
                    <span>
                      <Badge tone={tone}>{t.hookStatus[e.status]}</Badge>
                    </span>
                    <span className="a-sec" title={e.last_error ?? undefined}>
                      {e.last_status ?? e.last_error ?? "—"} · {t.attempts(e.attempts)}
                    </span>
                    <span className="r">
                      <button
                        type="button"
                        className="a-btn xs"
                        disabled={busy === e.id}
                        onClick={async () => {
                          setBusy(e.id);
                          await api.resendWebhook(e.id).catch(() => undefined);
                          setBusy(null);
                          void list.reload();
                        }}
                      >
                        {t.resend}
                      </button>
                    </span>
                  </div>
                );
              })}
            </div>
          ) : (
            <Empty title={t.apiS.noEvents} text={hasUrl ? t.apiS.noEventsText : t.apiS.noUrlText} />
          )
        }
      </Async>
      <More list={list} className="a-btn sm" />
    </>
  );
}
