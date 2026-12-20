import { useEffect, useRef, useState } from "react";
import { ApiError, getLink, payLink, type PayLink } from "./api";
import { dec, money, supportHref, usd } from "./format";
import { Foot, Loading, ShopLogo, TestnetNote } from "./Frame";
import { browserLang, dicts, type Lang } from "./i18n";

const slugOf = () => decodeURIComponent(window.location.pathname.match(/\/l\/([^/?#]+)/)?.[1] ?? "");
/** "1 200,5" -> "1200.5"; null when it isn't an amount. */
const parseAmount = (v: string) => {
  const s = v.replace(/[\s$]/g, "").replace(",", ".");
  return /^\d{1,12}(\.\d{1,2})?$/.test(s) && !dec.isZero(s) ? s : null;
};

/** A payment link: what it's for and how much; "Pay" opens a fresh invoice. */
export function LinkPage() {
  const slug = useRef(slugOf()).current;
  const [link, setLink] = useState<PayLink | null>(null);
  const [gone, setGone] = useState(false);
  const [failures, setFailures] = useState(0);
  const [lang, setLang] = useState<Lang | null>(null);
  const [amount, setAmount] = useState("");
  const [error, setError] = useState<"min" | "other" | "many" | "rate" | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stop = false;
    const load = () =>
      getLink(slug).then(
        (x) => !stop && setLink(x),
        (err) => {
          if (stop) return;
          if (err instanceof ApiError && err.status === 404) setGone(true);
          else {
            setFailures((f) => f + 1);
            timer = setTimeout(load, 3000);
          }
        },
      );
    void load();
    // "Back" from the invoice restores the page with the button still busy.
    const onShow = () => setBusy(false);
    window.addEventListener("pageshow", onShow);
    return () => {
      stop = true;
      clearTimeout(timer);
      window.removeEventListener("pageshow", onShow);
    };
  }, [slug]);

  const l: Lang = lang ?? link?.shop.language ?? browserLang();
  const t = dicts[l];
  useEffect(() => {
    document.documentElement.lang = l;
    if (gone) document.title = t.linkGoneTitle;
    else if (link) document.title = `${link.title} — ${link.shop.name}`;
  }, [l, link, gone, t]);

  if (gone) {
    return (
      <div className="page">
        <div className="sheet">
          <main className="body">
            <section className="card">
              <h1 className="h16">{t.linkGoneTitle}</h1>
              <p className="text14">{t.linkGoneText}</p>
            </section>
          </main>
        </div>
      </div>
    );
  }
  if (!link) return <Loading offline={failures >= 2} t={t} />;

  const submit = async () => {
    const typed = link.amount ? undefined : parseAmount(amount);
    if (typed === null || (typed && dec.cmp(typed, link.min_amount) < 0)) {
      setError("min");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const { invoice_id } = await payLink(slug, typed);
      window.location.assign(`/pay/${invoice_id}`);
    } catch (err) {
      setBusy(false);
      if (err instanceof ApiError && err.status === 404) setGone(true);
      else if (err instanceof ApiError && err.status === 429) setError("many");
      else setError(err instanceof ApiError && err.code === "rate_unavailable" ? "rate" : "other");
    }
  };

  const support = supportHref(link.shop.support, link.title);
  const foot = (cls: string) => <Foot cls={cls} t={t} l={l} setLang={setLang} support={support} />;
  const [int, frac] = link.amount ? dec.norm(link.amount).split(".") : [];
  return (
    <div className="page">
      <div className="sheet">
        <TestnetNote shop={link.shop} t={t} />
        <header className="head">
          <div className="head-top">
            <div className="shop">
              <ShopLogo shop={link.shop} />
              <span className="shop-text">
                <span className="shop-name">{link.shop.name}</span>
              </span>
            </div>
          </div>
          <h1 className="link-title">{link.title}</h1>
          {link.amount && (
            <div className="hero">
              <span className="hero-label tone-muted">{t.toPay}</span>
              <span className="hero-amount">
                <span className="hero-num tone-muted">
                  {int}
                  <span className="hero-dot">.</span>
                  {frac}
                </span>
                <span className="hero-unit">{link.currency}</span>
              </span>
            </div>
          )}
        </header>
        <main className="body">
          <form
            className="card link-form"
            noValidate
            onSubmit={(e) => {
              e.preventDefault();
              void submit();
            }}
          >
            {!link.amount && (
              <label className="amt-field">
                <span className="muted12">{t.linkAmount(link.currency === "USD" ? "$" : link.currency)}</span>
                <input className="amt-input" inputMode="decimal" autoComplete="off" autoFocus placeholder={dec.norm(link.min_amount)} value={amount} onChange={(e) => (setAmount(e.target.value), setError(null))} aria-invalid={error === "min"} />
                <span className={error === "min" ? "muted12 tone-amber" : "muted12"}>{t.linkMin(link.currency === "USD" ? usd(link.min_amount) : money(link.min_amount, link.currency))}</span>
              </label>
            )}
            <button type="submit" className="btn-primary btn-48 full" disabled={busy}>
              {busy && <span className="spinner" aria-hidden="true" />}
              {t.linkPay}
            </button>
            {error && error !== "min" && (
              <p className="error-line" role="alert">
                {error === "many" ? t.linkTooMany : error === "rate" ? t.linkNoRate : t.linkFailed}
              </p>
            )}
            <span className="muted12">{t.linkNote}</span>
          </form>
          {foot("phone-flex")}
        </main>
      </div>
      {foot("desk-flex")}
    </div>
  );
}
