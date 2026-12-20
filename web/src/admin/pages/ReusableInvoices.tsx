import { useEffect, useState } from "react";
import { api, type PayLink } from "../api";
import { sum, usd } from "../fmt";
import { useSession } from "../session";
import { Async, Card, CopyButton, Empty, ErrorState, Switch, useLoad, useT } from "../ui";

/** Invoices paid many times (`links` in the API): how often each was paid, and its switch. */
export function ReusableInvoices() {
  const t = useT();
  const s = useSession();
  const load = useLoad(() => api.links(), []);
  const [error, setError] = useState<unknown>(null);
  const { reload } = load;

  useEffect(() => {
    const on = () => void reload();
    window.addEventListener("sudopay:invoices-changed", on);
    return () => window.removeEventListener("sudopay:invoices-changed", on);
  }, [reload]);

  const toggle = async (l: PayLink, active: boolean) => {
    setError(null);
    await api.setLinkActive(l.id, active).catch(setError);
    await reload();
  };

  return (
    <>
      {!!error && <ErrorState error={error} />}
      <Async load={load}>
        {({ data }) =>
          data.length ? (
            <>
              <p className="a-how">{t.reusable.how}</p>
              <Card className="is-flush">
                <div className="a-table a-link-table" role="table">
                  <div className="a-tr a-th" role="row">
                    <span>{t.newInvoice.description}</span>
                    <span className="r">{t.col.amount}</span>
                    <span>{t.reusable.link}</span>
                    <span className="r">{t.reusable.paid}</span>
                    <span className="r">{t.col.on}</span>
                  </div>
                  {data.map((l) => (
                    <div key={l.id} className={`a-tr${l.active ? "" : " is-off"}`} role="row">
                      <span title={l.title}>
                        <span className="a-ellipsis">{l.title}</span>
                      </span>
                      <span className="r">{l.amount ? <span className="a-num">{sum(l.amount, l.currency)}</span> : <span className="a-sec">{t.reusable.anyAmount}</span>}</span>
                      <span>
                        <a className="a-link a-mono a-ellipsis" href={l.url} target="_blank" rel="noopener noreferrer">
                          /l/{l.slug}
                        </a>
                        <CopyButton text={l.url} className="a-btn xs" />
                      </span>
                      <span className="r a-num">{t.reusable.paidLine(l.paid_count, usd(l.paid_total))}</span>
                      <span className="r">
                        <Switch checked={l.active} onChange={(v) => void toggle(l, v)} label={`${t.reusable.on}: ${l.title}`} />
                      </span>
                    </div>
                  ))}
                </div>
              </Card>
            </>
          ) : (
            <Card>
              <Empty title={t.reusable.empty} text={t.reusable.emptyText}>
                <button type="button" className="a-btn primary" onClick={() => s.createInvoice(true)}>
                  {t.createInvoice}
                </button>
              </Empty>
            </Card>
          )
        }
      </Async>
    </>
  );
}
