import { useEffect, useRef, useState, type ReactNode } from "react";
import type { Shop as PublicShop } from "../../api";
import { PREVIEW_READY, type PreviewState } from "../../Preview";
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
  const [language, setLanguage] = useState<NonNullable<Shop["language"]>>(shop.language ?? "auto");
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
              { value: "auto", label: t.shop.languageAuto },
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
        <CheckoutPreview shop={{ name: name.trim(), logo, color: validColor ? color : null, language: language === "auto" ? null : language, support: support.trim() || null }} networks={s.networks?.enabled ?? []} />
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

/** The real payment page in a phone-sized frame, with a made-up invoice: changes as the owner types. */
function CheckoutPreview({ shop, networks }: { shop: PublicShop; networks: NetworkId[] }) {
  const t = useT();
  const frame = useRef<HTMLIFrameElement>(null);
  const [ready, setReady] = useState(false);
  const [screen, setScreen] = useState<PreviewState["screen"]>("pay");
  const state = JSON.stringify({ shop, networks, screen } satisfies PreviewState);

  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      if (e.source === frame.current?.contentWindow && e.data === PREVIEW_READY) setReady(true);
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, []);
  useEffect(() => {
    if (ready) frame.current?.contentWindow?.postMessage(JSON.parse(state), window.location.origin);
  }, [ready, state]);

  return (
    <>
      <Segmented
        label={t.shop.preview}
        value={screen}
        onChange={setScreen}
        options={[
          { value: "net", label: t.shop.screenNet },
          { value: "pay", label: t.shop.screenPay },
          { value: "paid", label: t.shop.screenPaid },
        ]}
      />
      <div className="a-phone">
        <iframe ref={frame} src="/pay/preview" title={t.shop.preview} tabIndex={-1} />
      </div>
    </>
  );
}
