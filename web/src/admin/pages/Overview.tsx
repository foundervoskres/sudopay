import { useEffect, useState, type ReactNode } from "react";
import { api, type Attention, type Overview } from "../api";
import { usd } from "../fmt";
import { Link } from "../router";
import { Page } from "../Shell";
import { useSession } from "../session";
import { Card, Cmd, Empty, FormError, Loading, Modal, Spinner, useAction, useLoad, useT } from "../ui";
import { IcCheck } from "../icons";
import { AttentionDecision, GapNotice, InvoiceDecision } from "./Decisions";
import { InvoiceTable } from "./InvoiceTable";

export function OverviewPage() {
  const t = useT();
  const s = useSession();
  const o = s.overview;
  const decisions = useLoad(() => api.invoices({ status: "underpaid,review", limit: 20 }), []);
  const recent = useLoad(() => api.invoices({ limit: 8 }), []);

  // A new invoice from the header shows up here right away.
  useEffect(() => {
    const on = () => void recent.reload();
    window.addEventListener("sudopay:invoices-changed", on);
    return () => window.removeEventListener("sudopay:invoices-changed", on);
  }, [recent]);

  if (!o) {
    return (
      <Page title={t.nav.overview}>
        <Loading />
      </Page>
    );
  }

  const other = o.attention.filter((a) => ["payment_without_invoice", "deposit_review", "sweep_review"].includes(a.kind));
  const gas = o.attention.filter((a) => a.kind === "low_gas");
  const gaps = o.attention.filter((a): a is Extract<Attention, { kind: "chain_gap" }> => a.kind === "chain_gap");
  const invoiceDecisions = decisions.data?.data ?? [];
  const decisionCount = invoiceDecisions.length + other.length;
  const reloadAll = () => {
    s.refresh();
    void decisions.reload();
    void recent.reload();
  };
  const checklistDone = Object.values({ ...o.checklist, two_fa: o.checklist.two_fa || o.two_fa_skipped }).every(Boolean);
  const noInvoices = recent.data !== null && recent.data.data.length === 0;

  const cards = (
    <>
      {decisionCount > 0 && (
        <Card
          title={t.ov.decisions(decisionCount)}
          aside={
            <Link to="/admin/invoices?tab=decide" className="a-link">
              {t.ov.allInInvoices}
            </Link>
          }
        >
          {invoiceDecisions.map((inv) => (
            <InvoiceDecision key={inv.id} inv={inv} onDone={reloadAll} />
          ))}
          {other.map((a) => (
            <AttentionDecision key={`${a.kind}:${"id" in a ? a.id : ""}`} item={a} onDone={reloadAll} />
          ))}
        </Card>
      )}

      {gaps.length + gas.length > 0 && (
        <Card
          title={t.ov.attention}
          aside={
            <Link to="/admin/health" className="a-link">
              {t.nav.health}
            </Link>
          }
        >
          {gas.map((a) => (
            <AttentionDecision key={(a as { network: string }).network} item={a} onDone={reloadAll} />
          ))}
          {gaps.map((g) => (
            <GapNotice key={`${g.index}:${g.at}`} item={g} onDone={reloadAll} />
          ))}
        </Card>
      )}
    </>
  );
  const hasCards = decisionCount + gaps.length + gas.length > 0;
  const empty = (
    <Card>
      <Empty title={t.ov.emptyTitle} text={t.ov.emptyText}>
        <div className="a-row a-center-row">
          <button type="button" className="a-btn primary" onClick={s.createInvoice}>
            {t.createInvoice}
          </button>
          <Link to="/admin/settings/api" className="a-link">
            {t.ov.howApi}
          </Link>
        </div>
      </Empty>
    </Card>
  );
  // The checklist stands next to whatever there is to stand next to; alone it takes the whole row.
  const beside = hasCards || noInvoices;

  return (
    <Page title={t.nav.overview}>
      <div className="a-stats">
        <Stat label={t.ov.volumeToday} value={usd(o.volume_today)} />
        <Stat label={t.ov.paidToday} value={String(o.counts.paid_today)} />
        <Stat label={t.ov.open} value={String(o.counts.open)} />
      </div>

      {checklistDone ? (
        <>
          {cards}
          {noInvoices && empty}
        </>
      ) : beside ? (
        <div className={`a-grid-overview${hasCards ? "" : " is-even"}`}>
          {hasCards ? (
            <div className="a-col">
              {cards}
              {noInvoices && empty}
            </div>
          ) : (
            empty
          )}
          <SetupChecklist o={o} />
        </div>
      ) : (
        <SetupChecklist o={o} wide />
      )}

      {!noInvoices && (
        <Card
          className="is-flush"
          title={t.ov.recent}
          aside={
            <Link to="/admin/invoices" className="a-link">
              {t.ov.allInvoices}
            </Link>
          }
        >
          {recent.data ? <InvoiceTable rows={recent.data.data} /> : <Loading />}
        </Card>
      )}
    </Page>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="a-card a-stat">
      <span className="a-lbl">{label}</span>
      <span className="a-big">{value}</span>
    </div>
  );
}

function SetupChecklist({ o, wide }: { o: Overview; wide?: boolean }) {
  const t = useT();
  const s = useSession();
  const { checklist } = o;
  const [skipping, setSkipping] = useState(false);
  const [domainOpen, setDomainOpen] = useState(() => window.location.hash === "#domain");
  useEffect(() => {
    const on = () => window.location.hash === "#domain" && setDomainOpen(true);
    window.addEventListener("sudopay:navigate", on);
    return () => window.removeEventListener("sudopay:navigate", on);
  }, []);
  const items: { key: string; done: boolean; title: string; sub: string; action?: ReactNode; extra?: ReactNode }[] = [
    { key: "telegram", done: checklist.telegram, title: t.ck.telegram, sub: checklist.telegram ? t.ck.telegramDone : t.ck.telegramSub, action: <Link to="/admin/settings/telegram" className="a-btn sm">{t.ck.connect}</Link> },
    { key: "file", done: checklist.backup_file, title: t.ck.file, sub: checklist.backup_file ? (o.backup_daily ? t.ck.fileDaily : t.ck.fileDone) : t.ck.fileSub, action: <Link to="/admin/settings/backup" className="a-btn sm">{t.ck.setUp}</Link> },
    { key: "words", done: checklist.backup_key, title: t.ck.words, sub: checklist.backup_key ? t.ck.wordsDone : t.ck.wordsSub, action: <Link to="/admin/settings/backup#words" className="a-btn sm">{t.ck.write}</Link> },
    ...(checklist.two_fa || !o.two_fa_skipped
      ? [
          {
            key: "2fa",
            done: checklist.two_fa,
            title: t.ck.twoFa,
            sub: checklist.two_fa ? t.ck.twoFaDone : t.ck.twoFaSub,
            action: (
              <>
                <button type="button" className="a-chk-skip" onClick={() => setSkipping(true)}>
                  {t.ck.skip}
                </button>
                <Link to="/admin/settings/access#twofa" className="a-btn sm">
                  {t.ck.enable}
                </Link>
              </>
            ),
          },
        ]
      : []),
    {
      key: "domain",
      done: checklist.domain,
      title: t.ck.domain,
      sub: checklist.domain ? window.location.host : t.ck.domainSub(window.location.origin),
      action: (
        <button type="button" className="a-btn sm" onClick={() => setDomainOpen(!domainOpen)} aria-expanded={domainOpen}>
          {t.ck.howTo}
        </button>
      ),
      extra: domainOpen && !checklist.domain ? <DomainSteps /> : null,
    },
    { key: "wallet", done: checklist.collect_addresses, title: t.ck.wallet, sub: checklist.collect_addresses ? t.ck.walletDone : t.ck.walletSub, action: <Link to="/admin/settings/wallet" className="a-btn sm">{t.ck.fill}</Link> },
    { key: "shop", done: checklist.shop, title: t.ck.shop, sub: t.ck.shopSub, action: <Link to="/admin/settings/shop" className="a-btn sm">{t.ck.fill}</Link> },
    {
      key: "payment",
      done: checklist.payment,
      title: t.ck.payment,
      sub: checklist.payment ? t.ck.paymentDone : t.ck.paymentSub,
      action: (
        <button type="button" className="a-btn sm" onClick={s.createInvoice}>
          {t.ck.createInvoice}
        </button>
      ),
    },
  ];
  const done = items.filter((i) => i.done).length;
  if (done === items.length) return null;
  return (
    <Card title={t.ck.title(done, items.length)} aside={<span className="a-hint">{t.ck.disappears}</span>} id="domain">
      <div className={`a-checklist${wide ? " is-wide" : ""}`}>
        {items.map((i) => (
          <div key={i.key} className="a-chk">
            <div className="a-chk-row">
              <span className={`a-chk-mark${i.done ? " is-done" : ""}`} aria-label={i.done ? t.ck.doneLabel : t.ck.todoLabel}>
                {i.done && <IcCheck />}
              </span>
              <span className="a-chk-text">
                <span className="a-strong">{i.title}</span>
                <span className="a-sub">{i.sub}</span>
              </span>
              {!i.done && i.action}
            </div>
            {i.extra}
          </div>
        ))}
      </div>
      {skipping && <SkipTwoFa onClose={() => setSkipping(false)} />}
    </Card>
  );
}

/** "Without 2FA for sure?": takes the item off the list. The banner and the switch in Access stay. */
function SkipTwoFa({ onClose }: { onClose: () => void }) {
  const t = useT();
  const s = useSession();
  const act = useAction();
  return (
    <Modal open onClose={onClose} title={t.ck.skipTitle}>
      <div className="a-stack">
        <p className="a-text">{t.ck.skipText}</p>
        <p className="a-hint">{t.ck.skipLater}</p>
        <FormError error={act.error} />
        <div className="a-row a-end">
          <button
            type="button"
            className="a-btn"
            disabled={act.busy}
            onClick={async () => {
              if (!(await act.run(() => api.twoFaSkip()))) return;
              onClose();
              s.refresh();
            }}
          >
            {act.busy && <Spinner />}
            {t.ck.skipGo}
          </button>
          <Link to="/admin/settings/access#twofa" className="a-btn primary">
            {t.ck.skipEnable}
          </Link>
        </div>
      </div>
    </Modal>
  );
}

/** Domain: an A record and the install command with that domain (it is set by reinstalling). */
function DomainSteps() {
  const t = useT();
  const [domain, setDomain] = useState("");
  const d = domain.trim().replace(/^https?:\/\//, "").replace(/\/.*$/, "") || "pay.example.com";
  const ip = /^\d+\.\d+\.\d+\.\d+$/.test(window.location.hostname) ? window.location.hostname : t.ck.serverIp;
  return (
    <div className="a-inset a-stack a-domain">
      <label className="a-field">
        <span className="a-label">{t.ck.yourDomain}</span>
        <input className="a-input a-mono" placeholder="pay.example.com" value={domain} onChange={(e) => setDomain(e.target.value)} />
        <span className="a-hint">{t.ck.domainHint}</span>
      </label>
      <p className="a-text">
        {t.ck.step1}{" "}
        <span className="a-mono">
          {d} → {ip}
        </span>
      </p>
      <p className="a-text">{t.ck.step2}</p>
      <Cmd cmd={`curl -fsSL https://raw.githubusercontent.com/foundervoskres/sudopay/main/install.sh | sh -s -- --domain ${d}`} />
    </div>
  );
}
