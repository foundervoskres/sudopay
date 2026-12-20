import type { Lang } from "./texts.js";

/** A piece of a page. Plain strings put into `html` are escaped, pieces are not. */
export class Html {
  constructor(readonly text: string) {}
}
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
type Piece = string | Html | Html[];
const put = (v: Piece): string => (v instanceof Html ? v.text : Array.isArray(v) ? v.map(put).join("") : esc(v));
export const html = (parts: TemplateStringsArray, ...values: Piece[]) => new Html(parts.reduce((out, p, i) => out + p + (i < values.length ? put(values[i]!) : ""), ""));

/** "#", the same drawing as web/src/mark.ts. */
export const MARK = new Html('<svg viewBox="0 0 64 64" aria-hidden="true"><path fill="#4fc3c0" d="M24 24H41.5L40.5 41H23.5Z"/><path fill="currentColor" d="M19 5H29L24 59H14ZM7 18H60L58 28H5ZM41 5H51L46 59H36ZM6 37H59L57 47H4Z"/></svg>');

const face = (weight: number, set: string, range: string) =>
  `@font-face{font-family:Inter;font-weight:${weight};font-display:swap;src:url(/inter-${set}-${weight}.woff2) format("woff2");unicode-range:${range}}`;
const FONT = [400, 600].map((w) => face(w, "latin", "U+0-FF,U+2000-206F,U+2190-21FF") + face(w, "cyrillic", "U+400-45F,U+490-491,U+2116")).join("");

const STYLE = `${FONT}
:root{--page:#fff;--ink:#12272b;--sec:#5a6b6e;--bord:#d6dfdf;--inset:#f5f8f8;--acc:#4fc3c0;--accInk:#0d2b30;--accT:#0a6c74;color-scheme:light dark}
@media(prefers-color-scheme:dark){:root{--page:#0f1b1e;--ink:#e9f2f1;--sec:#98aeae;--bord:#35494e;--inset:#15262a;--accT:#6fd3d0}}
*{box-sizing:border-box}
body{margin:0;background:var(--page);color:var(--ink);font:16px/1.5 Inter,system-ui,-apple-system,"Segoe UI",sans-serif}
main{max-width:440px;margin:0 auto;padding:10vh 20px 64px}
header,footer{max-width:1040px;margin:0 auto;padding:20px;display:flex;align-items:center;gap:8px 20px;flex-wrap:wrap}
header{justify-content:space-between}
.logo{display:flex;align-items:center;gap:7px;font-size:18px;font-weight:600;letter-spacing:-.02em;color:inherit;text-decoration:none}.logo svg{width:20px;height:20px}
nav{display:flex;gap:4px;font-size:14px}nav a{padding:8px;color:var(--sec);text-decoration:none}
footer{font-size:14px;color:var(--sec);padding-bottom:40px}footer span{margin-left:auto}footer a{color:inherit}
h1{font-size:28px;line-height:1.2;margin:0 0 12px;font-weight:600;text-wrap:balance}
p{color:var(--sec);margin:0 0 20px}
form{display:grid;gap:18px;margin:28px 0 16px}
label{display:grid;gap:6px;font-size:14px;font-weight:500}
small,.note{font-size:13px;font-weight:400;color:var(--sec)}
input{width:100%;min-width:0;font:inherit;color:inherit;background:var(--page);border:1px solid var(--bord);border-radius:10px;padding:11px 14px}
.addr{display:flex;align-items:center;border:1px solid var(--bord);border-radius:10px}
.addr input{border:0}.addr i{font-style:normal;font-weight:400;color:var(--sec);padding-right:14px;white-space:nowrap}
button,.button{display:block;width:100%;text-align:center;text-decoration:none;font:inherit;font-weight:500;cursor:pointer;color:var(--accInk);background:var(--acc);border:1px solid var(--acc);border-radius:999px;padding:12px 20px}
.second{color:var(--ink);background:none;border-color:var(--bord)}
input:focus-visible,button:focus-visible,a:focus-visible{outline:2px solid var(--accT);outline-offset:2px}
a{color:var(--accT)}a.button{color:var(--accInk)}
.secret{font:600 18px/1.4 ui-monospace,monospace;color:var(--ink);background:var(--inset);border-radius:10px;padding:14px;overflow-wrap:anywhere;user-select:all}
`;

const FRONT = `
main{max-width:1040px;padding:8px 20px 40px}
h1{font-size:clamp(34px,5.2vw,54px);line-height:1.06;letter-spacing:-.035em;margin-bottom:18px}
h2{font-size:clamp(24px,3vw,30px);line-height:1.2;letter-spacing:-.02em;margin:0 0 8px;text-wrap:balance}
h3{font-size:17px;line-height:1.35;margin:0 0 6px}
section{margin-top:72px}section>p{max-width:56ch}
.card{background:var(--page);border:1px solid var(--bord);border-radius:20px}
.hero{display:grid;grid-template-columns:1.15fr 1fr;gap:48px;align-items:center;margin:0;padding:48px;border-radius:24px;background:#0d2b30;color:#fff}
.hero>div p{color:#b5cfce;font-size:18px;margin:0;text-wrap:pretty}
.hero form{margin:0;padding:24px;border:0;color:var(--ink)}
.doors{display:grid;grid-template-columns:1fr 1fr;gap:16px;margin-top:24px}
.door{display:flex;flex-direction:column;padding:8px 8px 24px}
.door h3{margin:20px 16px 6px}.door p{margin:0 16px 20px;flex:1}.door .button{width:auto;margin:0 16px}
.sketch{height:190px;padding:24px 24px 0;display:flex;justify-content:center;overflow:hidden;border-radius:14px;background:var(--inset)}
.sketch div{width:100%;max-width:280px;padding:16px 18px 0;display:flex;flex-direction:column;border-radius:14px 14px 0 0;background:var(--page);box-shadow:0 1px 3px #0002}
.sketch b{font-size:29px;font-weight:600;letter-spacing:-.02em;margin-bottom:12px}.sketch i{font-style:normal;font-weight:400;color:var(--sec)}.sketch b i{font-size:.55em;letter-spacing:0}
.sketch span{border-top:1px solid var(--bord);padding:11px 0;font-weight:600;font-size:15px}
.sketch svg{flex:1;min-height:0;width:calc(100% + 36px);margin:0 -18px}.sketch path{fill:#4fc3c055;stroke:#4fc3c0;stroke-width:2;vector-effect:non-scaling-stroke}
ul,ol{list-style:none;padding:0;margin:24px 0 0;display:grid;grid-template-columns:repeat(3,1fr);gap:28px}
li p{margin:0;text-wrap:pretty}ol{counter-reset:n}ol li{counter-increment:n}ol li::before{content:counter(n);display:block;font-weight:600;color:var(--accT);margin-bottom:8px}
.own{padding:32px;border-radius:20px;background:var(--inset)}.own p{margin-bottom:12px}
@media(max-width:800px){.hero{grid-template-columns:1fr;gap:28px;padding:32px 20px 20px}.hero form{padding:20px}ul,ol{grid-template-columns:1fr;gap:22px}section{margin-top:56px}}
@media(max-width:640px){.doors{grid-template-columns:1fr}.own{padding:24px 20px}}
`;

interface Around {
  head: Html;
  foot: Html;
  /** The front page: wide, and the only one for search engines and link previews. */
  front?: { url: string; tab: string; text: string };
}
/** For search engines: the name, this site and the code are one thing, and MOWAY makes it. moway.dev says the same. */
const about = (url: string, text: string) => ({
  "@context": "https://schema.org",
  "@type": "SoftwareApplication",
  "@id": `${url}/#app`,
  name: "SudoPay",
  url: `${url}/`,
  description: text,
  applicationCategory: "BusinessApplication",
  operatingSystem: "Web, Linux",
  sameAs: "https://github.com/foundervoskres/sudopay",
  offers: { "@type": "Offer", price: "29", priceCurrency: "USD" },
  creator: { "@type": "Organization", "@id": "https://moway.dev/#organization", name: "MOWAY", url: "https://moway.dev" },
});

export const page = (lang: Lang, title: string, body: Html, { head, foot, front }: Around): string =>
  html`<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${front?.tab ?? `${title} — SudoPay`}</title><link rel="icon" href="/favicon.svg" type="image/svg+xml">${
    front
      ? html`<meta name="description" content="${front.text}"><link rel="canonical" href="${front.url}/${lang === "en" ? "" : `?lang=${lang}`}"><meta property="og:title" content="${front.tab}"><meta property="og:description" content="${front.text}"><meta property="og:image" content="${front.url}/social.png"><meta name="twitter:card" content="summary_large_image"><link rel="alternate" hreflang="en" href="${front.url}/"><link rel="alternate" hreflang="ru" href="${front.url}/?lang=ru"><link rel="alternate" hreflang="x-default" href="${front.url}/"><script type="application/ld+json">${new Html(JSON.stringify(about(front.url, front.text)))}</script>`
      : html`<meta name="robots" content="noindex">`
  }<style>${new Html(STYLE + (front ? FRONT : ""))}</style></head><body>${head}<main>${body}</main>${foot}</body></html>`.text;
