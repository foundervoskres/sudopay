import type { Shop } from "./api";
import { isHexColor, isImageDataUrl } from "./format";
import { saveLang, type Dict, type Lang } from "./i18n";
import { GITHUB, Logo } from "./Logo";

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

/** Before the first answer of the server: empty, and after two failures it says why. */
export function Loading({ offline, t }: { offline: boolean; t: Dict }) {
  return (
    <div className="page" aria-busy={!offline}>
      {offline && (
        <p className="offline is-alone" role="status">
          {t.offline}
        </p>
      )}
    </div>
  );
}

export function Foot({ cls, t, l, setLang, support }: { cls: string; t: Dict; l: Lang; setLang: (l: Lang) => void; support: string | null }) {
  const choose = (to: Lang) => {
    saveLang(to);
    setLang(to);
  };
  return (
    <footer className={`foot ${cls}`}>
      <a className="brand" href={GITHUB} target="_blank" rel="noopener noreferrer">
        {t.poweredBy} <Logo size={14} />
      </a>
      <span className="foot-links">
        {support && (
          <a href={support} target="_blank" rel="noopener noreferrer" className="desk">
            {t.supportShort}
          </a>
        )}
        <span className="lang-switch">
          <button type="button" className={l === "ru" ? "is-on" : ""} onClick={() => choose("ru")} lang="ru">
            RU
          </button>
          {" / "}
          <button type="button" className={l === "en" ? "is-on" : ""} onClick={() => choose("en")} lang="en">
            EN
          </button>
        </span>
      </span>
    </footer>
  );
}
