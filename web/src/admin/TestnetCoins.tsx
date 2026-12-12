import type { Networks } from "./api";
import { TESTNET_ITEMS } from "./testnet";
import { NetLabel } from "./NetworkMode";
import { Addr, Card, CopyButton, ExtLink, useI18n } from "./ui";

/** «Тестовая сеть: где взять монеты» — shown only in testnet mode. */
export function TestnetCoins({ nets, only }: { nets: Pick<Networks, "testnet" | "gas" | "tokens">; only?: string[] }) {
  const { t, lang } = useI18n();
  if (!nets.testnet) return null;
  const items = only ? TESTNET_ITEMS.filter((i) => only.includes(i.id)) : TESTNET_ITEMS;
  const value = (show: string | undefined) =>
    show === "gas_evm" ? nets.gas.evm : show === "gas_tron" ? nets.gas.tron : show === "token_bep20" ? nets.tokens.usdt_bep20 : show === "token_trc20" ? nets.tokens.usdt_trc20 : undefined;
  return (
    <Card title={t.testnetCoins.title} id="testnet" className="a-testnet">
      <p className="a-how">{t.testnetCoins.how}</p>
      <div className="a-faucets">
        {items.map((i) => {
          const v = value(i.show);
          const cmd = i.command ? i.command.replace("{address}", nets.gas.tron) : null;
          return (
            <div key={i.id} className={`a-faucet${i.unavailable ? " is-off" : ""}`}>
              <div className="a-faucet-head">
                <span className="a-strong">
                  <NetLabel id={i.network} size={20}>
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
              {i.note && <p className="a-hint">{i.note[lang]}</p>}
            </div>
          );
        })}
      </div>
    </Card>
  );
}
