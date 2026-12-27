import { useState, type ReactNode } from "react";
import { api, type Invoice, type Sweep, type WebhookEvent } from "../api";
import { addressUrl, assetOf, chainOf, coin, dt, explorerName, priceOf, shortHash, statusBadge, txUrl, usd } from "../fmt";
import { NetLabel, TestTag } from "../NetworkMode";
import { Link } from "../router";
import { Page } from "../Shell";
import { useSession } from "../session";
import { Addr, Async, Badge, Callout, Card, ConfirmModal, CopyButton, ExtLink, Field, FormError, Modal, Spinner, Tag, useAction, useI18n, useLoad, type Tone } from "../ui";
import { invoiceTotal } from "./Decisions";
import { receivedCoin } from "./InvoiceTable";
import { dec } from "../../format";
import type { ADict, Lang } from "../i18n";

export function InvoicePage({ id }: { id: string }) {
  const { t, lang } = useI18n();
  const load = useLoad(() => api.invoice(id), [id]);
  const extra = useLoad(() => Promise.all([api.webhookEvents({ invoice_id: id, limit: 100 }).catch(() => null), api.sweeps({ invoice_id: id, limit: 100 }).catch(() => null)]), [id]);
  const inv = load.data;
  const title = inv ? (inv.order_id ? t.card.title(inv.order_id) : t.card.titleNoOrder) : t.card.titleNoOrder;
  const b = inv ? statusBadge(inv.status, t) : null;
  return (
    <Page
      title={title}
      sub={
        b && (
          <>
            <Badge tone={b.tone}>{b.label}</Badge>
            <TestTag testnet={inv!.testnet} />
            <span>{whatNext(inv!, t, lang)}</span>
          </>
        )
      }
      back={{ to: "/admin/invoices", label: t.nav.invoices }}
    >
      <Async load={load}>
        {(inv) => (
          <InvoiceBody
            inv={inv}
            events={extra.data?.[0]?.data ?? []}
            sweeps={extra.data?.[1]?.data ?? []}
            onChange={(next) => {
              load.setData(next);
              void extra.reload();
            }}
            reloadEvents={() => void extra.reload()}
          />
        )}
      </Async>
    </Page>
  );
}

/** What happens to the invoice by itself, where the status alone doesn't say it. */
function whatNext(inv: Invoice, t: ADict, lang: Lang): string | null {
  const waits = Date.now() < Date.parse(inv.late_until);
  if (inv.status === "detected") return t.card.nextDetected;
  if (inv.status === "expired" && inv.addresses.length && waits) return t.card.nextExpired(dt(inv.late_until, lang));
  if (inv.status === "pending" && !dec.isZero(inv.received)) return t.card.nextPart(dt(inv.late_until, lang));
  return null;
}

function InvoiceBody({ inv, events, sweeps, onChange, reloadEvents }: { inv: Invoice; events: WebhookEvent[]; sweeps: Sweep[]; onChange: (i: Invoice) => void; reloadEvents: () => void }) {
  const { t, lang } = useI18n();
  const s = useSession();
  const [accepting, setAccepting] = useState(false);
  const [refunding, setRefunding] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  // The explorers are those of the current mode: an invoice of the other one has no links.
  const ex = (inv.testnet === s.testnet && s.networks?.explorer_tx) || {};
  const paidNet = inv.payments[0]?.network ?? null;
  const addr = (paidNet && inv.addresses.find((a) => a.network === paidNet)) || (inv.addresses.length === 1 ? inv.addresses[0]! : null);
  const total = invoiceTotal(inv);
  const shortBy = dec.sub(total, inv.received);
  const got = receivedCoin(inv);
  const decide = inv.status === "underpaid" || inv.status === "review";
  const canCancel = ["new", "pending", "expired"].includes(inv.status) && !inv.payments.some((p) => p.status !== "dropped");
  const canRefund = ["paid", "underpaid", "review"].includes(inv.status);
  const pct = dec.isZero(total) ? 0 : Math.min(100, (Number(inv.received) / Number(total)) * 100);

  return (
    <div className="a-grid-invoice">
      <div className="a-col">
        {decide && (
          <Callout
            hot
            title={inv.status === "underpaid" ? t.card.underBy(usd(shortBy), `${(100 - pct).toFixed(1)}%`) : t.card.reviewTitle}
            progress={inv.status === "underpaid" ? pct : undefined}
            what={inv.status === "underpaid" ? t.card.underWhat(usd(inv.received), usd(total)) : t.dec.reviewWhat}
            todo={inv.status === "underpaid" ? t.card.underTodo : t.dec.reviewTodo}
          >
            <button type="button" className="a-btn primary sm" onClick={() => setAccepting(true)}>
              {inv.status === "underpaid" ? t.dec.accept : t.dec.acceptManual}
            </button>
            <button type="button" className="a-btn sm" onClick={() => setRefunding(true)}>
              {t.card.markRefund}
            </button>
          </Callout>
        )}

        <Card title={t.card.sum}>
          <div className="a-huge">{priceOf(inv)}</div>
          <div className="a-kvs">
            <KV
              k={t.card.price}
              v={
                <span>
                  <span className="a-num">{usd(inv.amount)}</span>
                  {inv.price && <span className="a-sec"> · 1 {inv.price.currency} = ${inv.price.rate.replace(/^(\d+\.0*\d{1,4}).*/, "$1")}</span>}
                </span>
              }
            />
            {addr && (
              <KV
                k={t.card.networkFee(chainOf(addr.network))}
                v={
                  dec.isZero(addr.network_fee) ? (
                    <span className="a-sec">{t.card.shopPays}</span>
                  ) : (
                    <span>
                      <span className="a-num">+{usd(addr.network_fee)}</span> <span className="a-sec">{t.card.clientPays}</span>
                    </span>
                  )
                }
              />
            )}
            {addr && (
              <KV
                k={t.card.total}
                v={
                  <span>
                    <span className="a-num">{coin(addr.amount_due)}</span> <span className="a-unit">{assetOf(addr.network)}</span> <span className="a-sec">· {usd(addr.total)}</span>
                  </span>
                }
              />
            )}
            <KV
              k={t.card.received}
              v={
                got ? (
                  <span>
                    <span className="a-num">{got.amount}</span> <span className="a-unit">{assetOf(got.network)}</span> <span className="a-sec">· {usd(inv.received)}</span>
                  </span>
                ) : (
                  <span className="a-mute">—</span>
                )
              }
            />
            {inv.status === "underpaid" && <KV k={t.card.missing} v={<span className="a-num a-amb">{usd(shortBy)}</span>} />}
            {!dec.isZero(inv.overpaid_amount) && <KV k={t.card.overpaid} v={<span className="a-num">{usd(inv.overpaid_amount)}</span>} />}
          </div>
          {inv.status === "paid" && !dec.isZero(inv.overpaid_amount) && <p className="a-hint">{t.card.overpaidNote}</p>}
        </Card>

        <Card title={t.card.payments} className={inv.payments.length ? "is-flush" : ""}>
          {inv.payments.length ? (
            <div className="a-table a-pay-table" role="table">
              <div className="a-tr a-th" role="row">
                <span>{t.col.tx}</span>
                <span className="r">{t.col.amount}</span>
                <span>{t.col.status}</span>
                <span>{t.col.time}</span>
              </div>
              {inv.payments.map((p) => {
                const url = txUrl(ex[p.network], p.tx_hash);
                const tone: Tone = p.status === "confirmed" ? "green" : p.status === "dropped" ? "gray" : "blue";
                return (
                  <div key={p.payment_id} className="a-tr" role="row">
                    <span className="a-mono">
                      {url ? <ExtLink href={url}>{shortHash(p.tx_hash)}</ExtLink> : shortHash(p.tx_hash)}
                    </span>
                    <span className="r">
                      <span className="a-num">{coin(p.amount)}</span>
                      <span className="a-unit">
                        <NetLabel id={p.network}>{p.network.startsWith("usdt") ? null : assetOf(p.network)}</NetLabel>
                      </span>
                    </span>
                    <span>
                      <Badge tone={tone}>{t.payStatus[p.status]}</Badge>
                    </span>
                    <span className="a-time a-sec">{dt(p.seen_at, lang)}</span>
                  </div>
                );
              })}
            </div>
          ) : (
            <p className="a-muted">{inv.addresses.length ? t.card.noPaymentsYet : t.card.noNetworkYet}</p>
          )}
        </Card>

        {inv.addresses.length > 0 && (
          <Card title={t.card.addresses}>
            {inv.addresses.map((a) => {
              const sw = sweeps.find((x) => x.address === a.address);
              const url = addressUrl(ex[a.network], a.address);
              return (
                <div key={a.network} className="a-inset a-stack-sm">
                  <div className="a-row a-between">
                    <span className="a-strong">
                      <NetLabel id={a.network} />
                    </span>
                    <span>
                      <span className="a-num">{coin(a.amount_due)}</span> <span className="a-unit">{assetOf(a.network)}</span>
                    </span>
                  </div>
                  <Addr value={a.address} />
                  <span className="a-row a-gap-sm">
                    <span className="a-hint">{a.network.startsWith("usdt") ? t.card.serverAddress : t.card.ownAddress}</span>
                    {url && <ExtLink href={url}>{explorerName(url)}</ExtLink>}
                  </span>
                  {sw && <SweepLine sweep={sw} />}
                </div>
              );
            })}
          </Card>
        )}

        <Card title={t.card.history}>
          <History inv={inv} />
        </Card>
      </div>

      <div className="a-col">
        <Card title={t.card.details}>
          <div className="a-kvs">
            <KV
              k="ID"
              v={
                <span className="a-row a-gap-sm">
                  <span className="a-mono a-ellipsis">{inv.id}</span>
                  <CopyButton text={inv.id} className="a-btn xs" />
                </span>
              }
            />
            {inv.order_id && <KV k={t.col.order} v={<span className="a-mono">#{inv.order_id}</span>} />}
            {inv.link_id && <KV k={t.card.fromLink} v={<Link to="/admin/invoices?tab=reusable" className="a-link">{t.open}</Link>} />}
            {inv.description && <KV k={t.col.description} v={inv.description} />}
            <KV k={t.card.created} v={<span className="a-time">{dt(inv.created_at, lang)}</span>} />
            <KV k={t.card.timer} v={<span className="a-time">{t.card.until(dt(inv.expires_at, lang))}</span>} />
            {inv.paid_at && <KV k={t.card.paidAt} v={<span className="a-time">{dt(inv.paid_at, lang)}</span>} />}
            {inv.metadata && <KV k="metadata" v={<span className="a-mono a-wrap">{JSON.stringify(inv.metadata)}</span>} />}
          </div>
        </Card>

        <Card title={t.card.actions}>
          <div className="a-linkbox">
            <span className="a-mono a-linkbox-url">{inv.checkout_url.replace(/^https?:\/\//, "")}</span>
            <CopyButton text={inv.checkout_url} />
          </div>
          <div className="a-stack-sm">
            <a className="a-btn" href={inv.checkout_url} target="_blank" rel="noopener noreferrer">
              {t.card.openCheckout} ↗
            </a>
            {canRefund && !decide && (
              <button type="button" className="a-btn" onClick={() => setRefunding(true)}>
                {t.card.markRefund}
              </button>
            )}
            {canCancel && (
              <button type="button" className="a-btn" onClick={() => setCancelling(true)}>
                {t.card.cancelInvoice}
              </button>
            )}
          </div>
          {inv.status === "refunded" && <p className="a-hint">{t.card.refunded}</p>}
        </Card>

        <Card title={t.card.webhooks}>
          {events.length ? (
            <div className="a-stack-sm">
              {events.map((e) => (
                <WebhookRow key={e.id} e={e} onResent={reloadEvents} />
              ))}
            </div>
          ) : (
            <p className="a-muted">{t.card.noWebhooks}</p>
          )}
        </Card>
      </div>

      <ConfirmModal
        open={accepting}
        onClose={() => setAccepting(false)}
        title={inv.status === "underpaid" ? t.dec.accept : t.dec.acceptManual}
        text={t.dec.acceptConfirm(inv.order_id ? `#${inv.order_id}` : inv.id, usd(inv.received), usd(invoiceTotal(inv)))}
        confirmLabel={inv.status === "underpaid" ? t.dec.accept : t.dec.acceptManual}
        onConfirm={async () => {
          onChange(await api.accept(inv.id));
          setAccepting(false);
          s.refresh();
        }}
      />
      <ConfirmModal
        open={cancelling}
        onClose={() => setCancelling(false)}
        title={t.card.cancelInvoice}
        text={t.card.cancelText}
        confirmLabel={t.card.cancelInvoice}
        onConfirm={async () => {
          onChange(await api.cancelInvoice(inv.id));
          setCancelling(false);
          s.refresh();
        }}
      />
      <RefundModal open={refunding} onClose={() => setRefunding(false)} inv={inv} onDone={(i) => (onChange(i), setRefunding(false), s.refresh())} />
    </div>
  );
}

function KV({ k, v }: { k: string; v: ReactNode }) {
  return (
    <div className="a-kv">
      <span className="a-kv-k">{k}</span>
      <span className="a-kv-v">{v}</span>
    </div>
  );
}

function SweepLine({ sweep }: { sweep: Sweep }) {
  const { t, lang } = useI18n();
  const s = useSession();
  const tx = sweep.transfer_tx ? txUrl(s.networks?.explorer_tx[sweep.network], sweep.transfer_tx) : null;
  return (
    <div className="a-row a-wrap a-gap-sm a-sweep-line">
      <span className="a-sec">{t.card.sweep}</span>
      <Badge tone={sweepTone(sweep.status)}>{t.sweepStatus[sweep.status]}</Badge>
      {sweep.finished_at && <span className="a-time a-sec">{dt(sweep.finished_at, lang)}</span>}
      {tx && <ExtLink href={tx}>{shortHash(sweep.transfer_tx!)}</ExtLink>}
    </div>
  );
}

export function sweepTone(st: Sweep["status"]): Tone {
  return st === "done" ? "green" : st === "review" ? "amber" : st === "skipped" ? "gray" : "blue";
}

function History({ inv }: { inv: Invoice }) {
  const { t, lang } = useI18n();
  const items: { at: string; text: string; tone?: string }[] = [{ at: inv.created_at, text: t.card.hCreated }];
  for (const p of inv.payments) items.push({ at: p.seen_at, text: t.card.hSeen(`${coin(p.amount)} ${assetOf(p.network)}`, chainOf(p.network)), tone: "is-blue" });
  const expired = Date.parse(inv.expires_at) < Date.now();
  if (expired && inv.status !== "cancelled" && (!inv.paid_at || Date.parse(inv.paid_at) > Date.parse(inv.expires_at))) items.push({ at: inv.expires_at, text: t.card.hExpired });
  if (inv.paid_at) items.push({ at: inv.paid_at, text: inv.late ? t.card.hPaidLate : t.card.hPaid, tone: "is-green" });
  if (inv.status === "refunded") items.push({ at: "", text: t.card.hRefunded });
  if (inv.status === "cancelled") items.push({ at: "", text: t.card.hCancelled });
  items.sort((a, b) => (a.at && b.at ? Date.parse(a.at) - Date.parse(b.at) : a.at ? -1 : 1));
  return (
    <ol className="a-timeline">
      {items.map((i, n) => (
        <li key={n} className={i.tone}>
          <span>{i.text}</span>
          <span className="a-time a-sec">{i.at ? dt(i.at, lang) : ""}</span>
        </li>
      ))}
    </ol>
  );
}

function WebhookRow({ e, onResent }: { e: WebhookEvent; onResent: () => void }) {
  const { t, lang } = useI18n();
  const [busy, setBusy] = useState(false);
  const tone: Tone = e.status === "delivered" ? "green" : e.status === "failed" ? "amber" : "blue";
  return (
    <div className="a-webhook">
      <div className="a-row a-between">
        <span className="a-mono">{e.type}</span>
        <span className="a-time a-sec">{dt(e.created_at, lang)}</span>
      </div>
      <div className="a-row a-between a-wrap a-gap-sm">
        <span className="a-row a-gap-sm">
          <Badge tone={tone}>{t.hookStatus[e.status]}</Badge>
          <span className="a-sec">
            {[e.last_status ?? e.last_error, t.attempts(e.attempts)].filter(Boolean).join(" · ")}
          </span>
        </span>
        <button
          type="button"
          className="a-btn xs"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            await api.resendWebhook(e.id).catch(() => undefined);
            setBusy(false);
            onResent();
          }}
        >
          {busy && <Spinner />}
          {t.resend}
        </button>
      </div>
    </div>
  );
}

function RefundModal({ open, onClose, inv, onDone }: { open: boolean; onClose: () => void; inv: Invoice; onDone: (i: Invoice) => void }) {
  const { t } = useI18n();
  const [hash, setHash] = useState("");
  const act = useAction();
  return (
    <Modal open={open} onClose={onClose} title={t.card.markRefund}>
      <form
        className="a-stack"
        onSubmit={async (e) => {
          e.preventDefault();
          const r = await act.run(() => api.refund(inv.id, hash.trim()));
          if (r) onDone(r);
        }}
      >
        <p className="a-text">{t.card.refundText}</p>
        <Field label={t.card.refundHash} hint={t.card.refundHint}>
          <input className="a-input a-mono" value={hash} onChange={(e) => setHash(e.target.value)} minLength={10} maxLength={100} required autoFocus />
        </Field>
        <FormError error={act.error} />
        <div className="a-row a-end">
          <button type="button" className="a-btn" onClick={onClose}>
            {t.cancel}
          </button>
          <button type="submit" className="a-btn primary" disabled={act.busy || hash.trim().length < 10}>
            {act.busy && <Spinner />}
            {t.card.markRefund}
          </button>
        </div>
      </form>
    </Modal>
  );
}
