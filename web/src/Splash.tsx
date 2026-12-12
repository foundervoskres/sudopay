import { useEffect, useState } from "react";
import "./splash.css";

// The admin code, the session and the first data load one after another, each with its own <Splash />. Times are
// counted from the first of them, so the eye sees one loader and not three. A fast load shows none: it fades in late.
let start = 0;
let end = -Infinity;

/** The whole admin is loading. */
export function Splash() {
  const [since] = useState(() => {
    const now = performance.now();
    if (now - end > 100) start = now;
    return now - start;
  });
  useEffect(
    () => () => {
      end = performance.now();
    },
    [],
  );
  return (
    <div className="splash" role="status" aria-label="SudoPay">
      <div className="splash-in" style={{ animationDelay: `${200 - since}ms` }}>
        <span className="splash-logo">S</span>
        <span className="splash-name">SudoPay</span>
        <span className="splash-bar">
          <span style={{ animationDelay: `${-since}ms` }} />
        </span>
      </div>
    </div>
  );
}
