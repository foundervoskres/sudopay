import type { ReactNode } from "react";
import { NetIcon } from "../NetIcon";
import { assetOf, chainOf } from "./fmt";
import { useSession } from "./session";
import { Badge, useT } from "./ui";

/** A coin with its logo, the same on every page: "USDT TRON", or any text given. */
export function NetLabel({ id, size = 20, children }: { id: string; size?: number; children?: ReactNode }) {
  return (
    <span className="a-net">
      <NetIcon id={id} size={size} />
      {children ? (
        <span>{children}</span>
      ) : (
        <span>
          {assetOf(id)} <span className="a-sec">{chainOf(id)}</span>
        </span>
      )}
    </span>
  );
}

/** On invoices and top-ups made in the other mode than the shop is in now. */
export function OtherMode({ testnet }: { testnet: boolean }) {
  const t = useT();
  return testnet === useSession().testnet ? null : <Badge tone="amber">{testnet ? t.nets.testTag : t.nets.liveTag}</Badge>;
}

/** Real money or test mode: one switch for the whole server, the same one on the Wallet page and in setup. */
export function ModeSwitch({ testnet, disabled, onChange }: { testnet: boolean; disabled?: boolean; onChange: (testnet: boolean) => void }) {
  const t = useT();
  return (
    <div className="a-mode" role="radiogroup" aria-label={t.nets.mode}>
      {[false, true].map((test) => (
        <button key={String(test)} type="button" role="radio" aria-checked={test === testnet} disabled={disabled} className={test === testnet ? (test ? "is-on is-test" : "is-on") : ""} onClick={() => test !== testnet && onChange(test)}>
          <i aria-hidden />
          {test ? t.nets.test : t.nets.live}
        </button>
      ))}
    </div>
  );
}
