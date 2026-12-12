import { useState, type ReactNode } from "react";
import { api, type Attention, type Invoice } from "../api";
import { addressUrl, assetOf, fromUnits, NET, netShort, shortAddr, txUrl, usd } from "../fmt";
import { Link } from "../router";
import { useSession } from "../session";
import { Callout, ConfirmModal, ExtLink, FormError, Spinner, useAction, useT } from "../ui";

/** The USD total the customer had to pay: price + network fee of the network they paid in. */
export function invoiceTotal(inv: Invoice): string {
  const net = inv.payments[0]?.network ?? (inv.addresses.length === 1 ? inv.addresses[0]!.network : null);
  const a = net ? inv.addresses.find((x) => x.network === net) : null;
  return a?.total ?? inv.amount;
}

const orderLabel = (inv: Invoice) => (inv.order_id ? `#${inv.order_id}` : inv.id);

/** Underpaid / held by AML: accept as paid or open the invoice. */
export function InvoiceDecision({ inv, onDone }: { inv: Invoice; onDone: () => void }) {
  const t = useT();
  const s = useSession();
  const [confirm, setConfirm] = useState(false);
  const under = inv.status === "underpaid";
  return (
    <>
      <Callout
        title={under ? t.dec.underTitle(orderLabel(inv)) : t.dec.reviewTitle(orderLabel(inv))}
        what={under ? t.dec.underWhat(usd(inv.received), usd(invoiceTotal(inv))) : t.dec.reviewWhat}
        todo={under ? t.dec.underTodo : t.dec.reviewTodo}
      >
        <button type="button" className="a-btn sm primary" onClick={() => setConfirm(true)}>
          {under ? t.dec.accept : t.dec.acceptManual}
        </button>
        <Link to={`/admin/invoices/${inv.id}`} className="a-btn sm">
          {t.open}
        </Link>
      </Callout>
      <ConfirmModal
        open={confirm}
        onClose={() => setConfirm(false)}
        title={under ? t.dec.accept : t.dec.acceptManual}
        text={t.dec.acceptConfirm(orderLabel(inv), usd(inv.received))}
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
function ActButton({ run, onDone, primary, children }: { run: () => Promise<unknown>; onDone: () => void; primary?: boolean; children: ReactNode }) {
  const act = useAction();
  return (
    <>
      <button
        type="button"
        className={`a-btn sm${primary ? " primary" : ""}`}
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
    const txLink = tx && <ExtLink href={tx} className="a-btn sm">{t.dec.openTx}</ExtLink>;
    if (item.kind === "deposit_review") {
      return (
        <Callout title={t.dec.depositTitle(amount)} what={t.dec.depositWhat(item.customer_id)} todo={t.dec.depositTodo}>
          <ActButton primary run={() => api.creditPayment(item.id)} onDone={onDone}>
            {t.dec.depositCredit}
          </ActButton>
          <ActButton run={() => api.paymentHandled(item.id)} onDone={onDone}>
            {t.dec.depositReject}
          </ActButton>
          {txLink}
        </Callout>
      );
    }
    return (
      <Callout title={t.dec.orphanTitle(amount)} what={t.dec.orphanWhat(netShort(item.network), shortAddr(item.address))} todo={t.dec.orphanTodo}>
        <ActButton primary run={() => api.paymentHandled(item.id)} onDone={onDone}>
          {t.dec.handled}
        </ActButton>
        <Link to={`/admin/invoices/${item.invoice_id}`} className="a-btn sm">
          {t.dec.openInvoice}
        </Link>
        {txLink}
      </Callout>
    );
  }
  if (item.kind === "sweep_review") {
    const addr = addressUrl(ex[item.network], item.address);
    return (
      <Callout title={t.dec.sweepTitle(netShort(item.network))} what={t.dec.sweepWhat(shortAddr(item.address), item.error)} todo={t.dec.sweepTodo}>
        <ActButton primary run={() => api.recheckSweep(item.id)} onDone={onDone}>
          {t.dec.recheck}
        </ActButton>
        <Link to="/admin/settings/wallet#sweeps" className="a-btn sm">
          {t.dec.sweepJournal}
        </Link>
        {addr && <ExtLink href={addr} className="a-btn sm">{t.dec.openAddress}</ExtLink>}
      </Callout>
    );
  }
  if (item.kind === "low_gas") {
    return (
      <Callout title={t.dec.gasTitle(item.coin)} what={t.dec.gasWhat(`${item.balance} ${item.coin}`)} todo={t.dec.gasTodo}>
        <Link to="/admin/settings/wallet#gas" className="a-btn sm">
          {t.dec.gasOpen}
        </Link>
      </Callout>
    );
  }
  return null;
}

export function GapNotice({ item, onDone }: { item: Extract<Attention, { kind: "chain_gap" }>; onDone: () => void }) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  return (
    <Callout title={t.dec.gapTitle(netShort(item.network))} what={t.dec.gapWhat(item.from, item.to, item.invoices.length)} todo={t.dec.gapTodo}>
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
      {item.invoices.slice(0, 5).map((id) => (
        <Link key={id} to={`/admin/invoices/${id}`} className="a-link a-mono">
          {id}
        </Link>
      ))}
    </Callout>
  );
}
