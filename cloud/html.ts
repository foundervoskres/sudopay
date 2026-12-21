import { LANGS, type Lang } from "./texts.js";

/** A piece of a page. Plain strings put into `html` are escaped, pieces are not. */
export class Html {
  constructor(readonly text: string) {}
}
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
type Piece = string | Html | Html[];
const put = (v: Piece): string => (v instanceof Html ? v.text : Array.isArray(v) ? v.map(put).join("") : esc(v));
export const html = (parts: TemplateStringsArray, ...values: Piece[]) => new Html(parts.reduce((out, p, i) => out + p + (i < values.length ? put(values[i]!) : ""), ""));

const icon = (path: string) => new Html(`<span class="ic"><svg viewBox="0 0 24 24" aria-hidden="true">${path}</svg></span>`);
export const LETTER = icon('<rect x="3" y="5" width="18" height="14" rx="3"/><path d="m4 7.5 8 6 8-6"/>');
export const SHOP = icon('<path d="M4 10v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8M3 9l2-5h14l2 5a3 3 0 0 1-6 0 3 3 0 0 1-6 0 3 3 0 0 1-6 0ZM10 20v-5h4v5"/>');
export const LOCK = icon('<rect x="5" y="11" width="14" height="9" rx="2.5"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>');
export const OOPS = icon('<circle cx="12" cy="12" r="9"/><path d="M12 7.5v5M12 16.2v.1"/>');

/** "#", the same drawing as web/src/mark.ts. */
export const MARK = new Html('<svg viewBox="0 0 64 64" aria-hidden="true"><path fill="#4fc3c0" d="M24 24H41.5L40.5 41H23.5Z"/><path fill="currentColor" d="M19 5H29L24 59H14ZM7 18H60L58 28H5ZM41 5H51L46 59H36ZM6 37H59L57 47H4Z"/></svg>');

const face = (weight: number, set: string, range: string) =>
  `@font-face{font-family:Inter;font-weight:${weight};font-display:swap;src:url(/inter-${set}-${weight}.woff2) format("woff2");unicode-range:${range}}`;
const FONT = [400, 600].map((w) => face(w, "latin", "U+0-FF,U+2000-206F,U+2190-21FF") + face(w, "cyrillic", "U+400-45F,U+490-491,U+2116")).join("");

const STYLE = `${FONT}
:root{--page:#fff;--ink:#12272b;--sec:#5a6b6e;--bord:#d6dfdf;--inset:#f5f8f8;--side:#fafbfb;--acc:#4fc3c0;--accInk:#0d2b30;--accT:#0a6c74;color-scheme:light dark}
@media(prefers-color-scheme:dark){:root{--page:#0f1b1e;--ink:#e9f2f1;--sec:#98aeae;--bord:#35494e;--inset:#15262a;--side:#0b1517;--accT:#6fd3d0}}
*{box-sizing:border-box}
body{margin:0;background:var(--page);color:var(--ink);font:16px/1.5 Inter,system-ui,-apple-system,"Segoe UI",sans-serif}
header,footer{width:100%;max-width:1040px;margin:0 auto;padding:20px;display:flex;align-items:center;gap:8px 20px;flex-wrap:wrap}
header{justify-content:space-between}
.logo{display:flex;align-items:center;gap:7px;font-size:18px;font-weight:600;letter-spacing:-.02em;color:inherit;text-decoration:none}.logo svg{width:20px;height:20px}
nav{display:flex;gap:4px;font-size:14px}nav a{padding:8px;color:var(--sec);text-decoration:none}nav [aria-current]{color:var(--ink);font-weight:600}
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
input:focus-visible,button:focus-visible,a:focus-visible{outline:2px solid var(--accT);outline-offset:2px}
a{color:var(--accT)}a.button{color:var(--accInk)}
.second,a.second{color:var(--ink);background:none;border-color:var(--bord)}
.secret{font:600 18px/1.4 ui-monospace,monospace;color:var(--ink);background:var(--inset);border-radius:10px;padding:14px;overflow-wrap:anywhere;user-select:all}
`;

/** Every page but the front one: a card in the middle, like the login of a shop. */
const CARD = `
body{min-height:100vh;min-height:100dvh;display:flex;flex-direction:column;background:var(--side)}
main{width:calc(100% - 32px);max-width:440px;margin:auto;padding:32px;background:var(--page);border:1px solid var(--bord);border-radius:20px}
main>:last-child{margin-bottom:0}
main:has(article){max-width:720px;margin:20px auto auto}h2{font-size:17px;margin:28px 0 6px}article p{margin-bottom:10px}
h1{font-size:24px;letter-spacing:-.015em}p{overflow-wrap:anywhere;text-wrap:pretty}p b{color:var(--ink);font-weight:600}
form{margin:24px 0 16px}
.ic{display:grid;place-items:center;width:48px;height:48px;margin-bottom:20px;border-radius:14px;background:var(--inset);color:var(--accT)}.ic svg{width:24px;height:24px;fill:none;stroke:currentColor;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round}
.plans{gap:10px}.plans button{display:flex;align-items:center;gap:8px;text-align:left;padding:14px 18px;border-radius:14px}.plans b{margin-left:auto;font-size:18px;font-weight:600}.plans i{font-style:normal;font-size:13px;font-weight:400;opacity:.75}
.aside{padding:14px 16px;border-radius:12px;background:var(--inset);font-size:14px}
p .button{margin-top:24px}
@media(max-width:480px){main{padding:24px 20px}}
`;

const FRONT = `
main{max-width:1040px;margin:0 auto;padding:8px 20px 40px}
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
.top{margin-top:32px}.lead{font-size:18px;max-width:62ch;margin-bottom:28px;text-wrap:pretty}
.go{display:flex;flex-wrap:wrap;gap:12px;margin:0}.go .button{width:auto}
.table{margin-top:24px;overflow-x:auto;border:1px solid var(--bord);border-radius:16px}
table{width:100%;border-collapse:collapse;font-size:15px;line-height:1.45}
th,td{text-align:left;vertical-align:top;padding:12px 16px;border-top:1px solid var(--bord)}
thead th{border-top:0;background:var(--inset);font-weight:600}tbody th{font-weight:400;color:var(--sec);min-width:9em}td{min-width:11em}
.top~section>p,section>.note{max-width:64ch}section>.note{margin-top:16px}
ul.dots,ol.dots{display:block;list-style:disc;padding-left:22px;margin:16px 0 0;max-width:64ch}ol.dots{list-style:decimal}ol.dots li::before{content:none}.dots li{margin:0 0 10px;color:var(--sec);text-wrap:pretty}.dots li::marker{color:var(--accT)}
pre{margin:0 0 16px;padding:14px 16px;border-radius:12px;background:var(--inset);white-space:pre-wrap;overflow-wrap:anywhere;font:13px/1.55 ui-monospace,monospace;color:var(--ink);user-select:all}
.doors>*{min-width:0}.try .card{display:flex;flex-direction:column;padding:24px}.try .card>p{margin-bottom:16px}.try .card .button{margin-top:auto}.try form{margin:0;gap:16px}.try h3{margin:0}.try>p{margin-top:20px}
.src{margin-top:48px}.src p{margin:0}.src ul{display:flex;flex-wrap:wrap;gap:4px 16px;margin:8px 0 0;font-size:13px}
@media(max-width:640px){th,td,tbody th{padding:10px 12px;min-width:0}table{font-size:14px}.wide table{min-width:620px}.top{margin-top:16px}}
@media(max-width:800px){.hero{grid-template-columns:1fr;gap:28px;padding:32px 20px 20px}.hero form{padding:20px}ul,ol{grid-template-columns:1fr;gap:22px}section{margin-top:56px}}
@media(max-width:640px){.doors{grid-template-columns:1fr}.own{padding:24px 20px}}
`;

interface Around {
  head: Html;
  foot: Html;
  /** A page for search engines and link previews, wide like the front one, in every language: `?lang` for all but English. */
  seo?: { url: string; path: string; tab: string; text: string };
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

export const page = (lang: Lang, title: string, body: Html, { head, foot, seo }: Around): string =>
  html`<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${seo?.tab ?? `${title} — SudoPay`}</title><link rel="icon" href="/favicon.svg" type="image/svg+xml">${
    seo
      ? html`<meta name="description" content="${seo.text}"><link rel="canonical" href="${seo.url}${seo.path}${lang !== "en" ? `?lang=${lang}` : ""}"><meta property="og:title" content="${seo.tab}"><meta property="og:description" content="${seo.text}"><meta property="og:image" content="${seo.url}/social.png"><meta name="twitter:card" content="summary_large_image">${LANGS.map(
          (l) => html`<link rel="alternate" hreflang="${l}" href="${seo.url}${seo.path}${l !== "en" ? `?lang=${l}` : ""}">`,
        )}<link rel="alternate" hreflang="x-default" href="${seo.url}${seo.path}">${
          seo.path === "/" ? html`<script type="application/ld+json">${new Html(JSON.stringify(about(seo.url, seo.text)))}</script>` : ""
        }`
      : html`<meta name="robots" content="noindex">`
  }<style>${new Html(STYLE + (seo ? FRONT : CARD))}</style></head><body>${head}<main>${body}</main>${foot}</body></html>`.text;
