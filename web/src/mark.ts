// The SudoPay mark: "#", the root prompt. Four strokes for the four steps of a payment and a mint cell for the money.

/** In drawing order: down, across, down, across. */
export const STROKES = ["M19 5H29L24 59H14Z", "M7 18H60L58 28H5Z", "M41 5H51L46 59H36Z", "M6 37H59L57 47H4Z"];
/** Lies under the strokes, a little larger than the gap, so no hairline shows around it. */
export const CELL = "M24 24H41.5L40.5 41H23.5Z";

const svg = (strokes: number) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="#0d2b30"/><g transform="translate(7 7) scale(.78)">` +
  (strokes < 4 ? `<path d="${STROKES.join("")}" fill="#4a6a6e"/>` : `<path d="${CELL}" fill="#4fc3c0"/>`) +
  `<path d="${STROKES.slice(0, strokes).join("")}" fill="#fff"/></g></svg>`;

/** The tab icon follows the payment: a stroke for each step, the cell when it is paid. */
export function setTabIcon(strokes: number) {
  const href = `data:image/svg+xml,${encodeURIComponent(svg(strokes))}`;
  const now = document.querySelector<HTMLLinkElement>('link[rel="icon"][data-step]');
  if (now) {
    now.href = href;
    return;
  }
  for (const l of document.querySelectorAll('link[rel="icon"]')) l.remove();
  const link = document.createElement("link");
  link.rel = "icon";
  link.type = "image/svg+xml";
  link.dataset.step = "";
  link.href = href;
  document.head.append(link);
}
