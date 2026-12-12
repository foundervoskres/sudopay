import type { Invoice } from "../api";
import { assetOf, coin, dt, statusBadge, usd } from "../fmt";
import { NetLabel } from "../NetworkMode";
import { navigate } from "../router";
import { Badge, Tag, useI18n } from "../ui";
import { dec } from "../../format";

/** What arrived, in the coin of the network the customer paid in. */
export function receivedCoin(inv: Invoice): { amount: string; network: string } | null {
  const first = inv.payments.find((p) => p.status !== "dropped");
  if (!first) return null;
  const sum = dec.sum(inv.payments.filter((p) => p.network === first.network && p.status !== "dropped").map((p) => p.amount));
  return { amount: coin(sum), network: first.network };
}

export function invoiceNetwork(inv: Invoice): string | null {
  return inv.payments[0]?.network ?? (inv.addresses.length ? inv.addresses[inv.addresses.length - 1]!.network : null);
}

export function StatusCell({ inv }: { inv: Invoice }) {
  const { t } = useI18n();
  const b = statusBadge(inv.status, t);
  return (
    <>
      <Badge tone={b.tone}>{b.label}</Badge>
      {inv.status === "paid" && inv.late && <Tag>{t.tagLate}</Tag>}
      {inv.status === "paid" && !dec.isZero(inv.overpaid_amount) && <Tag>{t.tagOverpaid(usd(inv.overpaid_amount))}</Tag>}
    </>
  );
}

/** Invoices as rows; a click opens the invoice card. Rows that need a decision are tinted. */
export function InvoiceTable({ rows }: { rows: Invoice[] }) {
  const { t, lang } = useI18n();
  return (
    <div className="a-table a-inv-table" role="table">
      <div className="a-tr a-th" role="row">
        <span role="columnheader" className="c-date">
          {t.col.created}
        </span>
        <span role="columnheader" className="c-order">
          {t.col.order}
        </span>
        <span role="columnheader" className="c-desc">
          {t.col.description}
        </span>
        <span role="columnheader" className="r c-price">
          {t.col.price}
        </span>
        <span role="columnheader" className="r c-got">
          {t.col.received}
        </span>
        <span role="columnheader" className="c-net">
          {t.col.network}
        </span>
        <span role="columnheader" className="c-status">
          {t.col.status}
        </span>
      </div>
      {rows.map((inv) => {
        const got = receivedCoin(inv);
        const net = invoiceNetwork(inv);
        const hot = inv.status === "underpaid" || inv.status === "review";
        const open = () => navigate(`/admin/invoices/${inv.id}`);
        return (
          <div
            key={inv.id}
            className={`a-tr is-link${hot ? " is-hot" : ""}`}
            role="row"
            tabIndex={0}
            onClick={open}
            onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), open())}
          >
            <span className="a-mono a-sec c-date" role="cell">
              {dt(inv.created_at, lang)}
            </span>
            <span className="a-mono c-order" role="cell">
              {inv.order_id ? `#${inv.order_id}` : <span className="a-mute">{inv.id.slice(0, 12)}</span>}
            </span>
            <span className="c-desc" role="cell">
              {inv.description ?? <span className="a-mute">—</span>}
            </span>
            <span className="a-num r c-price" role="cell">
              {usd(inv.amount)}
            </span>
            <span className="r c-got" role="cell">
              {got ? (
                <>
                  <span className="a-num">{got.amount}</span>
                  <span className="a-unit">{assetOf(got.network)}</span>
                </>
              ) : (
                <span className="a-mute">—</span>
              )}
            </span>
            <span className="a-sec c-net" role="cell">
              {net ? <NetLabel id={net} /> : "—"}
            </span>
            <span className="c-status" role="cell">
              <StatusCell inv={inv} />
            </span>
          </div>
        );
      })}
    </div>
  );
}
