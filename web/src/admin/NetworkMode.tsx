import type { ReactNode } from "react";
import { NetIcon } from "../NetIcon";
import { netShort } from "./fmt";
import { useT } from "./ui";

/** Network logo with its name: "TRC20", or any text given. */
export function NetLabel({ id, size = 16, children }: { id: string; size?: number; children?: ReactNode }) {
  return (
    <span className="a-net">
      <NetIcon id={id} size={size} />
      <span>{children ?? netShort(id)}</span>
    </span>
  );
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
