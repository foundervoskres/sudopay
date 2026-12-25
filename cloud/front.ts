import { shopUrl } from "./docker.js";
import type { CloudConfig } from "./config.js";
import { Html, html, MARK } from "./html.js";
import { LANG_LABEL, LANGS, pages, type Lang } from "./texts.js";
import { contact, legal, LEGAL_PAGES, type LegalPage } from "./legal.js";
import { at, CHECKED, type Compare, type Part, type Table } from "./compare.js";
import { COMPARE } from "./comparisons.js";

export const GITHUB = "https://github.com/foundervoskres/sudopay";

/** Email and the shop's address: the way into the hosting. `top` goes above the fields. */
export const signup = (cfg: CloudConfig, lang: Lang, top: Html = html``): Html => {
  const t = pages[lang];
  return html`<form class="card" method="post" action="/signup?lang=${lang}">${top}
    <label>${t.email}<input name="email" type="email" required autocomplete="email"></label>
    <label>${t.name}<span class="addr"><input name="name" required minlength="3" maxlength="30" pattern="[A-Za-z0-9\\-]+" autocapitalize="off" spellcheck="false" autocomplete="off"><i>.${new URL(cfg.url).host}</i></span><small>${t.nameHint}</small></label>
    <button>${t.start}</button>
    <small>${t.sub}</small>
  </form>`;
};

/** The front page: what it is, the sign-up form, the live demo from both sides, the price. */
export function front(cfg: CloudConfig, lang: Lang): Html {
  const t = pages[lang];
  const f = t.front;
  const demo = shopUrl(cfg, "demo");
  const item = ([title, text]: readonly [string, string]) => html`<li><h3>${title}</h3><p>${text}</p></li>`;
  return html`
<section class="hero">
  <div><h1>${t.title}</h1><p>${f.sub}</p></div>
  ${signup(cfg, lang)}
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

const INSTALL = "curl -fsSL https://raw.githubusercontent.com/foundervoskres/sudopay/main/install.sh | sh -s -- --domain pay.example.com";

const table = ({ head, rows }: Table) =>
  html`<div class="${head.length > 3 ? "table wide" : "table"}"><table><thead><tr>${head.map((h) => html`<th scope="col">${h}</th>`)}</tr></thead><tbody>${rows.map(([h, ...cells]) => html`<tr><th scope="row">${h}</th>${cells.map((x) => html`<td>${x}</td>`)}</tr>`)}</tbody></table></div>`;
const part = ({ title, text = [], table: t, list, steps, note }: Part) =>
  html`<section><h2>${title}</h2>${text.map((p) => html`<p>${p}</p>`)}${t ? table(t) : ""}${list ? html`<ul class="dots">${list.map((l) => html`<li>${l}</li>`)}</ul>` : ""}${steps ? html`<ol class="dots">${steps.map((l) => html`<li>${l}</li>`)}</ol>` : ""}${note ? html`<p class="note">${note}</p>` : ""}</section>`;

/** SudoPay next to another product, or a guide: the table, the parts, then both ways to start. */
export function comparePage(cfg: CloudConfig, c: Compare, lang: Lang): Html {
  const { ui, pages: all } = COMPARE[lang];
  const demo = `${shopUrl(cfg, "demo")}/demo/pay?lang=${lang}`;
  const date = new Date(CHECKED).toLocaleDateString(lang, { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }).replace(/\.$/, ""); // "21 декабря 2026 г." ends a sentence by itself
  return html`
<section class="top"><h1>${c.h1}</h1><p class="lead">${c.lead}</p><p class="go"><a class="button" href="#try">${ui.tryFree}</a><a class="button second" href="${demo}">${ui.demo}</a></p></section>
<section><h2>${ui.glance}</h2>${table(c.table)}</section>
${c.parts.map(part)}
<section class="try" id="try"><h2>${ui.tryIt}</h2>
  <div class="doors">
    <div class="card"><h3>${ui.ownTitle}</h3><p>${ui.ownText}</p><pre><code>${INSTALL}</code></pre><p>${ui.ownMore}</p><a class="button second" href="${GITHUB}#install">${ui.install}</a></div>
    ${signup(cfg, lang, html`<h3>${ui.hosted}</h3>`)}
  </div>
  <p>${ui.look(demo, GITHUB)}</p>
</section>
<section><h2>${ui.next}</h2><ul class="dots">${all.filter((o) => o.path !== c.path).map((o) => html`<li><a href="${at(o.path, lang)}">${o.h1}</a></li>`)}</ul></section>
<section class="src"><p class="note">${ui.checked(date)}</p><ul>${c.sources.map(([name, url]) => html`<li><a href="${url}" rel="nofollow">${name}</a></li>`)}</ul></section>`;
}

const CURRENT = new Html(' aria-current="true"');

/** The terms or the privacy page. */
export function legalPage(name: LegalPage, lang: Lang): Html {
  const { title, parts } = legal[lang][name];
  return html`<article><h1>${title}</h1><p class="note">${legal[lang].updated}</p>${parts.map(([h, ...text]) => html`<h2>${h}</h2>${text.map((p) => html`<p>${p}</p>`)}`)}</article>`;
}

/** How to reach us, for those without an account too. */
export function contactPage(lang: Lang): Html {
  const c = contact[lang];
  return html`<article><h1>${c.title}</h1><p>${c.intro}</p><h2>${c.email}</h2><p><a href="mailto:hello@sudopay.app">hello@sudopay.app</a></p><p>${c.help}</p><p><a href="${GITHUB}/issues">${c.bugs}</a></p></article>`;
}

/** Under every page of the cloud. */
export const foot = (lang: Lang): Html =>
  html`<footer><a href="${GITHUB}">GitHub</a><a href="${GITHUB}/blob/main/docs/API.md">API</a>${COMPARE[lang].pages.map((c) => html`<a href="${at(c.path, lang)}">${c.link}</a>`)}${LEGAL_PAGES.map((p) => html`<a href="/${p}?lang=${lang}">${legal[lang][p].link}</a>`)}<a href="/contact?lang=${lang}">${contact[lang].title}</a><a href="mailto:hello@sudopay.app">hello@sudopay.app</a><span>${pages[lang].madeBy} <a href="https://moway.dev/${lang === "uk" ? "ua" : lang}/">MOWAY</a></span></footer>`;

/** `path` null: the page is in one language, so there is nothing to switch. */
export const head = (lang: Lang, path: string | null = "/"): Html =>
  html`<header><a class="logo" href="/?lang=${lang}">${MARK}sudopay</a>${
    path === null ? "" : html`<nav>${LANGS.map((l) => html`<a href="${path}?lang=${l}" lang="${l}"${l === lang ? CURRENT : ""}>${LANG_LABEL[l]}</a>`)}</nav>`
  }</header>`;
