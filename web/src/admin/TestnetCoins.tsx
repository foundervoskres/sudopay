import type { Networks } from "./api";
import { TESTNET_ITEMS } from "./testnet";
import { useCloud } from "./hosting";
import { NetLabel } from "./NetworkMode";
import { Addr, Card, CopyButton, ExtLink, Modal, useI18n, useT } from "./ui";

type Nets = Pick<Networks, "testnet" | "gas" | "tokens">;

/** "Where to get test coins" in setup, shown only in testnet mode. */
export function TestnetCoins({ nets }: { nets: Nets }) {
  const t = useT();
  if (!nets.testnet) return null;
  return (
    <Card title={t.testnetCoins.title} id="testnet" className="a-testnet">
      <Faucets nets={nets} />
    </Card>
  );
}

/** The same list in a window: the test mode banner opens it on the Wallet page. */
export function TestnetCoinsModal({ nets, onClose }: { nets: Nets; onClose: () => void }) {
  const t = useT();
  return (
    <Modal open onClose={onClose} title={t.testnetCoins.title} wide>
      <div className="a-stack a-testnet">
        <Faucets nets={nets} />
      </div>
    </Modal>
  );
}

function Faucets({ nets }: { nets: Nets }) {
  const cloud = useCloud();
  const { t, lang } = useI18n();
  const value = (show: string | undefined) =>
    show === "gas_evm" ? nets.gas.evm : show === "gas_tron" ? nets.gas.tron : show === "token_bep20" ? nets.tokens.usdt_bep20 : show === "token_trc20" ? nets.tokens.usdt_trc20 : undefined;
  return (
    <>
      <p className="a-how">{t.testnetCoins.how}</p>
      <div className="a-faucets">
        {TESTNET_ITEMS.map((i) => {
          const v = value(i.show);
          const cmd = i.command ? i.command.replace("{address}", nets.gas.tron) : null;
          return (
            <div key={i.id} className={`a-faucet${i.unavailable ? " is-off" : ""}`}>
              <div className="a-faucet-head">
                <span className="a-strong">
                  <NetLabel id={i.network}>
                    {i.coin}
                  </NetLabel>
                </span>
                <span className="a-sec">{i.what[lang]}</span>
              </div>
              {v && (
                <div className="a-faucet-val">
                  <span className="a-lbl">{i.show?.startsWith("gas") ? t.testnetCoins.gasAddress : t.testnetCoins.contract}</span>
                  <span className="a-row a-gap-sm a-wrap">
                    <Addr value={v} short />
                    <CopyButton text={v} className="a-btn xs" />
                  </span>
                </div>
              )}
              {cmd && (
                <div className="a-faucet-val">
                  <span className="a-lbl">{t.testnetCoins.botCommand}</span>
                  <span className="a-row a-gap-sm a-wrap">
                    <code className="a-mono a-code-inline">{cmd}</code>
                    <CopyButton text={cmd} className="a-btn xs" />
                  </span>
                </div>
              )}
              {i.links.length > 0 && (
                <div className="a-row a-wrap a-gap-md">
                  {i.links.map((l) => (
                    <ExtLink key={l.href} href={l.href}>
                      {l.label[lang]}
                    </ExtLink>
                  ))}
                </div>
              )}
              {i.note && !(cloud && i.note.en.includes("SUDOPAY_")) && <p className="a-hint">{i.note[lang]}</p>}
            </div>
          );
        })}
      </div>
    </>
  );
}
