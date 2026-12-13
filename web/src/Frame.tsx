import type { Shop } from "./api";
import { isHexColor, isImageDataUrl } from "./format";
import type { Dict, Lang } from "./i18n";

// Pieces every public page shares: the shop's logo and the footer with the language switch.

export function ShopLogo({ shop }: { shop: Shop }) {
  if (isImageDataUrl(shop.logo)) return <img className="logo" src={shop.logo} alt="" />;
  return (
    <span className="logo logo-letter" style={isHexColor(shop.color) ? { background: shop.color, color: "#fff" } : undefined}>
      {(shop.name || "·").charAt(0).toUpperCase()}
    </span>
  );
}

/** Test mode: addresses look the same as real ones, so every page that shows one says it. */
export function TestnetNote({ shop, t }: { shop: Shop; t: Dict }) {
  if (!shop.testnet) return null;
  return (
    <p className="testnet-note">
      <b>{t.testnet}</b> {t.testnetText}
    </p>
  );
}

export function Foot({ cls, t, l, setLang, support }: { cls: string; t: Dict; l: Lang; setLang: (l: Lang) => void; support: string | null }) {
  return (
    <footer className={`foot ${cls}`}>
      <span>
        <span className="brand">sudopay</span> · {t.footer}
      </span>
      <span className="foot-links">
        {support && (
          <a href={support} target="_blank" rel="noopener noreferrer" className="desk">
            {t.supportShort}
          </a>
        )}
        <span className="lang-switch">
          <button type="button" className={l === "ru" ? "is-on" : ""} onClick={() => setLang("ru")} lang="ru">
            RU
          </button>
          {" / "}
          <button type="button" className={l === "en" ? "is-on" : ""} onClick={() => setLang("en")} lang="en">
            EN
          </button>
        </span>
      </span>
    </footer>
  );
}
