import { useState, type ReactNode } from "react";
import type { TransferCost } from "../api";
import { gasAmount } from "../fmt";
import { IcChevron } from "../icons";
import { ExtLink, useT } from "../ui";
import { NetIcon } from "../../NetIcon";

const KEY = "sudopay:wallet-guide";

/** How each network works, in plain words. Open until the owner closes it; then one line that opens it again. */
export function WalletGuide({ costs, bnbOnHost }: { costs: TransferCost[]; /** The hosting pays the BNB. */ bnbOnHost: boolean }) {
  const g = useT().wallet.guide;
  const [open, setOpen] = useState(() => localStorage.getItem(KEY) !== "closed");
  const price = (when: TransferCost["when"], usual: string) => `~${gasAmount(costs.find((c) => c.when === when)?.gas ?? usual)} TRX`;
  const burn = price("holds", "7.5");
  const rent = price("rent", "3");

  return (
    <details
      className="a-card a-wguide"
      id="guide"
      open={open}
      onToggle={(e) => {
        setOpen(e.currentTarget.open);
        localStorage.setItem(KEY, e.currentTarget.open ? "open" : "closed");
      }}
    >
      <summary>
        <h2 className="a-h2">{g.title}</h2>
        <IcChevron />
      </summary>
      <div className="a-wguide-nets">
        <Net logos={<NetIcon id="usdt_trc20" size={20} />} name="USDT TRON" title={g.tronTitle} path={[g.client, g.server, g.you]}>
          <Point title={g.tronGas}>{g.tronGasText(burn)}</Point>
          <Point title={g.tronRent}>
            {g.tronRentText(rent, burn)} <ExtLink href="https://catfee.io">CatFee</ExtLink>, <ExtLink href="https://tronpoolenergy.com">TronPool</ExtLink>, <ExtLink href="https://tronergy.io">Tronergy</ExtLink>
          </Point>
          <Point title={g.own}>{g.tronOwnText(burn)}</Point>
        </Net>
        <Net logos={<NetIcon id="usdt_bep20" size={20} />} name="USDT BSC" title={g.bscTitle} path={[g.client, g.server, g.you]}>
          <Point title={bnbOnHost ? g.bscHost : g.bscGas}>{bnbOnHost ? g.bscHostText : g.bscGasText}</Point>
          <Point title={g.own}>{g.bscOwnText}</Point>
        </Net>
        <Net
          logos={
            <>
              <NetIcon id="btc" size={20} />
              <NetIcon id="ltc" size={20} />
            </>
          }
          name="Bitcoin, Litecoin"
          title={g.btcTitle}
          path={[g.client, g.you]}
        >
          <Point title={g.btcKey}>{g.btcKeyText}</Point>
          <Point title={g.btcBlocks}>{g.btcBlocksText}</Point>
        </Net>
      </div>
    </details>
  );
}

function Net({ logos, name, title, path, children }: { logos: ReactNode; name: string; title: string; path: string[]; children: ReactNode }) {
  return (
    <section className="a-wguide-net">
      <span className="a-wguide-name">
        {logos} {name}
      </span>
      <h3>{title}</h3>
      <ol className="a-wguide-path">
        {path.map((x) => (
          <li key={x}>{x}</li>
        ))}
      </ol>
      {children}
    </section>
  );
}

function Point({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="a-wguide-point">
      <h4>{title}</h4>
      <p>{children}</p>
    </div>
  );
}
