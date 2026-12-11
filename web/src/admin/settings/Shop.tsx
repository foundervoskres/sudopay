import { useEffect, useState } from "react";
import { api, type Shop } from "../api";
import { useSession } from "../session";
import { Async, Card, Field, FormError, How, Segmented, Spinner, useAction, useLoad, useT } from "../ui";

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
    <form
      className="a-col"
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
      <How>{t.shop.how}</How>
      <Card title={t.shop.lookTitle}>
        <div className="a-form-grid">
          <Field label={t.shop.name} hint={t.shop.nameHint}>
            <input className="a-input" maxLength={80} value={name} onChange={(e) => setName(e.target.value)} placeholder="Lumen Store" />
          </Field>
          <Field label={t.shop.support} hint={t.shop.supportHint}>
            <input className="a-input" maxLength={200} value={support} onChange={(e) => setSupport(e.target.value)} placeholder="@lumen_support" />
          </Field>
          <div className="a-field">
            <span className="a-label">{t.shop.logo}</span>
            <div className="a-row a-gap-md">
              <span className="a-logo-preview" style={logo ? undefined : { background: validColor ? color : undefined }}>
                {logo ? <img src={logo} alt="" /> : (name.trim().charAt(0) || "S").toUpperCase()}
              </span>
              <label className="a-btn sm a-file">
                {t.shop.upload}
                <input type="file" accept="image/png,image/jpeg,image/gif,image/webp,image/svg+xml" onChange={(e) => pickLogo(e.target.files?.[0])} />
              </label>
              {logo && (
                <button type="button" className="a-btn sm quiet" onClick={() => setLogo("")}>
                  {t.shop.removeLogo}
                </button>
              )}
            </div>
            {logoError ? <span className="a-field-error">{logoError}</span> : <span className="a-hint">{t.shop.logoHint}</span>}
          </div>
          <div className="a-field">
            <span className="a-label">{t.shop.color}</span>
            <div className="a-row a-gap-sm">
              <input type="color" className="a-color" value={validColor ? color : "#0e1116"} onChange={(e) => setColor(e.target.value)} aria-label={t.shop.color} />
              <input className="a-input a-mono a-w-sm" value={color} onChange={(e) => setColor(e.target.value)} maxLength={7} aria-invalid={!validColor} />
            </div>
            {validColor ? <span className="a-hint">{t.shop.colorHint}</span> : <span className="a-field-error">{t.shop.colorInvalid}</span>}
          </div>
          <div className="a-field">
            <span className="a-label">{t.shop.language}</span>
            <Segmented
              label={t.shop.language}
              value={language}
              onChange={setLanguage}
              options={[
                { value: "ru", label: "Русский" },
                { value: "en", label: "English" },
              ]}
            />
            <span className="a-hint">{t.shop.languageHint}</span>
          </div>
        </div>
      </Card>
      <FormError error={act.error} />
      <div className="a-row a-end">
        {saved && <span className="a-grn">{t.saved}</span>}
        <button type="submit" className="a-btn primary" disabled={act.busy || !validColor}>
          {act.busy && <Spinner />}
          {t.save}
        </button>
      </div>
    </form>
  );
}
