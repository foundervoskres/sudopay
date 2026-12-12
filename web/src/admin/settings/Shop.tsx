import { useEffect, useState, type ReactNode } from "react";
import type { Shop as PublicShop } from "../../api";
import { ShopLogo } from "../../Frame";
import { dicts } from "../../i18n";
import { NetIcon } from "../../NetIcon";
import { netMeta } from "../../networks";
import { api, type NetworkId, type Shop } from "../api";
import { useSession } from "../session";
import { Async, FormError, Segmented, Spinner, useAction, useLoad, useT } from "../ui";

const MAX_LOGO = 200_000; // characters of the data URL the server accepts

export function ShopSettings() {
  const load = useLoad(() => api.shop(), []);
  return <Async load={load}>{(shop) => <ShopForm shop={shop} onSaved={load.setData} />}</Async>;
}

function ShopForm({ shop, onSaved }: { shop: Shop; onSaved: (s: Shop) => void }) {
  const t = useT();
  const s = useSession();
  const [name, setName] = useState(shop.name ?? "");
  const [support, setSupport] = useState(shop.support ?? "");
  const [color, setColor] = useState(shop.color ?? "#0e1116");
  const [logo, setLogo] = useState(shop.logo ?? "");
  const [language, setLanguage] = useState<"en" | "ru">(shop.language ?? "en");
  const [logoError, setLogoError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const act = useAction();

  useEffect(() => {
    if (!saved) return;
    const id = setTimeout(() => setSaved(false), 2500);
    return () => clearTimeout(id);
  }, [saved]);

  const pickLogo = (file: File | undefined) => {
    setLogoError(null);
    if (!file) return;
    if (!/^image\/(png|jpe?g|gif|webp|svg\+xml)$/.test(file.type)) return setLogoError(t.shop.logoType);
    const r = new FileReader();
    r.onload = () => {
      const url = String(r.result);
      if (url.length > MAX_LOGO) setLogoError(t.shop.logoTooBig);
      else setLogo(url);
    };
    r.readAsDataURL(file);
  };

  const validColor = /^#[0-9a-fA-F]{6}$/.test(color);

  return (
    <div className="a-with-preview">
      <form
        className="a-set-form"
        onSubmit={async (e) => {
          e.preventDefault();
          const next = await act.run(() => api.saveShop({ name: name.trim(), support: support.trim(), ...(validColor ? { color } : {}), logo, language }));
          if (next) {
            onSaved(next);
            setSaved(true);
            s.refresh();
          }
        }}
      >
        <SetRow label={t.shop.name} hint={t.shop.nameHint} htmlFor="shop-name">
          <input id="shop-name" className="a-input" maxLength={80} value={name} onChange={(e) => setName(e.target.value)} placeholder="Lumen Store" />
        </SetRow>
        <SetRow label={t.shop.support} hint={t.shop.supportHint} htmlFor="shop-support">
          <input id="shop-support" className="a-input" maxLength={200} value={support} onChange={(e) => setSupport(e.target.value)} placeholder="@lumen_support" />
        </SetRow>
        <SetRow label={t.shop.logo} hint={t.shop.logoHint} error={logoError}>
          <div className="a-row a-gap-md">
            <span className="a-logo-preview" style={logo ? undefined : { background: validColor ? color : undefined }}>
              {logo ? <img src={logo} alt="" /> : (name.trim().charAt(0) || "S").toUpperCase()}
            </span>
            <label className="a-btn sm a-upload">
              {t.shop.upload}
              <input type="file" accept="image/png,image/jpeg,image/gif,image/webp,image/svg+xml" onChange={(e) => pickLogo(e.target.files?.[0])} />
            </label>
            {logo && (
              <button type="button" className="a-btn sm quiet" onClick={() => setLogo("")}>
                {t.shop.removeLogo}
              </button>
            )}
          </div>
        </SetRow>
        <SetRow label={t.shop.color} hint={t.shop.colorHint} error={validColor ? null : t.shop.colorInvalid}>
          <div className="a-row a-gap-sm">
            <input type="color" className="a-color" value={validColor ? color : "#0e1116"} onChange={(e) => setColor(e.target.value)} aria-label={t.shop.color} />
            <input className="a-input a-mono a-w-sm" value={color} onChange={(e) => setColor(e.target.value)} maxLength={7} aria-invalid={!validColor} />
          </div>
        </SetRow>
        <SetRow label={t.shop.language} hint={t.shop.languageHint}>
          <Segmented
            label={t.shop.language}
            value={language}
            onChange={setLanguage}
            options={[
              { value: "ru", label: "Русский" },
              { value: "en", label: "English" },
            ]}
          />
        </SetRow>
        <FormError error={act.error} />
        <div className="a-row a-set-save">
          <button type="submit" className="a-btn primary" disabled={act.busy || !validColor}>
            {act.busy && <Spinner />}
            {t.save}
          </button>
          {saved && <span className="a-grn">{t.saved}</span>}
        </div>
      </form>
      <aside className="a-preview">
        <CheckoutPreview shop={{ name: name.trim() || "SudoPay", logo, color: validColor ? color : null, language, support: support.trim() || null }} networks={s.networks?.enabled ?? []} />
        <p className="a-sub">{t.shop.preview}</p>
      </aside>
    </div>
  );
}

function SetRow({ label, hint, error, htmlFor, children }: { label: string; hint: string; error?: string | null; htmlFor?: string; children: ReactNode }) {
  return (
    <div className="a-set-row">
      <div>
        <label className="a-set-label" htmlFor={htmlFor}>
          {label}
        </label>
        <p className="a-sub">{hint}</p>
      </div>
      <div className="a-set-control">
        {children}
        {error && <span className="a-field-error">{error}</span>}
      </div>
    </div>
  );
}

/** The first step of the checkout, from its own parts and texts, so it can't drift from the real page. */
function CheckoutPreview({ shop, networks }: { shop: PublicShop; networks: NetworkId[] }) {
  const lang = shop.language;
  const c = dicts[lang];
  return (
    <div className="a-checkout" aria-hidden="true">
      <div className="a-checkout-head">
        <div className="shop">
          <ShopLogo shop={shop} />
          <span className="shop-text">
            <span className="shop-name">{shop.name}</span>
            <span className="muted12">{c.order("1074")}</span>
          </span>
        </div>
        <span className="hero-amount">
          <span className="hero-num">
            60<span className="hero-dot">.</span>00
          </span>
          <span className="hero-unit">USD</span>
        </span>
      </div>
      <div className="a-checkout-body">
        <span className="t14b">{c.pickTitle}</span>
        <div className="pick-list">
          {networks.map((n) => {
            const meta = netMeta(n);
            return (
              <div key={n} className="pick-row">
                <NetIcon id={n} size={28} />
                <span className="pick-main">
                  <span className="t14m">{meta.coin}</span>
                  <span className="muted12">{meta.sub[lang]}</span>
                </span>
                <span className="mono-amt">{meta.usdPegged ? "60.00 USDT" : "$60.00"}</span>
              </div>
            );
          })}
        </div>
        {shop.support && <span className="muted12">{c.support("1074")}</span>}
      </div>
    </div>
  );
}
