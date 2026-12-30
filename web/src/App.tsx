import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Drawer, DrawerBackdrop, DrawerClose, DrawerContent, DrawerTitle, DrawerTrigger } from "@ui-sdk/react/drawer";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "@ui-sdk/react/collapsible";
import { ApiError, chooseNetwork, getInvoice, type Invoice, type Payment } from "./api";
import { browserLang, dicts, type Dict, type Lang } from "./i18n";
import { addressChunks, clock, dec, explorerName, priceText, safeUrl, shortAddress, shortHash, stamp, supportHref, usd, when } from "./format";
import { Foot, Loading, ShopLogo, TestnetNote } from "./Frame";
import { setTabIcon } from "./mark";
import { writeClipboard } from "./clipboard";
import { NetIcon } from "./NetIcon";
import { netMeta, type NetMeta } from "./networks";
import { fundingOptions } from "./funding";
import { Qr } from "./Qr";
import { CheckIcon, ChevronDown, ChevronRight, ClockIcon, CopyIcon, ExternalIcon, PaidIcon, QrIcon, WarnIcon } from "./icons";

type Mode = "net" | "pay" | "under" | "confirm" | "paid" | "expired" | "underFinal" | "review" | "cancelled" | "refunded";
type Tone = "ink" | "blue" | "amber" | "green" | "gray";

const POLL_MS = 3000;
/** The browser tab: how many strokes of the mark are drawn, so a customer who went to the wallet sees where the payment is. */
const TAB_STROKES: Record<Mode, number> = { net: 1, pay: 2, under: 2, confirm: 3, review: 3, paid: 4, expired: 0, underFinal: 0, cancelled: 0, refunded: 0 };
/** Used to draw the timer segment when the page can't know the invoice's full timer length. */
const DEFAULT_TIMER_MS = 30 * 60_000;

const invoiceId = () => decodeURIComponent(window.location.pathname.match(/\/pay\/([^/?#]+)/)?.[1] ?? "");
const storeKey = (id: string) => `sudopay:${id}:network`;

function isSettled(inv: Invoice, now: number): boolean {
  if (["paid", "refunded", "cancelled"].includes(inv.status)) return true;
  return inv.status === "expired" && now >= Date.parse(inv.late_until);
}

/** `sample`: a made-up invoice for the preview in the admin, never loaded from the server. */
export function App({ sample }: { sample?: Invoice }) {
  const id = useRef(invoiceId()).current;
  const [loaded, setInv] = useState<Invoice | null>(null);
  const inv = sample ?? loaded;
  const isSample = !!sample;
  const [notFound, setNotFound] = useState(false);
  const [failures, setFailures] = useState(0);
  const [lang, setLang] = useState<Lang | null>(null);
  const [now, setNow] = useState(Date.now());
  const [lastReadAt, setLastReadAt] = useState(0);
  const [picking, setPicking] = useState(false);
  const [chosen, setChosen] = useState<string | null>(() => {
    try {
      return localStorage.getItem(storeKey(id));
    } catch {
      return null;
    }
  });
  const [busy, setBusy] = useState<string | null>(null);
  const [pickError, setPickError] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const [qrOpen, setQrOpen] = useState(false);
  const firstRemaining = useRef<number | null>(null);

  // Poll every 3 s until the invoice can't change on its own any more.
  useEffect(() => {
    if (isSample) return;
    if (!id) {
      setNotFound(true);
      return;
    }
    let stop = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = async () => {
      timer = undefined;
      try {
        const next = await getInvoice(id);
        if (stop) return;
        setInv(next);
        const readAt = Date.now();
        setLastReadAt(readAt);
        setNow(readAt);
        setFailures(0);
        if (isSettled(next, Date.now())) return;
      } catch (err) {
        if (stop) return;
        setLastReadAt(0);
        if (err instanceof ApiError && err.status === 404) {
          setNotFound(true);
          return;
        }
        setFailures((f) => f + 1);
      }
      timer = setTimeout(tick, POLL_MS);
    };
    // Browsers slow down timers of hidden tabs: ask at once when the customer comes back from the wallet.
    const onVisible = () => {
      if (document.hidden) return;
      setNow(Date.now());
      setLastReadAt(0);
      if (timer === undefined) return;
      clearTimeout(timer);
      void tick();
    };
    document.addEventListener("visibilitychange", onVisible);
    void tick();
    return () => {
      stop = true;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [id, isSample]);

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);

  const copy = useCallback((key: string, text: string) => {
    void writeClipboard(text);
    setCopied(key);
  }, []);
  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(null), 2000);
    return () => clearTimeout(t);
  }, [copied]);

  const pick = useCallback(
    async (network: string) => {
      setBusy(network);
      setPickError(null);
      try {
        const next = await chooseNetwork(id, network);
        setInv(next);
        const readAt = Date.now();
        setLastReadAt(readAt);
        setNow(readAt);
        setChosen(network);
        try {
          localStorage.setItem(storeKey(id), network);
        } catch {
          /* private mode */
        }
        setPicking(false);
      } catch (err) {
        setLastReadAt(0);
        if (err instanceof ApiError && err.code === "rate_unavailable") setPickError("rate");
        else setPickError("other");
        getInvoice(id).then(setInv, () => undefined);
      } finally {
        setBusy(null);
      }
    },
    [id],
  );

  const l: Lang = lang ?? inv?.shop.language ?? browserLang();
  const t = dicts[l];

  // ---- derive the view ------------------------------------------------------
  const m = inv ? derive(inv, { now, chosen, picking, t, l }) : null;

  const tabTitle = notFound ? t.notFoundTitle : inv && m ? `${m.mode === "paid" && inv.late ? t.tab.paidLate : t.tab[m.mode]} — ${inv.shop.name}` : t.tab.loading;
  const tabStrokes = m ? TAB_STROKES[m.mode] : 0;
  useEffect(() => {
    document.documentElement.lang = l;
    document.title = tabTitle;
  }, [l, tabTitle]);
  useEffect(() => setTabIcon(tabStrokes), [tabStrokes]);

  const successUrl = safeUrl(inv?.success_url);

  if (m && (m.mode === "pay" || m.mode === "under" || m.mode === "net") && firstRemaining.current === null) {
    firstRemaining.current = m.deadline - now;
  }
  useEffect(() => {
    if (m && m.mode !== "pay" && m.mode !== "under" && qrOpen) setQrOpen(false);
  }, [m?.mode, qrOpen]);

  if (notFound) {
    return (
      <div className="page">
        <div className="sheet">
          <main className="body">
            <section className="card">
              <h1 className="h16">{t.notFoundTitle}</h1>
              <p className="text14">{t.notFoundText}</p>
            </section>
          </main>
        </div>
      </div>
    );
  }
  if (!inv || !m) return <Loading offline={failures >= 2} t={t} />;

  const order = inv.order_id ?? inv.id;
  const support = supportHref(inv.shop.support, order);
  const supportLink = (text: string) =>
    support ? (
      <a href={support} target="_blank" rel="noopener noreferrer">
        {text}
      </a>
    ) : (
      <span>{text}</span>
    );
  const backUrl = m.mode === "paid" ? successUrl : (safeUrl(inv.cancel_url) ?? successUrl);
  const timerTotal = Math.max(DEFAULT_TIMER_MS, firstRemaining.current ?? 0);
  const frac = Math.max(0, Math.min(1, (m.deadline - now) / timerTotal));
  const timeLeft = clock(m.deadline - now);

  const copyBtn = (key: string, text: string, label: string, cls = "btn-outline") => {
    const done = copied === key;
    return (
      <button type="button" className={`${cls}${done ? " is-done" : ""}`} onClick={() => copy(key, text)} aria-label={label}>
        {done ? <CheckIcon /> : <CopyIcon />}
        <span aria-live="polite">{done ? t.copied : label}</span>
      </button>
    );
  };

  // ---- header ---------------------------------------------------------------
  const header = (
    <header className="head">
      <div className="head-top">
        <div className="shop">
          <ShopLogo shop={inv.shop} />
          <span className="shop-text">
            <span className="shop-name">{inv.shop.name}</span>
            {inv.order_id && <span className="muted12">{t.order(inv.order_id)}</span>}
          </span>
        </div>
        <div className="net-tag-wrap">
          {m.meta ? (
            <span className="net-tag">
              <NetIcon id={m.meta.id} size={18} />
              {m.meta.tag}
            </span>
          ) : (
            <span className="net-tag is-empty">{t.noNetwork}</span>
          )}
          {m.canChange && (
            <button type="button" className="link-btn" onClick={() => setPicking(true)}>
              <span className="phone">{t.change}</span>
              <span className="desk">{t.changeNetwork}</span>
            </button>
          )}
        </div>
      </div>

      <div className="hero-row">
        <div className="hero">
          <span className={`hero-label tone-${m.hero.tone}`}>{m.hero.label}</span>
          <span className="hero-amount">
            <span className={`hero-num tone-${m.hero.tone}${m.hero.struck ? " is-struck" : ""}`}>
              {m.hero.int}
              {m.hero.frac !== undefined && (
                <>
                  <span className="hero-dot">.</span>
                  {m.hero.frac}
                </>
              )}
            </span>
            <span className="hero-unit">{m.hero.unit}</span>
          </span>
          {m.eq && (
            <span className="eq">
              {m.eq.a}
              {m.eq.b && <b>{m.eq.b}</b>}
            </span>
          )}
          {m.sub && <span className={`sub tone-${m.sub.tone}`}>{m.sub.text}</span>}
        </div>
        {m.copyAmount && (
          <span className="hero-copy">
            {copyBtn("amt", m.copyAmount, t.copyAmount, "btn-outline desk-flex")}
            {copyBtn("amt", m.copyAmount, t.copy, "btn-outline phone-flex")}
          </span>
        )}
      </div>

      <Progress m={m} t={t} frac={frac} timeLeft={timeLeft} />
    </header>
  );

  // ---- body -----------------------------------------------------------------
  const net = m.meta && m.addr ? { meta: m.meta, addr: m.addr } : null;
  const rows = (amountLabel: string) => (
    <TxRows inv={inv} m={m} t={t} amountLabel={amountLabel} copied={copied} onCopy={copy} />
  );

  let body: ReactNode = null;
  if (m.mode === "net") {
    const hasVolatile = inv.networks.some((n) => !netMeta(n.id, n.title, n.asset).usdPegged);
    body = (
      <>
        <div className="pick-head">
          <h1 className="h16">{t.pickTitle}</h1>
          <span className="muted12">{t.walletFee}</span>
        </div>
        <div className="pick-list">
          {inv.networks.map((n) => {
            const meta = netMeta(n.id, n.title, n.asset);
            const fee = feeOf(inv, n);
            const total = dec.add(inv.amount, fee);
            const amt = meta.usdPegged ? `${dec.norm(total)} ${n.asset}` : usd(total);
            return (
              <button type="button" key={n.id} className="pick-row" onClick={() => void pick(n.id)} disabled={!!busy} aria-busy={busy === n.id}>
                <NetIcon id={n.id} size={36} />
                <span className="pick-main">
                  <span className="t14m">{meta.coin}</span>
                  <span className="muted12">{meta.sub[l]}</span>
                </span>
                <span className="pick-amt">
                  <span className="mono-amt">{amt}</span>
                  {!dec.isZero(fee) && (
                    <span className="muted12">
                      {priceText(inv)} + {t.networkFee(usd(fee))}
                    </span>
                  )}
                </span>
                {busy === n.id ? <span className="spinner" aria-hidden="true" /> : <ChevronRight />}
              </button>
            );
          })}
        </div>
        {pickError && (
          <p className="error-line" role="alert">
            {pickError === "rate" ? t.rateUnavailable : t.pickFailed}
          </p>
        )}
        <p className="note">
          {hasVolatile ? `${t.rateLocked} ` : ""}
          {t.direct}
        </p>
        <Details inv={inv} m={m} t={t} l={l} />
      </>
    );
  } else if ((m.mode === "pay" || m.mode === "under") && net) {
    const only = t.only(net.meta.only[l]);
    const funding = m.mode === "pay" && !isSample && !busy && failures === 0
      ? fundingOptions(inv, net.meta.id, now, lastReadAt)
      : [];
    body = (
      <>
        <div className="qr-panel desk-flex">
          <Qr value={net.addr.address} network={net.meta.id} size={176} label={t.qrAlt} />
          <div className="qr-text">
            <span className="t14m">{t.scanOrCopy}</span>
            <span className="muted12">{t.qrOnlyAddress}</span>
          </div>
        </div>

        <section className="card addr-card">
          <div className="addr-head">
            <span className="muted12 phone">{t.shopAddress}</span>
            <span className="t14b">{only}</span>
            <span className="muted12 desk">{t.wrongNetworkShort}</span>
          </div>
          <div className="addr-box">
            <span className="addr" translate="no">
              {addressChunks(net.addr.address).map((c, i) => (
                <span key={i} className={c.edge ? "chunk edge" : "chunk"}>
                  {c.text}
                </span>
              ))}
            </span>
            <div className="addr-foot">
              <span className="muted12">
                {t.checkEnds} <span className="mono-ink">{shortAddress(net.addr.address)}</span>
              </span>
              {copyBtn("addr-d", net.addr.address, t.copyAddress, "btn-primary btn-44 desk-flex")}
            </div>
          </div>
          <div className="warn phone-flex">
            <WarnIcon />
            <span>{t.wrongNetwork}</span>
          </div>
        </section>

        <div className="tips">
          <span>
            <b>{t.fromExchange}</b> {t.fromExchangeText}
          </span>
          {m.mode === "pay" ? (
            <span>
              {t.sendInTime}
              <span className="desk"> {t.noQrReader}</span>
            </span>
          ) : (
            <span>
              {t.cantTopUp} <br className="phone" />
              {supportLink(t.writeShop(order))}
            </span>
          )}
        </div>
        {funding.length > 0 && (
          <details className="card" key={`${net.meta.id}:${net.addr.address}`}>
            <summary className="t14b">{t.fundingTitle}</summary>
            <p className="text14">{t.fundingNote}</p>
            <ul>
              {funding.map((route) => (
                <li key={route.href}>
                  <a href={route.href} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer" onClick={(event) => {
                    if (!fundingOptions(inv, net.meta.id, Date.now(), lastReadAt).some((option) => option.href === route.href)) {
                      event.preventDefault();
                      setLastReadAt(0);
                    }
                  }}>{route.label}</a>
                </li>
              ))}
            </ul>
          </details>
        )}
        {m.mode === "under" && rows(t.rowReceived)}
        <Details inv={inv} m={m} t={t} l={l} />
      </>
    );
  } else if (m.mode === "confirm") {
    body = (
      <>
        <section className="card">
          <h1 className="h16">{t.confirmTitle}</h1>
          <p className="text14">{t.confirmText}</p>
        </section>
        {rows(t.rowReceived)}
        <span className="support-line">{supportLink(t.support(order))}</span>
      </>
    );
  } else if (m.mode === "paid") {
    const over = dec.cmp(inv.overpaid_amount, "0") > 0;
    const paidAt = inv.paid_at;
    body = (
      <>
        <section className="card">
          <div className="paid-head">
            <PaidIcon />
            <h1 className="h16">{inv.late ? t.paidLateHead : paidAt ? t.paidAt(when(paidAt, l)) : t.paid}</h1>
          </div>
          <p className="text14">{inv.late ? t.paidLateText : t.paidText}</p>
          {over && (
            <p className="over-line">
              {t.overpaid(usd(inv.overpaid_amount))}
              {support ? (
                <a href={support} target="_blank" rel="noopener noreferrer">
                  {t.contactShop}
                </a>
              ) : (
                t.contactShop
              )}
            </p>
          )}
        </section>
        {rows(t.rowAmount)}
        {backUrl && (
          <div className="actions desk-flex">
            <a className="btn-primary btn-44 btn-link" href={backUrl}>
              {t.backToShop}
            </a>
          </div>
        )}
        <span className="support-line">{supportLink(t.support(order))}</span>
      </>
    );
  } else if (m.mode === "expired") {
    const lateOpen = !!m.addr && now < Date.parse(inv.late_until);
    const hours = Math.max(1, Math.round((Date.parse(inv.late_until) - Date.parse(inv.expires_at)) / 3_600_000));
    body = (
      <>
        <section className="card">
          <h1 className="h16">{t.expiredTitle}</h1>
          <p className="text14">{m.addr ? t.expiredText : t.expiredTextNoAddress}</p>
        </section>
        {lateOpen && m.addr && m.meta && (
          <section className="card late-card">
            <span className="late-text">
              <span className="t14b">{t.alreadySent}</span>
              <span className="text14">{t.lateWindow(hours)}</span>
            </span>
            <span className="late-addr">
              <span className="mono14">{shortAddress(m.addr.address)}</span>
              <span className="mono11">{m.meta.tag}</span>
            </span>
          </section>
        )}
        <div className="actions desk-flex">
          {backUrl && (
            <a className="btn-primary btn-44 btn-link" href={backUrl}>
              {t.backToShop}
            </a>
          )}
          <span className="support-line">{supportLink(t.support(order))}</span>
        </div>
        <span className="support-line phone">{supportLink(t.support(order))}</span>
      </>
    );
  } else {
    // underFinal, review, cancelled, refunded
    const copyByMode = {
      underFinal: { title: t.underFinalTitle, text: t.underFinalText(m.paidText, m.dueText) },
      review: { title: t.reviewTitle, text: t.reviewText },
      cancelled: { title: t.cancelledTitle, text: t.cancelledText },
      refunded: { title: t.refundedTitle, text: t.refundedText },
    } as const;
    const c = copyByMode[m.mode as keyof typeof copyByMode] ?? copyByMode.cancelled;
    body = (
      <>
        <section className="card">
          <h1 className="h16">{c.title}</h1>
          <p className="text14">{c.text}</p>
        </section>
        {(m.mode === "underFinal" || m.mode === "review" || m.mode === "refunded") && inv.payments.length > 0 && rows(t.rowReceived)}
        {m.mode === "cancelled" && backUrl && (
          <div className="actions desk-flex">
            <a className="btn-primary btn-44 btn-link" href={backUrl}>
              {t.backToShop}
            </a>
          </div>
        )}
        <span className="support-line">{supportLink(t.support(order))}</span>
      </>
    );
  }

  // ---- phone dock -----------------------------------------------------------
  let dock: ReactNode = null;
  if ((m.mode === "pay" || m.mode === "under") && net) {
    dock = (
      <Drawer open={qrOpen} onOpenChange={setQrOpen}>
        <div className="dock phone-flex">
          <div className="dock-row">
            {copyBtn("addr", net.addr.address, t.copyAddress, "btn-primary btn-48 grow")}
            <DrawerTrigger className="btn-outline btn-48">
              <QrIcon />
              {t.showQr}
            </DrawerTrigger>
          </div>
          <span className="dock-note">{t.autoRefresh}</span>
        </div>
        <DrawerBackdrop className="sheet-backdrop" />
        <DrawerContent className="qr-sheet">
          <span className="grip" aria-hidden="true" />
          <div className="qr-sheet-head">
            <DrawerTitle className="h16">{t.qrTitle}</DrawerTitle>
            <span className="net-tag">
              <NetIcon id={net.meta.id} size={18} />
              {net.meta.tag}
            </span>
          </div>
          <Qr value={net.addr.address} network={net.meta.id} size={200} label={t.qrAlt} />
          <span className="t14m qr-only">{t.qrOnlyAddress}</span>
          <div className="qr-amount">
            <span className="qr-amount-text">
              <span className="muted12">{m.mode === "under" ? t.topUp : t.mustArrive}</span>
              <span className="mono16">
                {m.copyAmount} {m.asset}
              </span>
            </span>
            {copyBtn("amt", m.copyAmount ?? "", t.copy)}
          </div>
          <span className="muted12 qr-only">{t.noQrReader}</span>
          <DrawerClose className="btn-outline btn-48 full">{t.done}</DrawerClose>
        </DrawerContent>
      </Drawer>
    );
  } else if (m.mode === "paid" && backUrl) {
    dock = (
      <div className="dock phone-flex">
        <a className="btn-primary btn-48 btn-link full" href={backUrl}>
          {t.backToShop}
        </a>
      </div>
    );
  } else if ((m.mode === "expired" || m.mode === "cancelled") && backUrl) {
    dock = (
      <div className="dock phone-flex">
        <a className="btn-primary btn-48 btn-link full" href={backUrl}>
          {t.backToShop}
        </a>
      </div>
    );
  }

  const footer = (cls: string) => <Foot cls={cls} t={t} l={l} setLang={setLang} support={support} />;

  return (
    <div className={`page mode-${m.mode}${dock ? " has-dock" : ""}`}>
      <div className="sheet">
        <TestnetNote shop={inv.shop} t={t} />
        {header}
        <main className="body">
          {failures >= 2 && <p className="offline">{t.offline}</p>}
          {body}
          {footer("phone-flex")}
        </main>
      </div>
      {footer("desk-flex")}
      {dock}
    </div>
  );
}

// ---- view model -----------------------------------------------------------------

interface Model {
  mode: Mode;
  late: boolean;
  meta: NetMeta | null;
  addr: Invoice["addresses"][number] | null;
  asset: string;
  canChange: boolean;
  deadline: number;
  copyAmount: string | null;
  paidText: string;
  dueText: string;
  /** Confirming: how long it has been and how long it usually takes. */
  waited: string;
  eta: string;
  etaShort: string;
  /** BTC/LTC: blocks so far and needed; null on USDT networks. */
  blocks: { n: number; of: number } | null;
  hero: { label: string; int: string; frac?: string; unit: string; tone: Tone | "muted"; struck?: boolean };
  eq: { a?: string; b?: string } | null;
  sub: { text: string; tone: Tone | "muted" } | null;
}

/** The surcharge for a network: fixed once the customer has picked it, today's estimate before that. */
const feeOf = (inv: Invoice, n: Invoice["networks"][number]) =>
  inv.addresses.find((a) => a.network === n.id)?.network_fee ?? n.network_fee;
const anyFee = (inv: Invoice) => inv.networks.some((n) => !dec.isZero(feeOf(inv, n)));

function derive(inv: Invoice, o: { now: number; chosen: string | null; picking: boolean; t: Dict; l: Lang }): Model {
  const { now, t, l } = o;
  const expiresAt = Date.parse(inv.expires_at);
  const lateUntil = Date.parse(inv.late_until);
  // The network that counts: the first payment's, else the one the customer picked, else the latest issued.
  const network =
    inv.payments[0]?.network ??
    (o.chosen && inv.addresses.some((a) => a.network === o.chosen) ? o.chosen : inv.addresses[inv.addresses.length - 1]?.network) ??
    null;
  const addr = inv.addresses.find((a) => a.network === network) ?? null;
  const offer = inv.networks.find((n) => n.id === network);
  const meta = network ? netMeta(network, offer?.title, offer?.asset) : null;
  const asset = offer?.asset ?? (network?.startsWith("usdt") ? "USDT" : (network ?? "").toUpperCase());
  const paid = dec.sum(inv.payments.filter((p) => p.network === network).map((p) => p.amount));
  const anyPaid = inv.payments.length > 0;
  // BTC/LTC: the least-confirmed payment still waiting, as "N of M".
  const waiting = inv.payments.filter((p) => p.status === "detected" && p.confirmations_required);
  const blocks = waiting.length
    ? { n: Math.min(...waiting.map((p) => p.confirmations ?? 0)), of: waiting[0]!.confirmations_required! }
    : null;
  const blockMin = network === "ltc" ? 2.5 : 10;
  // Counts up from the moment the network saw the transfer: blocks come at random, so a countdown would lie.
  const waited = clock(now - Math.min(...inv.payments.map((p) => Date.parse(p.seen_at))));

  let mode: Mode;
  switch (inv.status) {
    case "new":
      mode = now >= expiresAt ? "expired" : "net";
      break;
    case "pending":
      if (anyPaid) mode = "under";
      else if (now >= expiresAt) mode = "expired";
      else mode = o.picking || !addr ? "net" : "pay";
      break;
    case "detected":
      mode = "confirm";
      break;
    case "paid":
      mode = "paid";
      break;
    case "underpaid":
      mode = "underFinal";
      break;
    case "review":
      mode = "review";
      break;
    case "refunded":
      mode = "refunded";
      break;
    case "cancelled":
      mode = "cancelled";
      break;
    default:
      mode = "expired";
  }

  const due = addr?.amount_due ?? inv.amount;
  const remainingRaw = addr ? dec.sub(addr.amount_due, paid) : "0";
  const remaining = dec.cmp(remainingRaw, "0") > 0 ? remainingRaw : "0.00";
  const coin = (v: string) => `${dec.norm(v)} ${asset}`;
  const split = (v: string) => {
    const [i, f] = dec.norm(v).split(".");
    return { int: i ?? v, frac: f };
  };

  const price = inv.price ? { ...split(inv.price.amount), unit: inv.price.currency } : { ...split(inv.amount), unit: inv.currency };

  let hero: Model["hero"];
  let eq: Model["eq"] = null;
  let sub: Model["sub"] = null;
  let copyAmount: string | null = null;
  const feeZero = !addr || dec.isZero(addr.network_fee);

  switch (mode) {
    case "net": {
      hero = { label: t.toPay, ...price, tone: "muted" };
      if (inv.price) eq = { a: `≈ ${usd(inv.amount)}${anyFee(inv) ? ` ${t.feeDepends}` : ""}` };
      else if (anyFee(inv)) eq = { a: t.feeDepends };
      break;
    }
    case "pay":
      hero = { label: t.mustArrive, ...split(due), unit: asset, tone: "muted" };
      // BTC/LTC: the amount in coins says little on its own, so the price goes under it. So does a price that isn't in dollars.
      if (feeZero) eq = meta?.usdPegged && !inv.price ? null : { b: priceText(inv) };
      else eq = { a: `${priceText(inv)} + `, b: t.networkFee(usd(addr!.network_fee)) };
      copyAmount = dec.norm(due);
      break;
    case "under":
      hero = { label: t.topUp, ...split(remaining), unit: asset, tone: "amber" };
      sub = { text: t.subUnder(dec.norm(paid), coin(due)), tone: "amber" };
      copyAmount = dec.norm(remaining);
      break;
    case "confirm":
      hero = { label: t.received, ...split(paid), unit: asset, tone: "muted" };
      sub = { text: t.subConfirm, tone: "muted" };
      break;
    case "paid":
      hero = { label: t.paid, ...split(anyPaid ? paid : inv.received), unit: anyPaid ? asset : "USD", tone: "muted" };
      sub = { text: t.subPaid, tone: "muted" };
      break;
    case "underFinal":
      hero = { label: t.arrived, ...split(paid), unit: asset, tone: "amber" };
      sub = { text: t.subUnderFinal(coin(due)), tone: "amber" };
      break;
    case "review":
      hero = { label: t.received, ...split(paid), unit: asset, tone: "muted" };
      sub = { text: t.subReview, tone: "muted" };
      break;
    default: {
      // expired, cancelled, refunded: the amount struck through in gray
      hero = { label: t.invoice, ...(addr ? { ...split(due), unit: asset } : price), tone: "gray", struck: mode !== "refunded" };
      const text =
        mode === "expired" ? t.subExpired(when(inv.expires_at, l, true)) : mode === "cancelled" ? t.subCancelled : t.subRefunded;
      sub = { text, tone: "muted" };
    }
  }

  return {
    mode,
    late: inv.late,
    meta: mode === "net" ? null : meta,
    addr,
    asset,
    canChange: mode === "pay" && inv.networks.length > 1,
    deadline: mode === "under" && now >= expiresAt ? lateUntil : expiresAt,
    copyAmount,
    paidText: coin(paid),
    dueText: coin(due),
    waited,
    eta: blocks ? t.etaBlocks(Math.round(blocks.of * blockMin)) : (network && t.eta[network]) || t.etaDefault,
    blocks,
    etaShort: blocks ? `${blocks.n}/${blocks.of}` : (network && t.etaShort[network]) || "…",
    hero,
    eq,
    sub,
  };
}

// ---- progress line ------------------------------------------------------------

function Progress({ m, t, frac, timeLeft }: { m: Model; t: Dict; frac: number; timeLeft: string }) {
  const mode = m.mode;
  const labels: Record<Mode, [string, string, string, string]> = {
    net: [t.stepPick, t.stepTransfer, t.stepConfirm, t.stepDone],
    pay: [t.stepNet, t.stepWait, t.stepConfirm, t.stepDone],
    under: [t.stepNet, t.stepWaitTopUp, t.stepConfirm, t.stepDone],
    confirm: [t.stepNet, t.stepTransfer, t.stepConfirm, t.stepDone],
    review: [t.stepNet, t.stepTransfer, t.stepReview, t.stepDone],
    paid: [t.stepNet, t.stepTransfer, t.stepConfirm, m.late ? t.stepPaidLate : t.stepPaid],
    expired: [t.stepNet, t.stepExpired, t.stepConfirm, t.stepDone],
    underFinal: [t.stepNet, t.stepUnderFinal, t.stepConfirm, t.stepDone],
    cancelled: [t.stepNet, t.stepCancelled, t.stepConfirm, t.stepDone],
    refunded: [t.stepNet, t.stepRefunded, t.stepConfirm, t.stepDone],
  };
  const order: Record<Mode, number> = { net: 0, pay: 1, under: 1, confirm: 2, review: 2, paid: 3, expired: 1, underFinal: 1, cancelled: 1, refunded: 1 };
  const active = order[mode];
  const closed = mode === "expired" || mode === "cancelled" || mode === "refunded";
  const ticking = mode === "net" || mode === "pay" || mode === "under";
  const activeTone: Tone =
    mode === "paid" ? "green" : mode === "under" || mode === "underFinal" ? "amber" : closed ? "gray" : "blue";

  const segs = [0, 1, 2, 3].map((i) => {
    let fill = 0;
    let tone: Tone = "ink";
    let labTone: Tone | "muted" = "muted";
    let strong = false;
    let meas: ReactNode = null;
    let kind: "plain" | "ticks" = "plain";
    if (mode === "paid") {
      fill = 100;
      tone = "green";
      labTone = i === 3 ? "green" : "ink";
      strong = i === 3;
    } else if (closed) {
      tone = "gray";
      fill = i === 0 && m.meta ? 100 : 0;
      if (i === active) {
        labTone = "gray";
        strong = true;
        if (mode === "expired") meas = <Meas tone="muted" clockIcon text="00:00" />;
      }
    } else if (i < active) {
      fill = 100;
      labTone = "ink";
    } else if (i === active) {
      tone = activeTone;
      labTone = activeTone;
      strong = true;
      if (mode === "confirm") {
        kind = "ticks";
        meas = <Meas tone="ink" text={m.etaShort} />;
      } else if (mode === "underFinal" || mode === "review") {
        fill = 100;
      } else {
        fill = frac * 100;
        meas = <Meas tone={mode === "under" ? "amber" : "ink"} clockIcon text={timeLeft} />;
      }
    }
    const wide = i === active;
    return { i, fill, tone, labTone, strong, meas, kind, wide, label: labels[mode][i]! };
  });

  // Phone: one summary row under the line.
  const phoneName = mode === "paid" ? labels.paid[3] : labels[mode][active]!;
  const phoneNum = closed || mode === "underFinal" ? "" : `${active + 1}/4`;
  let phoneRight: ReactNode = null;
  if (ticking) phoneRight = <Meas tone={mode === "under" ? "amber" : "ink"} clockIcon text={t.left(timeLeft)} />;
  else if (mode === "confirm") phoneRight = <Meas tone="ink" text={m.etaShort} />;
  else if (mode === "expired") phoneRight = <Meas tone="muted" clockIcon text="00:00" />;
  const phoneTone: Tone | "muted" = mode === "net" ? "ink" : mode === "paid" ? "green" : closed ? "gray" : activeTone;

  return (
    <div className="progress" role="group" aria-label={`${phoneNum} ${phoneName}`.trim()}>
      <div className="segs">
        {segs.map((s) => (
          <div key={s.i} className={`seg${s.wide ? " is-wide" : ""}`}>
            <div className="seg-bar">
              {s.kind === "ticks" ? (
                <span className="ticks">
                  {m.blocks
                    ? Array.from({ length: m.blocks.of }, (_, k) => (
                        <span key={k} className={`tick ${k < m.blocks!.n ? "is-done" : k === m.blocks!.n ? "is-next" : "is-todo"}`} />
                      ))
                    : Array.from({ length: 12 }, (_, k) => <span key={k} className="tick" style={{ animationDelay: `${k * 0.12}s` }} />)}
                </span>
              ) : (
                <span className="track">
                  <span className={`fill bg-${s.tone}`} style={{ width: `${s.fill}%` }} />
                </span>
              )}
              {s.wide && ticking && <span className={`spark spark-${s.tone}`} style={{ left: `${s.fill}%` }} />}
            </div>
            <span className="seg-lab desk-flex">
              <span className={`seg-name tone-${s.labTone}${s.strong ? " strong" : ""}`}>{s.label}</span>
              {s.meas}
            </span>
          </div>
        ))}
      </div>
      <div className="bar-row phone-flex">
        <span className="bar-left">
          {phoneNum && <span className="mono11">{phoneNum}</span>}
          <span className={`bar-name tone-${phoneTone}`}>{phoneName}</span>
        </span>
        {phoneRight}
      </div>
    </div>
  );
}

function Meas({ tone, text, clockIcon }: { tone: Tone | "muted"; text: string; clockIcon?: boolean }) {
  return (
    <span className={`meas tone-${tone}`}>
      {clockIcon && <ClockIcon />}
      {text}
    </span>
  );
}

// ---- rows: order, amount, network, transactions -----------------------------------

function TxRows(p: {
  inv: Invoice;
  m: Model;
  t: Dict;
  amountLabel: string;
  copied: string | null;
  onCopy: (key: string, text: string) => void;
}) {
  const { inv, m, t } = p;
  const pays: Payment[] = inv.payments;
  const explorer = pays.find((x) => x.explorer_url);
  const exName = explorerName(explorer?.explorer_url ?? null);
  return (
    <section className="rows">
      {m.mode === "confirm" && (
        <div className="row">
          <span className="muted">{t.rowWaiting}</span>
          <span>
            <span className="mono12">{m.waited}</span> <span className="muted12">· {m.eta}</span>
          </span>
        </div>
      )}
      <div className="row">
        <span className="muted">{t.rowOrder}</span>
        <span className="mono12">#{inv.order_id ?? inv.id}</span>
      </div>
      <div className="row">
        <span className="muted">{p.amountLabel}</span>
        <span className="mono12">{m.paidText}</span>
      </div>
      {m.meta && (
        <div className="row">
          <span className="muted">{t.rowNetwork}</span>
          <span className="mono12">{m.meta.tag}</span>
        </div>
      )}
      {pays.map((x, i) => {
        const key = `tx${i}`;
        const done = p.copied === key;
        const name = explorerName(x.explorer_url);
        return (
          <div className="row" key={x.tx_hash + i}>
            <span className="muted">
              {t.rowTx}
              {pays.length > 1 ? ` ${i + 1}` : ""}
            </span>
            <span className="tx">
              <span className="mono12" title={x.tx_hash}>
                {shortHash(x.tx_hash)}
              </span>
              <button
                type="button"
                className={`tx-copy${done ? " is-done" : ""}`}
                onClick={() => p.onCopy(key, x.tx_hash)}
                aria-label={t.copyTxLabel}
              >
                {done ? <CheckIcon /> : <CopyIcon />}
                <span className="desk">{done ? t.copied : t.copy}</span>
              </button>
              {x.explorer_url && name && (
                <a className="desk tx-ex" href={safeUrl(x.explorer_url) ?? undefined} target="_blank" rel="noopener noreferrer">
                  {name} ↗
                </a>
              )}
            </span>
          </div>
        );
      })}
      {explorer?.explorer_url && exName && (
        <a className="ex-link phone-flex" href={safeUrl(explorer.explorer_url) ?? undefined} target="_blank" rel="noopener noreferrer">
          {t.openIn(exName)} <ExternalIcon />
        </a>
      )}
    </section>
  );
}

// ---- order details (desktop) ------------------------------------------------------

function Details({ inv, m, t, l }: { inv: Invoice; m: Model; t: Dict; l: Lang }) {
  // Only a surcharge the customer actually pays; what their wallet or exchange charges we don't know.
  const fee =
    m.mode === "net"
      ? anyFee(inv) && t.dependsOnNetwork
      : m.addr && !dec.isZero(m.addr.network_fee) && usd(m.addr.network_fee);
  return (
    <Collapsible className="details desk-block">
      <CollapsibleTrigger className="details-trigger">
        <span className="details-title">
          <span className="t14m">{t.details}</span>
          {inv.description && <span className="muted12 details-desc">{inv.description}</span>}
        </span>
        <ChevronDown />
      </CollapsibleTrigger>
      <CollapsiblePanel className="details-panel">
        <div className="details-rows">
          {inv.description && (
            <div className="drow">
              <span className="muted">{t.item}</span>
              <span>{inv.description}</span>
            </div>
          )}
          <div className="drow">
            <span className="muted">{t.price}</span>
            <span className="mono12">{inv.price ? `${priceText(inv)} ≈ ${usd(inv.amount)}` : usd(inv.amount)}</span>
          </div>
          {fee && (
            <div className="drow">
              <span className="muted">{t.networkFeeRow}</span>
              <span className={fee.startsWith("$") ? "mono12" : ""}>{fee}</span>
            </div>
          )}
          <div className="drow">
            <span className="muted">{t.serviceFee}</span>
            <span className="mono12">$0.00</span>
          </div>
          <div className="drow">
            <span className="muted">{t.validUntil}</span>
            <span className="mono12">{stamp(inv.expires_at, l)}</span>
          </div>
        </div>
      </CollapsiblePanel>
    </Collapsible>
  );
}
