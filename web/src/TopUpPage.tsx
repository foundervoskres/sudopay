import { useEffect, useRef, useState } from "react";
import { ApiError, getDeposit, type DepositPage } from "./api";
import { writeClipboard } from "./clipboard";
import { addressChunks, dec, safeUrl, shortAddress, supportHref, usd, when } from "./format";
import { Foot, Loading, ShopLogo, TestnetNote } from "./Frame";
import { browserLang, dicts, type Lang } from "./i18n";
import { CheckIcon, CopyIcon, WarnIcon } from "./icons";
import { NetIcon } from "./NetIcon";
import { netMeta } from "./networks";
import { Qr } from "./Qr";

const POLL_MS = 5000;
const idOf = () => decodeURIComponent(window.location.pathname.match(/\/d\/([^/?#]+)/)?.[1] ?? "");
const TONE: Record<string, string> = { detected: "tone-blue", credited: "tone-green", review: "tone-amber", rejected: "tone-gray", dropped: "tone-gray" };

/** A customer's permanent address: QR, the address, and the top-ups as they arrive. */
export function TopUpPage() {
  const id = useRef(idOf()).current;
  const [d, setD] = useState<DepositPage | null>(null);
  const [gone, setGone] = useState(false);
  const [failures, setFailures] = useState(0);
  const [lang, setLang] = useState<Lang | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let stop = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = async () => {
      try {
        const next = await getDeposit(id);
        if (stop) return;
        setD(next);
        setFailures(0);
      } catch (err) {
        if (stop) return;
        if (err instanceof ApiError && err.status === 404) return setGone(true);
        setFailures((f) => f + 1);
      }
      timer = setTimeout(tick, POLL_MS);
    };
    void tick();
    return () => {
      stop = true;
      clearTimeout(timer);
    };
  }, [id]);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(timer);
  }, [copied]);

  const l: Lang = lang ?? d?.shop.language ?? browserLang();
  const t = dicts[l];
  useEffect(() => {
    document.documentElement.lang = l;
    if (gone) document.title = t.topUpGoneTitle;
    else if (d) document.title = `${t.topUpTitle} — ${d.shop.name}`;
  }, [l, d, gone, t]);

  if (gone) {
    return (
      <div className="page">
        <div className="sheet">
          <main className="body">
            <section className="card">
              <h1 className="h16">{t.topUpGoneTitle}</h1>
              <p className="text14">{t.topUpGoneText}</p>
            </section>
          </main>
        </div>
      </div>
    );
  }
  if (!d) return <Loading offline={failures >= 2} t={t} />;

  const meta = netMeta(d.network.id, d.network.title, d.network.asset);
  const support = supportHref(d.shop.support, shortAddress(d.address));
  const foot = (cls: string) => <Foot cls={cls} t={t} l={l} setLang={setLang} support={support} />;
  return (
    <div className="page">
      <div className="sheet">
        <TestnetNote shop={d.shop} t={t} />
        <header className="head">
          <div className="head-top">
            <div className="shop">
              <ShopLogo shop={d.shop} />
              <span className="shop-text">
                <span className="shop-name">{d.shop.name}</span>
              </span>
            </div>
            <span className="net-tag">
              <NetIcon id={meta.id} size={18} />
              {meta.tag}
            </span>
          </div>
          <div className="hero">
            <h1 className="link-title">{t.topUpTitle}</h1>
            <p className="text14">{t.topUpText}</p>
          </div>
        </header>
        <main className="body">
          {failures >= 2 && <p className="offline">{t.offline}</p>}
          <div className="qr-panel topup-qr">
            <Qr value={d.address} network={meta.id} size={176} label={t.qrAlt} />
          </div>
          <section className="card addr-card">
            <div className="addr-head">
              <span className="muted12 phone">{t.yourAddress}</span>
              <span className="t14b">{t.only(meta.only[l])}</span>
              <span className="muted12 desk">{t.wrongNetworkShort}</span>
            </div>
            <div className="addr-box">
              <span className="addr" translate="no">
                {addressChunks(d.address).map((c, i) => (
                  <span key={i} className={c.edge ? "chunk edge" : "chunk"}>
                    {c.text}
                  </span>
                ))}
              </span>
              <div className="addr-foot">
                <span className="muted12">
                  {t.checkEnds} <span className="mono-ink">{shortAddress(d.address)}</span>
                </span>
                <button
                  type="button"
                  className={`btn-primary btn-44 topup-copy${copied ? " is-done" : ""}`}
                  onClick={() => {
                    void writeClipboard(d.address);
                    setCopied(true);
                  }}
                >
                  {copied ? <CheckIcon /> : <CopyIcon />}
                  <span aria-live="polite">{copied ? t.copied : t.copyAddress}</span>
                </button>
              </div>
            </div>
            <div className="warn phone-flex">
              <WarnIcon />
              <span>{t.wrongNetwork}</span>
            </div>
          </section>
          <p className="note">
            {t.topUpMin(usd(d.min_amount))} {!dec.isZero(d.network_fee) && t.topUpFee(usd(d.network_fee))} {!meta.usdPegged && t.topUpRate}
          </p>
          <section className="rows" aria-label={t.topUps}>
            <div className="row">
              <span className="t14b">{t.topUps}</span>
              {!d.deposits.length && <span className="muted12">{t.topUpsEmpty}</span>}
            </div>
            {d.deposits.map((p) => {
              const url = safeUrl(p.explorer_url);
              const what = (
                <>
                  {dec.norm(p.amount)} {d.network.asset}
                </>
              );
              return (
                <div className="row" key={p.tx_hash + p.seen_at}>
                  <span className="topup-what">
                    <span className="mono12">
                      {url ? (
                        <a href={url} target="_blank" rel="noopener noreferrer">
                          {what}
                        </a>
                      ) : (
                        what
                      )}
                    </span>
                    <span className="muted12">{when(p.seen_at, l, true)}</span>
                  </span>
                  <span className={`muted12 ${TONE[p.status]}`}>
                    {t.topUpState[p.status]}
                    {p.credited && ` ${usd(p.credited)}`}
                  </span>
                </div>
              );
            })}
          </section>
          {foot("phone-flex")}
        </main>
      </div>
      {foot("desk-flex")}
    </div>
  );
}
