import type { ReactNode } from "react";
import { NetIcon } from "../NetIcon";
import type { NetworkId } from "./api";
import { netShort } from "./fmt";
import { Segmented, useT } from "./ui";

/** Network logo with its name: "TRC20", or any text given. */
export function NetLabel({ id, size = 16, children }: { id: string; size?: number; children?: ReactNode }) {
  return (
    <span className="a-net">
      <NetIcon id={id} size={size} />
      <span>{children ?? netShort(id)}</span>
    </span>
  );
}

/** Real money or test mode: one switch for the whole server, kept apart from the list of networks. */
export function ModeSwitch({ testnet, disabled, onChange }: { testnet: boolean; disabled?: boolean; onChange: (testnet: boolean) => void }) {
  const t = useT();
  return (
    <div className="a-mode">
      <Segmented
        label={t.nets.mode}
        value={testnet ? "test" : "live"}
        options={[
          { value: "live", label: t.nets.live },
          { value: "test", label: t.nets.test },
        ]}
        onChange={(v) => !disabled && (v === "test") !== testnet && onChange(v === "test")}
      />
      <p className={`a-mode-note${testnet ? " is-test" : ""}`}>{testnet ? t.nets.testNote : t.nets.liveNote}</p>
    </div>
  );
}

/** What a network's row says in this mode. */
export function useNetSub() {
  const t = useT();
  return (id: NetworkId, testnet: boolean) => (testnet ? t.nets.subTest[id] : t.nets.sub[id]);
}
