import { useState } from "react";
import { api, type Webhooks } from "../api";
import { dt, shortId } from "../fmt";
import { Link } from "../router";
import { Async, Badge, Card, Cmd, ConfirmModal, CopyButton, Empty, Field, FormError, How, Spinner, useAction, useI18n, useLoad, useT, type Tone } from "../ui";

export function ApiSettings() {
  const t = useT();
  const hooks = useLoad(() => api.webhooks(), []);
  return (
    <div className="a-col">
      <How>{t.apiS.how}</How>
      <ApiKeyCard />
      <Async load={hooks}>{(h) => <WebhooksCard key={h.url ?? ""} h={h} reload={() => void hooks.reload()} />}</Async>
    </div>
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
  const { t, lang } = useI18n();
  const [url, setUrl] = useState(h.url ?? "");
  const [saved, setSaved] = useState(false);
  const act = useAction();
  const [busy, setBusy] = useState<string | null>(null);
  const u = url.trim();
  const urlOk = !u || /^https?:\/\/\S+$/i.test(u);
  return (
    <Card title={t.apiS.hooksTitle}>
      <form
        className="a-stack"
        onSubmit={async (e) => {
          e.preventDefault();
          const ok = await act.run(() => api.saveWebhook(u || null));
          if (ok) {
            setSaved(true);
            reload();
          }
        }}
      >
        <Field label={t.apiS.url} hint={t.apiS.urlHint} error={urlOk ? null : t.apiS.urlInvalid}>
          <input className="a-input a-mono" type="url" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://shop.example.com/hooks/sudopay" />
        </Field>
        <FormError error={act.error} />
        <div className="a-row a-end">
          {saved && <span className="a-grn">{t.saved}</span>}
          <button type="submit" className="a-btn primary" disabled={act.busy || !urlOk}>
            {act.busy && <Spinner />}
            {t.save}
          </button>
        </div>
      </form>
      <div className="a-field">
        <span className="a-label">{t.apiS.secret}</span>
        <div className="a-linkbox">
          <span className="a-mono a-linkbox-url">{h.secret}</span>
          <CopyButton text={h.secret} />
        </div>
        <span className="a-hint">{t.apiS.secretHint}</span>
      </div>
      <span className="a-label">{t.apiS.journal}</span>
      {h.events.length ? (
        <div className="a-table a-hook-table" role="table">
          <div className="a-tr a-th" role="row">
            <span>{t.col.time}</span>
            <span>{t.apiS.event}</span>
            <span>{t.col.invoice}</span>
            <span>{t.col.status}</span>
            <span>{t.apiS.response}</span>
            <span />
          </div>
          {h.events.map((e) => {
            const tone: Tone = e.status === "delivered" ? "green" : e.status === "failed" ? "amber" : "blue";
            return (
              <div key={e.id} className="a-tr" role="row">
                <span className="a-mono a-sec">{dt(e.created_at, lang)}</span>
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
                      reload();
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
        <Empty title={t.apiS.noEvents} text={h.url ? t.apiS.noEventsText : t.apiS.noUrlText} />
      )}
    </Card>
  );
}
