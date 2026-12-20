import { shopUrl } from "./docker.js";
import type { CloudConfig } from "./config.js";
import { Html, html, MARK } from "./html.js";
import { pages, type Lang } from "./texts.js";
import { legal, LEGAL_PAGES, type LegalPage } from "./legal.js";

export const GITHUB = "https://github.com/foundervoskres/sudopay";

/** The front page: what it is, the sign-up form, the live demo from both sides, the price. */
export function front(cfg: CloudConfig, lang: Lang): Html {
  const t = pages[lang];
  const f = t.front;
  const demo = shopUrl(cfg, "demo");
  const item = ([title, text]: readonly [string, string]) => html`<li><h3>${title}</h3><p>${text}</p></li>`;
  return html`
<section class="hero">
  <div><h1>${t.title}</h1><p>${f.sub}</p></div>
  <form class="card" method="post" action="/signup?lang=${lang}">
    <label>${t.email}<input name="email" type="email" required autocomplete="email"></label>
    <label>${t.name}<span class="addr"><input name="name" required minlength="3" maxlength="30" pattern="[A-Za-z0-9\\-]+" autocapitalize="off" spellcheck="false" autocomplete="off"><i>.${new URL(cfg.url).host}</i></span><small>${t.nameHint}</small></label>
    <button>${t.start}</button>
    <small>${t.sub}</small>
  </form>
</section>
<section><h2>${f.demoTitle}</h2><p>${f.demoText}</p>
  <div class="doors">
    <div class="card door"><div class="sketch" aria-hidden="true"><div><small>${f.toPay}</small><b>149<i>.00 USD</i></b><span>USDT <i>TRON</i></span><span>USDT <i>BNB Chain</i></span></div></div>
      <h3>${f.payTitle}</h3><p>${f.payText}</p><a class="button second" href="${demo}/demo/pay?lang=${lang}">${f.payGo}</a></div>
    <div class="card door"><div class="sketch" aria-hidden="true"><div><small>${f.received}</small><b>$3 747<i>.66</i></b><svg viewBox="0 0 240 72" preserveAspectRatio="none"><path d="M0 64 L40 61 L80 52 L120 46 L160 32 L200 22 L240 4 V72 H0Z"/></svg></div></div>
      <h3>${f.ownTitle}</h3><p>${f.ownText}</p><a class="button second" href="${demo}/login?lang=${lang}">${f.ownGo}</a></div>
  </div>
</section>
<section><h2>${f.stepsTitle}</h2><ol>${f.steps.map(item)}</ol></section>
<section><h2>${f.factsTitle}</h2><ul>${f.facts.map(item)}</ul></section>
<section class="own"><h2>${f.selfTitle}</h2><p>${f.selfText}</p><a href="${GITHUB}#install">${f.selfGo}</a></section>`;
}

const CURRENT = new Html(' aria-current="true"');

/** The terms or the privacy page. */
export function legalPage(name: LegalPage, lang: Lang): Html {
  const { title, parts } = legal[lang][name];
  return html`<article><h1>${title}</h1><p class="note">${legal[lang].updated}</p>${parts.map(([h, ...text]) => html`<h2>${h}</h2>${text.map((p) => html`<p>${p}</p>`)}`)}</article>`;
}

/** Under every page of the cloud. */
export const foot = (lang: Lang): Html =>
  html`<footer><a href="${GITHUB}">GitHub</a><a href="${GITHUB}/blob/main/docs/API.md">API</a>${LEGAL_PAGES.map((p) => html`<a href="/${p}?lang=${lang}">${legal[lang][p].link}</a>`)}<a href="mailto:hello@sudopay.app">hello@sudopay.app</a><span>${pages[lang].madeBy} <a href="https://moway.dev/${lang}/">MOWAY</a></span></footer>`;

export const head = (lang: Lang, path = "/"): Html =>
  html`<header><a class="logo" href="/?lang=${lang}">${MARK}sudopay</a><nav>${(["en", "ru"] as const).map((l) => html`<a href="${path}?lang=${l}" lang="${l}"${l === lang ? CURRENT : ""}>${l.toUpperCase()}</a>`)}</nav></header>`;
