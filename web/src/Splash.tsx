import { useLayoutEffect, useSyncExternalStore } from "react";
import "./splash.css";

// The admin code, the session and the first data load one after another. Each says "still loading" with <Splash />,
// and <SplashScreen /> draws one loader for all of them: drawn by each, it would blink on every hand-over.
let holds = 0;
let changed = () => {};
const subscribe = (cb: () => void) => {
  changed = cb;
  return () => {
    changed = () => {};
  };
};

/** Keeps the loader on screen while mounted. */
export function Splash() {
  useLayoutEffect(() => {
    holds++;
    changed();
    return () => {
      holds--;
      changed();
    };
  }, []);
  return null;
}

/** The loader itself, once on the page. It fades in late, so a fast load shows none. */
export function SplashScreen() {
  const on = useSyncExternalStore(subscribe, () => holds > 0);
  if (!on) return null;
  return (
    <div className="splash" role="status" aria-label="SudoPay">
      <div className="splash-in">
        <span className="splash-logo">S</span>
        <span className="splash-name">SudoPay</span>
        <span className="splash-bar">
          <span />
        </span>
      </div>
    </div>
  );
}
