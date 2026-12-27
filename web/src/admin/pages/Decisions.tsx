import { useState, type ReactNode } from "react";
import { api, type Attention, type Invoice } from "../api";
import { addressUrl, assetOf, chainOf, dt, fromUnits, gasAmount, NET, shortAddr, txUrl, usd } from "../fmt";
import { Link } from "../router";
import { useSession } from "../session";
import { ConfirmModal, ExtLink, FormError, Spinner, useAction, useI18n, useT } from "../ui";
import { NetIcon } from "../../NetIcon";
import { invoiceNetwork } from "./InvoiceTable";

/** The USD total the customer had to pay: price + network fee of the network they paid in. */
export function invoiceTotal(inv: Invoice): string {
  const net = inv.payments[0]?.network ?? (inv.addresses.length === 1 ? inv.addresses[0]!.network : null);
  const a = net ? inv.addresses.find((x) => x.network === net) : null;
  return a?.total ?? inv.amount;
}

const orderLabel = (inv: Invoice) => (inv.order_id ? `#${inv.order_id}` : inv.id);

/** One quiet row: whose coin, what happened, what to press. Links are blue, buttons are grey: none of them is the main one of the page. */
function Notice({ network, title, text, children }: { network: string | null; title: string; text: ReactNode; children: ReactNode }) {
  return (
    <div className="a-notice">
      <span className="a-notice-ic">{network && <NetIcon id={network} size={32} />}</span>
      <div className="a-notice-text">
        <p className="a-strong">{title}</p>
        <p className="a-sec">{text}</p>
      </div>
      <div className="a-notice-actions">{children}</div>
    </div>
  );
}

/** Underpaid / held by AML: accept as paid or open the invoice. */
export function InvoiceDecision({ inv, onDone }: { inv: Invoice; onDone: () => void }) {
  const t = useT();
  const s = useSession();
  const [confirm, setConfirm] = useState(false);
  const under = inv.status === "underpaid";
  return (
    <>
      <Notice
        network={invoiceNetwork(inv)}
        title={under ? t.dec.underTitle(orderLabel(inv)) : t.dec.reviewTitle(orderLabel(inv))}
        text={under ? t.dec.underShort(usd(inv.received), usd(invoiceTotal(inv))) : t.dec.reviewShort}
      >
        <Link to={`/admin/invoices/${inv.id}`} className="a-link">
          {t.open}
        </Link>
        <button type="button" className="a-btn sm" onClick={() => setConfirm(true)}>
          {under ? t.dec.accept : t.dec.acceptManual}
        </button>
      </Notice>
      <ConfirmModal
        open={confirm}
        onClose={() => setConfirm(false)}
        title={under ? t.dec.accept : t.dec.acceptManual}
        text={t.dec.acceptConfirm(orderLabel(inv), usd(inv.received), usd(invoiceTotal(inv)))}
        confirmLabel={under ? t.dec.accept : t.dec.acceptManual}
        onConfirm={async () => {
          await api.accept(inv.id);
          setConfirm(false);
          s.refresh();
          onDone();
        }}
      />
    </>
  );
}

/** A button that runs one call and reloads the list; the error shows next to it. */
function ActButton({ run, onDone, children }: { run: () => Promise<unknown>; onDone: () => void; children: ReactNode }) {
  const act = useAction();
  return (
    <>
      <button
        type="button"
        className="a-btn sm"
        disabled={act.busy}
        onClick={async () => {
          if (await act.run(run)) onDone();
        }}
      >
        {act.busy && <Spinner />}
        {children}
      </button>
      <FormError error={act.error} />
    </>
  );
}

/** Everything that waits for the merchant and is not an invoice. */
export function AttentionDecision({ item, onDone }: { item: Attention; onDone: () => void }) {
  const t = useT();
  const s = useSession();
  const ex = s.networks?.explorer_tx ?? {};
  if (item.kind === "payment_without_invoice" || item.kind === "deposit_review") {
    const amount = `${fromUnits(item.amount, NET[item.network]?.decimals ?? 6)} ${assetOf(item.network)}`;
    const tx = txUrl(ex[item.network], item.tx_hash);
    const txLink = tx && <ExtLink href={tx} className="a-link">{t.dec.openTx}</ExtLink>;
    if (item.kind === "deposit_review") {
      return (
        <Notice network={item.network} title={t.dec.depositTitle(amount)} text={t.dec.depositWhat(item.customer_id)}>
          {txLink}
          <ActButton run={() => api.creditPayment(item.id)} onDone={onDone}>
            {t.dec.depositCredit}
          </ActButton>
          <ActButton run={() => api.paymentHandled(item.id)} onDone={onDone}>
            {t.dec.depositReject}
          </ActButton>
        </Notice>
      );
    }
    return (
      <Notice network={item.network} title={t.dec.orphanTitle(amount)} text={t.dec.orphanWhat}>
        {txLink}
        <Link to={`/admin/invoices/${item.invoice_id}`} className="a-link">
          {t.dec.openInvoice}
        </Link>
        <ActButton run={() => api.paymentHandled(item.id)} onDone={onDone}>
          {t.dec.handled}
        </ActButton>
      </Notice>
    );
  }
  if (item.kind === "sweep_review") {
    const addr = addressUrl(ex[item.network], item.address);
    const tx = item.tx_hash ? txUrl(ex[item.network], item.tx_hash) : null;
    return (
      <Notice network={item.network} title={t.dec.sweepTitle(chainOf(item.network))} text={t.dec.sweepWhat(shortAddr(item.address), item.error)}>
        {tx && <ExtLink href={tx} className="a-link">{t.dec.openTx}</ExtLink>}
        {addr && <ExtLink href={addr} className="a-link">{t.dec.openAddress}</ExtLink>}
        <ActButton run={() => api.recheckSweep(item.id)} onDone={onDone}>
          {t.dec.recheckShort}
        </ActButton>
      </Notice>
    );
  }
  if (item.kind === "low_gas") {
    return (
      <Notice network={item.network} title={t.dec.gasTitle(chainOf(item.network))} text={t.dec.gasWhat(`${gasAmount(item.balance ?? "0")} ${item.coin}`, item.lasts ?? 0)}>
        <Link to="/admin/wallet#gas" className="a-btn sm">
          {t.dec.gasOpen}
        </Link>
      </Notice>
    );
  }
  return null;
}

export function GapNotice({ item, onDone }: { item: Extract<Attention, { kind: "chain_gap" }>; onDone: () => void }) {
  const { t, lang } = useI18n();
  const [busy, setBusy] = useState(false);
  return (
    <Notice
      network={item.network}
      title={t.dec.gapTitle(chainOf(item.network))}
      text={
        <>
          {t.dec.gapWhat(dt(item.from, lang), dt(item.to, lang), item.invoices.length)}{" "}
          {item.invoices.slice(0, 5).map((id) => (
            <Link key={id} to={`/admin/invoices/${id}`} className="a-link a-mono a-notice-id">
              {id}
            </Link>
          ))}
        </>
      }
    >
      <button
        type="button"
        className="a-btn sm"
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          await api.dismissGap(item.index).catch(() => undefined);
          setBusy(false);
          onDone();
        }}
      >
        {t.dec.gapChecked}
      </button>
    </Notice>
  );
}
