import type { Lang } from "./texts.js";

/** A piece of a page. Plain strings put into `html` are escaped, pieces are not. */
export class Html {
  constructor(readonly text: string) {}
}
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
export const html = (parts: TemplateStringsArray, ...values: (string | Html)[]) =>
  new Html(parts.reduce((out, p, i) => out + p + (i < values.length ? (values[i] instanceof Html ? (values[i] as Html).text : esc(values[i] as string)) : ""), ""));

const STYLE = `
:root{--page:#fff;--ink:#12272b;--sec:#5a6b6e;--bord:#d6dfdf;--inset:#f5f8f8;--acc:#4fc3c0;--accInk:#0d2b30;--accT:#0a6c74;color-scheme:light dark}
@media(prefers-color-scheme:dark){:root{--page:#0f1b1e;--ink:#e9f2f1;--sec:#98aeae;--bord:#35494e;--inset:#15262a;--accT:#6fd3d0}}
*{box-sizing:border-box}
body{margin:0;background:var(--page);color:var(--ink);font:16px/1.5 Inter,system-ui,-apple-system,"Segoe UI",sans-serif}
main{max-width:440px;margin:0 auto;padding:24px 20px 64px}
.logo{display:block;font-weight:600;color:inherit;text-decoration:none;margin-bottom:12vh}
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

export const page = (lang: Lang, title: string, body: Html): string =>
  html`<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title} — SudoPay</title><style>${new Html(STYLE)}</style></head><body><main><a class="logo" href="/"># sudopay</a>${body}</main></body></html>`.text;
