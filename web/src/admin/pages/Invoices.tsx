import { useEffect, useState } from "react";
import { api, type Attention, type Invoice, type InvoiceStatus } from "../api";
import { assetOf, netShort, saveCsv } from "../fmt";
import { navigate, type Loc } from "../router";
import { CreateButton, Page } from "../Shell";
import { useSession } from "../session";
import { Card, Empty, ErrorState, FormError, Loading, readPages, Spinner, TableFoot, useAction, useI18n, usePages, useT } from "../ui";
import { AttentionDecision, InvoiceDecision } from "./Decisions";
import { InvoiceTable, invoiceNetwork, receivedCoin } from "./InvoiceTable";
import { ReusableInvoices } from "./ReusableInvoices";

const STATUSES: InvoiceStatus[] = ["new", "pending", "detected", "paid", "underpaid", "review", "expired", "refunded", "cancelled"];
const TABS = ["all", "decide", "reusable", "orphans"] as const;
type Tab = (typeof TABS)[number];

export function InvoicesPage({ loc }: { loc: Loc }) {
  const { t } = useI18n();
  const s = useSession();
  const tab = TABS.find((x) => x === loc.query.get("tab")) ?? "all";
  const invoices = tab === "all" || tab === "decide";
  const status = loc.query.get("status") ?? "";
  const order = loc.query.get("order") ?? "";
  const [orderInput, setOrderInput] = useState(order);
  const [version, setVersion] = useState(0);

  const query = tab === "decide" ? { status: "underpaid,review" } : { status: status || undefined, order_id: order || undefined };

  const list = usePages<Invoice>(async (before) => (invoices ? api.invoices({ ...query, before }) : { data: [], next: null }), [tab, status, order, version]);
  const rows = list.data;

  useEffect(() => {
    const on = () => setVersion((v) => v + 1);
    window.addEventListener("sudopay:invoices-changed", on);
    return () => window.removeEventListener("sudopay:invoices-changed", on);
  }, []);

  const setQuery = (patch: Record<string, string>) => {
    const p = new URLSearchParams(loc.query);
    for (const [k, v] of Object.entries(patch)) v ? p.set(k, v) : p.delete(k);
    const qs = p.toString();
    navigate(`/admin/invoices${qs ? `?${qs}` : ""}`);
  };

  const orphans = (s.overview?.attention ?? []).filter((a): a is Extract<Attention, { kind: "payment_without_invoice" }> => a.kind === "payment_without_invoice");
  const decideCount = (s.overview?.attention ?? []).filter((a) => a.kind === "invoice_underpaid" || a.kind === "invoice_review").length;

  /** The whole list behind the filter, not only the rows on the screen. */
  const csv = useAction();
  const exportCsv = async () => {
    const all = await csv.run(() => readPages((before) => api.invoices({ ...query, limit: 100, before })));
    if (!all) return;
    const head = [t.col.created, "id", t.col.order, t.col.description, `${t.col.price}, USD`, t.newInvoice.ownPrice, t.col.received, t.col.network, t.col.status, "paid_at", t.nets.mode];
    saveCsv(
      [
        head,
        ...all.data.map((inv) => {
          const got = receivedCoin(inv);
          const net = invoiceNetwork(inv);
          return [inv.created_at, inv.id, inv.order_id, inv.description, inv.amount, inv.price ? `${inv.price.amount} ${inv.price.currency}` : "", got ? `${got.amount} ${assetOf(got.network)}` : "", net ? netShort(net) : "", inv.status, inv.paid_at, inv.testnet ? t.nets.test : t.nets.live];
        }),
      ],
      `sudopay-invoices-${new Date().toISOString().slice(0, 10)}.csv`,
    );
  };

  return (
    <Page
      title={t.nav.invoices}
      actions={
        <>
          {invoices && (
            <button type="button" className="a-btn" onClick={() => void exportCsv()} disabled={!rows?.length || csv.busy}>
              {csv.busy && <Spinner />}
              {t.inv.csv}
            </button>
          )}
          <CreateButton reusable={tab === "reusable"} />
        </>
      }
      tabs={
        <div className="a-tabs-line" role="tablist">
          {(
            [
              ["all", t.inv.tabAll],
              ["decide", decideCount ? `${t.inv.tabDecide} · ${decideCount}` : t.inv.tabDecide],
              ["reusable", t.reusable.tab],
              ["orphans", orphans.length ? `${t.inv.tabOrphans} · ${orphans.length}` : t.inv.tabOrphans],
            ] as [Tab, string][]
          ).map(([id, label]) => (
            <button key={id} type="button" role="tab" aria-selected={tab === id} className={tab === id ? "is-on" : ""} onClick={() => setQuery({ tab: id === "all" ? "" : id })}>
              {label}
            </button>
          ))}
        </div>
      }
    >
      <FormError error={csv.error} />
      {tab === "all" && (
        <form
          className="a-filters"
          onSubmit={(e) => {
            e.preventDefault();
            setQuery({ order: orderInput.trim() });
          }}
        >
          <input
            className="a-input a-mono a-search"
            placeholder={t.inv.orderSearch}
            value={orderInput}
            onChange={(e) => setOrderInput(e.target.value)}
            onBlur={() => orderInput.trim() !== order && setQuery({ order: orderInput.trim() })}
            aria-label={t.inv.orderSearch}
          />
          <select className="a-input a-select" value={status} onChange={(e) => setQuery({ status: e.target.value })} aria-label={t.col.status}>
            <option value="">{t.inv.statusAll}</option>
            {STATUSES.map((st) => (
              <option key={st} value={st}>
                {t.status[st]}
              </option>
            ))}
          </select>
          {(status || order) && (
            <button
              type="button"
              className="a-btn quiet"
              onClick={() => {
                setOrderInput("");
                setQuery({ status: "", order: "" });
              }}
            >
              {t.inv.reset}
            </button>
          )}
        </form>
      )}

      {tab === "reusable" ? (
        <ReusableInvoices />
      ) : tab === "orphans" ? (
        <OrphanList items={orphans} />
      ) : list.error && !rows ? (
        <ErrorState error={list.error} retry={() => void list.reload()} />
      ) : !rows ? (
        <Loading />
      ) : tab === "decide" ? (
        rows.length ? (
          <>
            <div className="a-card a-needs">
              {rows.map((inv) => (
                <InvoiceDecision key={inv.id} inv={inv} onDone={() => void list.reload()} />
              ))}
            </div>
            {list.hasMore && <TableFoot list={list} />}
          </>
        ) : (
          <Card>
            <Empty title={t.inv.noDecisions} text={t.inv.noDecisionsText} />
          </Card>
        )
      ) : rows.length ? (
        <>
          <Card className="is-flush">
            <InvoiceTable rows={rows} />
          </Card>
          <TableFoot list={list} />
        </>
      ) : (
        <Card>
          {status || order ? (
            <Empty title={t.inv.nothingFound} text={t.inv.nothingFoundText} />
          ) : (
            <Empty title={t.inv.empty} text={t.inv.emptyText}>
              <button type="button" className="a-btn primary" onClick={() => s.createInvoice()}>
                {t.createInvoice}
              </button>
            </Empty>
          )}
        </Card>
      )}
    </Page>
  );
}

function OrphanList({ items }: { items: Extract<Attention, { kind: "payment_without_invoice" }>[] }) {
  const t = useT();
  const s = useSession();
  if (!items.length) {
    return (
      <Card>
        <Empty title={t.inv.noOrphans} text={t.inv.noOrphansText} />
      </Card>
    );
  }
  return (
    <>
      <p className="a-how">{t.dec.orphanWhatAll}</p>
      <div className="a-card a-needs">
        {items.map((a) => (
          <AttentionDecision key={a.id} item={a} onDone={s.refresh} />
        ))}
      </div>
    </>
  );
}
