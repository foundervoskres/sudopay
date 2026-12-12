import { useEffect, useState, type ReactNode } from "react";
import { api, type Attention, type NetworkId, type Overview, type ReceivedOver } from "../api";
import { assetOf, NETWORK_ORDER, usd } from "../fmt";
import { Link } from "../router";
import { CreateButton, Page } from "../Shell";
import { useSession } from "../session";
import { SkipTwoFa } from "../SkipTwoFa";
import { Card, Cmd, Empty, ErrorState, FormError, Loading, type Loaded, Money, useLoad, useT } from "../ui";
import { IcCheck } from "../icons";
import { AttentionDecision, GapNotice, InvoiceDecision } from "./Decisions";
import { InvoiceTable } from "./InvoiceTable";
import { NetIcon } from "../../NetIcon";

export function OverviewPage() {
  const t = useT();
  const s = useSession();
  const o = s.overview;
  const decisions = useLoad(() => api.invoices({ status: "underpaid,review", limit: 20 }), []);
  const recent = useLoad(() => api.invoices({ limit: RECENT }), []);
  const [days, setDays] = useState(30);
  const money = useLoad(() => api.receivedOver(days), [days]);
  // The overview is asked for every 30 seconds and after every action: the money follows it.
  const { reload: reloadMoney } = money;
  useEffect(() => void reloadMoney(), [o, reloadMoney]);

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

  const other = o.attention.filter((a) => ["payment_without_invoice", "deposit_review", "sweep_review", "low_gas"].includes(a.kind));
  const gaps = o.attention.filter((a): a is Extract<Attention, { kind: "chain_gap" }> => a.kind === "chain_gap");
  const reloadAll = () => {
    s.refresh();
    void decisions.reload();
    void recent.reload();
  };
  const needs = [
    ...(decisions.data?.data ?? []).map((inv) => <InvoiceDecision key={inv.id} inv={inv} onDone={reloadAll} />),
    ...other.map((a) => <AttentionDecision key={`${a.kind}:${"id" in a ? a.id : "network" in a ? a.network : ""}`} item={a} onDone={reloadAll} />),
    ...gaps.map((g) => <GapNotice key={`${g.index}:${g.at}`} item={g} onDone={reloadAll} />),
  ];
  // Everything comes in at once: until then boxes of the same size, so nothing jumps.
  const ready = [decisions, recent, money].every((l) => l.data || l.error);
  const waiting = o.attention.filter((a) => a.kind === "invoice_underpaid" || a.kind === "invoice_review").length + other.length + gaps.length;
  const noInvoices = recent.data !== null && recent.data.data.length === 0;

  return (
    <Page
      title={t.nav.overview}
      actions={
        <>
          <Link to="/admin/links" className="a-btn desk-only">
            {t.ov.payLink}
          </Link>
          <CreateButton />
        </>
      }
    >
      {ready ? <MoneyCards o={o} load={money} days={days} setDays={setDays} hideEmpty={noInvoices} /> : <MoneySkeleton coins={s.networks?.enabled.length ?? 4} />}
      {ready ? needs.length > 0 && <Needs items={needs} /> : waiting > 0 && <Rows className="a-card a-needs" n={waiting > NEEDS_SHOWN + 1 ? NEEDS_SHOWN : waiting} more={waiting > NEEDS_SHOWN + 1} />}
      {ready && noInvoices && (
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
      )}
      <SetupChecklist o={o} />
      {!(ready && noInvoices) && (
        <section className="a-recent">
          <header className="a-card-head">
            <h2 className="a-h2">{t.ov.recent}</h2>
            <Link to="/admin/invoices" className="a-link">
              {t.ov.allInvoices}
            </Link>
          </header>
          {!ready ? <Rows n={RECENT} /> : recent.data ? <InvoiceTable rows={recent.data.data} /> : <ErrorState error={recent.error} retry={() => void recent.reload()} />}
        </section>
      )}
    </Page>
  );
}

const RECENT = 8;

function MoneySkeleton({ coins }: { coins: number }) {
  return (
    <div className="a-money-cards a-skel" aria-busy="true">
      <div className="a-card a-got">
        <div className="a-got-text">
          <i style={{ width: "20%" }} />
          <i style={{ width: "45%", height: 34, marginTop: 8 }} />
          <i style={{ width: "60%", marginTop: 8 }} />
        </div>
      </div>
      <Rows className="a-card a-where" n={coins} />
    </div>
  );
}

/** Grey lines in place of a list that is loading. */
function Rows({ n, more, className = "" }: { n: number; more?: boolean; className?: string }) {
  return (
    <div className={`a-skel ${className}`} aria-busy="true">
      {Array.from({ length: n }, (_, i) => (
        <div key={i} className="a-skel-row">
          <i style={{ width: `${34 + ((i * 17) % 24)}%` }} />
          <i style={{ width: 64 }} />
        </div>
      ))}
      {more && <div className="a-skel-row is-more" />}
    </div>
  );
}

const PERIODS = [7, 30, 90];

/** The main number with its chart, and next to it which coins it came in. */
function MoneyCards({ o, load, days, setDays, hideEmpty }: { o: Overview; load: Loaded<ReceivedOver>; days: number; setDays: (n: number) => void; hideEmpty: boolean }) {
  const t = useT();
  const s = useSession();
  const r = load.data;
  if (!r) return <FormError error={load.error} />;
  if (hideEmpty && !r.payments) return null;
  const total = Number(r.total);
  const before = Number(r.previous);
  const change = before > 0 ? Math.round(((total - before) / before) * 100) : null;
  const enabled = s.networks?.enabled ?? [];
  const nets = NETWORK_ORDER.filter((n) => enabled.includes(n) || r.networks.some((x) => x.network === n));
  return (
    <div className="a-money-cards">
      <section className="a-card a-got">
        <div className="a-got-text">
          <header className="a-card-head">
            <span className="a-sec">{t.ov.got}</span>
            <select className="a-period" aria-label={t.ov.period} value={days} onChange={(e) => setDays(Number(e.target.value))}>
              {PERIODS.map((n) => (
                <option key={n} value={n}>
                  {t.ov.days(n)}
                </option>
              ))}
            </select>
          </header>
          <Money value={r.total} className="a-huge" />
          <p className="a-sub">
            {change !== null && (
              <>
                <span className={change < 0 ? "a-amb" : "a-up"}>
                  {change < 0 ? "−" : "+"}
                  {Math.abs(change)}%
                </span>{" "}
                {t.ov.vs(r.days)} ·{" "}
              </>
            )}
            {r.payments ? t.wallet.payments(r.payments) : t.ov.none}
          </p>
          <p className="a-sub">
            {t.ov.today}: {usd(o.volume_today)} · {t.ov.open}: {o.counts.open}
          </p>
        </div>
        <Chart byDay={r.by_day} label={`${t.ov.got}, ${t.ov.days(r.days)}: ${usd(r.total)}`} />
      </section>
      <section className="a-card a-where">
        <header className="a-card-head">
          <h2 className="a-h2">{t.ov.where}</h2>
          <Link to="/admin/wallet" className="a-link">
            {t.ov.wallets}
          </Link>
        </header>
        <div className="a-coins">
          {nets.map((n) => {
            const got = r.networks.find((x) => x.network === n);
            return (
              <div key={n} className="a-coin">
                <NetIcon id={n} size={32} />
                <span className="a-coin-name">
                  <span>
                    <b>{assetOf(n)}</b> <span className="a-sec">{CHAIN[n]}</span>
                  </span>
                  <span className="a-hint">{got ? t.wallet.payments(got.payments) : t.ov.noPayments}</span>
                </span>
                <Money value={got?.usd ?? "0.00"} />
              </div>
            );
          })}
        </div>
      </section>
    </div>
  );
}

const CHAIN: Record<NetworkId, string> = { usdt_trc20: "TRON", usdt_bep20: "BSC", btc: "Bitcoin", ltc: "Litecoin" };

/** How the sum above grew over the period: each day adds what came in on it. */
function Chart({ byDay, label }: { byDay: string[]; label: string }) {
  const W = 560;
  const H = 150;
  let sum = 0;
  const sums = [0, ...byDay.map((d) => (sum += Number(d)))];
  const line = sums.map((v, i) => `${i ? "L" : "M"}${((i * W) / (sums.length - 1)).toFixed(1)} ${(H - 3 - (sum ? v / sum : 0) * (H - 10)).toFixed(1)}`).join("");
  return (
    <svg className="a-chart" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label={label}>
      <path className="a-chart-area" d={`${line}L${W} ${H}L0 ${H}Z`} />
      <path className="a-chart-line" d={line} vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

const NEEDS_SHOWN = 4;

/** What waits for the owner, one short list. */
function Needs({ items }: { items: ReactNode[] }) {
  const t = useT();
  const [all, setAll] = useState(false);
  const hidden = all ? 0 : Math.max(0, items.length - NEEDS_SHOWN);
  return (
    <section className="a-card a-needs">
      {hidden > 1 ? items.slice(0, NEEDS_SHOWN) : items}
      {hidden > 1 && (
        <button type="button" className="a-needs-more" onClick={() => setAll(true)}>
          {t.ov.more(hidden)}
        </button>
      )}
    </section>
  );
}

function SetupChecklist({ o }: { o: Overview }) {
  const t = useT();
  const s = useSession();
  const { checklist } = o;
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
                <SkipTwoFa className="a-chk-skip" />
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
    { key: "wallet", done: checklist.collect_addresses, title: t.ck.wallet, sub: checklist.collect_addresses ? t.ck.walletDone : t.ck.walletSub, action: <Link to="/admin/wallet" className="a-btn sm">{t.ck.fill}</Link> },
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
      <div className="a-checklist is-wide">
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
    </Card>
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
