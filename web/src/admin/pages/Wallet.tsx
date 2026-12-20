import { useEffect, useState, type ReactNode } from "react";
import { api, ApiError, type GasBalance, type NetworkId, type Networks, type RulesResponse, type TransferCost, type Wallet } from "../api";
import { assetOf, chainOf, coin, coinOf, gasAmount, NETWORK_ORDER, shortAddr, TOKEN_NETS } from "../fmt";
import { ModeSwitch } from "../NetworkMode";
import { navigate, type Loc } from "../router";
import { Page } from "../Shell";
import { useHostPaysBnb } from "../hosting";
import { useSession } from "../session";
import { TestnetCoinsModal } from "../TestnetCoins";
import { Async, Dot, FormError, Spinner, Switch, useAction, useLoad, useT } from "../ui";
import { NetIcon } from "../../NetIcon";
import { WalletGuide } from "./WalletGuide";
import { ChangeAddressModal, CONFIRM_LEVELS, EnergyModal, gasCoin, GasModal, LevelModal, ModeModal, SweepJournal, XpubModal } from "./WalletParts";

/** What each coin's card needs from the server. Balances come later: they are asked from the blockchain. */
type Data = { nets: Networks; wallet: Wallet; rules: RulesResponse };

type Opened = { what: "address"; id: NetworkId; turnsOn: boolean } | { what: "gas" | "level"; id: NetworkId } | { what: "energy"; rent: boolean } | { what: "mode"; to: "live" | "test" } | { what: "testnet" };

/** Settings of the coins. TRON gets the large card: it is the one to look after. How much came in is the Overview's job. */
export function WalletPage({ loc }: { loc: Loc }) {
  const t = useT();
  const s = useSession();
  const load = useLoad(async (): Promise<Data> => {
    const [nets, wallet, rules] = await Promise.all([api.networks(), api.wallet(), api.rules()]);
    return { nets, wallet, rules };
  }, []);
  const gas = useLoad(() => api.gas(), []);
  const hostPays = useHostPaysBnb(s.testnet);
  const [opened, setOpened] = useState<Opened | null>(null);
  const [pending, setPending] = useState<NetworkId | "mode" | null>(null);
  const act = useAction();
  const d = load.data;

  const reload = () => {
    void load.reload();
    void gas.reload();
    s.refresh();
  };
  const save = async (what: NetworkId | "mode", body: Parameters<typeof api.saveNetworks>[0]) => {
    setPending(what);
    const ok = await act.run(() => api.saveNetworks(body));
    setPending(null);
    if (ok) reload();
    return ok;
  };
  const enable = async (id: NetworkId, on: boolean) => {
    if (!on && d!.nets.enabled.every((n) => n === id)) return act.setError(new ApiError(400, "last_coin", ""));
    return save(id, { enabled: NETWORK_ORDER.filter((n) => (n === id ? on : d!.nets.enabled.includes(n))) });
  };

  // "#gas" (Telegram, Overview) opens the gas address that needs attention, "#testnet" opens the free coins, "#log" scrolls to the transfers.
  const gasReady = !!d && !gas.loading;
  useEffect(() => {
    if (loc.hash === "gas" && gasReady) {
      const on = TOKEN_NETS.filter((n) => d!.nets.enabled.includes(n) && !(hostPays && n === "usdt_bep20"));
      const id = on.find((n) => gas.data?.data.find((g) => g.network === n)?.low) ?? on[0];
      if (id) setOpened({ what: "gas", id });
      navigate("/admin/wallet", { replace: true });
    }
    if (loc.hash === "testnet" && d) {
      if (d.nets.testnet) setOpened({ what: "testnet" });
      navigate("/admin/wallet", { replace: true });
    }
    if (loc.hash === "log" && d) document.getElementById("log")?.scrollIntoView({ behavior: "smooth", block: "start" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loc, gasReady, !!d]);

  return (
    <Page
      title={t.nav.wallet}
      actions={d && <ModeSwitch testnet={d.nets.testnet} disabled={pending !== null} onChange={(v) => setOpened({ what: "mode", to: v ? "test" : "live" })} />}
    >
      <Async load={load}>
        {({ nets, wallet, rules }) => (
          <>
            {opened?.what !== "mode" && <FormError error={act.error} />}
            <div className="a-wcoins">
              {NETWORK_ORDER.map((id) => (
                <CoinCard
                  key={id}
                  id={id}
                  nets={nets}
                  wallet={wallet}
                  rules={rules}
                  gas={gas.data?.data.find((g) => g.network === id)}
                  costs={gas.data?.costs.filter((c) => c.network === id) ?? []}
                  gasLoading={gas.loading}
                  hostPays={hostPays && id === "usdt_bep20"}
                  busy={pending === id}
                  disabled={pending !== null}
                  open={setOpened}
                  onSwitch={(on) => {
                    if (on && !destination(wallet, id)) setOpened({ what: "address", id, turnsOn: true });
                    else void enable(id, on);
                  }}
                />
              ))}
            </div>
            <WalletGuide bnbOnHost={hostPays} costs={gas.data?.costs.filter((c) => c.network === "usdt_trc20") ?? []} />
            <SweepJournal count={wallet.sweeps} rules={rules.rules} reload={reload} />

            {opened?.what === "address" &&
              (isKeyCoin(opened.id) ? (
                <XpubModal coin={opened.id} current={wallet.xpubs[opened.id]?.xpub ?? null} turnsOn={opened.turnsOn} onClose={() => setOpened(null)} onDone={() => (opened.turnsOn ? void enable(opened.id, true) : reload())} />
              ) : (
                <ChangeAddressModal network={opened.id} current={wallet.collect[opened.id] ?? null} turnsOn={opened.turnsOn} onClose={() => setOpened(null)} onDone={() => (opened.turnsOn ? void enable(opened.id, true) : reload())} />
              ))}
            {opened?.what === "gas" && (
              <GasModal network={opened.id} address={opened.id === "usdt_trc20" ? nets.gas.tron : nets.gas.evm} g={gas.data?.data.find((g) => g.network === opened.id)} onClose={() => setOpened(null)} />
            )}
            {opened?.what === "energy" && (
              <EnergyModal
                rent={opened.rent}
                onClose={() => {
                  setOpened(null);
                  void gas.reload();
                }}
              />
            )}
            {opened?.what === "testnet" && <TestnetCoinsModal nets={nets} onClose={() => setOpened(null)} />}
            {opened?.what === "level" && isKeyCoin(opened.id) && <LevelModal coin={opened.id} rules={rules} onClose={() => setOpened(null)} onDone={reload} />}
            {opened?.what === "mode" && (
              <ModeModal
                to={opened.to}
                enabled={nets.enabled}
                busy={pending !== null}
                error={act.error}
                onClose={() => setOpened(null)}
                onConfirm={async () => {
                  if (await save("mode", { testnet: opened.to === "test" })) setOpened(null);
                }}
              />
            )}
          </>
        )}
      </Async>
    </Page>
  );
}

const isKeyCoin = (id: NetworkId): id is "btc" | "ltc" => id === "btc" || id === "ltc";
const destination = (w: Wallet, id: NetworkId): string | null => (isKeyCoin(id) ? (w.xpubs[id]?.xpub ?? null) : (w.collect[id] ?? null));

export function CoinName({ id }: { id: NetworkId }) {
  return (
    <span className="a-coin-title">
      {assetOf(id)} <span>{chainOf(id)}</span>
    </span>
  );
}

/** One coin. The cards share only the frame: USDT shows how long the gas lasts, BTC and LTC how many blocks we wait, TRON also its energy. */
function CoinCard({
  id,
  nets,
  wallet,
  rules,
  gas,
  costs,
  gasLoading,
  hostPays,
  busy,
  disabled,
  open,
  onSwitch,
}: {
  id: NetworkId;
  nets: Networks;
  wallet: Wallet;
  rules: RulesResponse;
  gas: GasBalance | undefined;
  costs: TransferCost[];
  gasLoading: boolean;
  hostPays: boolean;
  busy: boolean;
  disabled: boolean;
  open: (o: Opened) => void;
  onSwitch: (on: boolean) => void;
}) {
  const t = useT();
  const w = t.wallet;
  const key = isKeyCoin(id);
  const main = id === "usdt_trc20";
  const here = !!nets.available.find((n) => n.id === id)?.released;
  const on = here && nets.enabled.includes(id);
  const to = destination(wallet, id);
  const spent = wallet.spent.find((x) => x.network === id);

  return (
    <section className={`a-card a-wcoin${main ? " is-main" : ""}${on ? "" : " is-off"}`}>
      <header className="a-wcoin-head">
        <NetIcon id={id} size={32} />
        <span className="a-wcoin-name">
          <CoinName id={id} />
          {on && <span className="a-sub">{hostPays ? w.gasHostShort : w.inShort[id]}</span>}
        </span>
        {busy && <Spinner />}
        <Switch label={w.accept(coinOf(id))} checked={on} disabled={disabled || !here} onChange={onSwitch} />
      </header>
      {!on ? (
        <p className="a-wcoin-why">{!here ? w.offNotHere : to ? w.offReady : key ? w.offKey : w.offAddress}</p>
      ) : (
        <>
          {key ? (
            <Confirmations id={id} rules={rules} onEdit={() => open({ what: "level", id })} />
          ) : hostPays ? (
            <Figure label={w.gasFee} value={w.gasHost} note={w.gasHostNote} />
          ) : (
            <Gas gas={gas} margin={costs.some((c) => c.now && (c.when === "holds" || c.when === "empty"))} loading={gasLoading} waiting={wallet.received.find((r) => r.network === id)?.on_way ?? null} onTopUp={() => open({ what: "gas", id })} />
          )}
          <div className="a-wrows">
            <Row
              label={key ? w.yourKeyShort : w.yourAddress}
              action={
                <button type="button" className={to ? "a-link-btn" : "a-btn sm primary"} onClick={() => open({ what: "address", id, turnsOn: false })}>
                  {to ? w.change : w.set}
                </button>
              }
            >
              {!to ? (
                <span className="a-amb">{w.notSet}</span>
              ) : main ? (
                <span className="a-mono" title={to}>
                  <span className="desk-only">{to}</span>
                  <span className="phone-only">{shortAddr(to)}</span>
                </span>
              ) : (
                <span className="a-mono" title={to}>
                  {key ? `${to.slice(0, 6)}…${to.slice(-4)}` : shortAddr(to)}
                </span>
              )}
            </Row>
            {key && to && <p className="a-hint">{w.keyWhy}</p>}
            {main && <EnergyRow costs={costs} onEdit={(rent) => open({ what: "energy", rent })} />}
            {main && (
              <Row label={w.gasMonth}>
                {spent ? (
                  <>
                    {gasAmount(spent.gas)} {gasCoin(id)}
                    <small>
                      {w.transfers(spent.collections)}
                      {spent.usd && (spent.usd === "0.00" ? ", < $0.01" : `, ≈ $${spent.usd}`)}
                    </small>
                  </>
                ) : (
                  <span className="a-sec">{w.gasMonthNone}</span>
                )}
              </Row>
            )}
          </div>
          {main && costs.length > 0 && <Costs costs={costs} />}
        </>
      )}
    </section>
  );
}

/** The figure of a USDT card: how many transfers the gas is enough for; amber when it is time to top up. */
function Gas({ gas, margin, loading, waiting, onTopUp }: { gas: GasBalance | undefined; /** Burning TRX: the server sends 20% more than the transfer takes. */ margin: boolean; loading: boolean; waiting: string | null; onTopUp: () => void }) {
  const w = useT().wallet;
  const balance = gas?.balance ? `${gasAmount(gas.balance)} ${gas.coin}` : null;
  const empty = gas?.lasts === 0;
  return (
    <Figure
      label={empty ? w.gasShort : w.gasFor}
      value={balance === null ? (loading ? <Spinner /> : "—") : empty || gas!.lasts === null ? balance : w.about(w.transfers(gas!.lasts))}
      note={
        balance === null ? (
          !loading && <Dot tone="gray">{w.gasUnknown}</Dot>
        ) : (
          <Dot tone={gas!.low ? "amber" : "green"}>{empty ? [w.gasNeed(`${gasAmount(gas!.first ?? gas!.per)} ${gas!.coin}`, margin), waiting && w.gasWaiting(`${coin(waiting)} USDT`)].filter(Boolean).join(" ") : w.gasHas(balance)}</Dot>
        )
      }
      warn={!!gas?.low}
      action={
        <button type="button" className={`a-btn sm${gas?.low ? " primary" : ""}`} onClick={onTopUp}>
          {w.topUp}
        </button>
      }
    />
  );
}

/** The figure of a BTC or LTC card: there is no gas, only how long a payment waits. */
function Confirmations({ id, rules, onEdit }: { id: "btc" | "ltc"; rules: RulesResponse; onEdit: () => void }) {
  const t = useT();
  const blocks = rules.rules.confirmations[id] ?? CONFIRM_LEVELS[id].normal[0];
  return (
    <Figure
      label={t.wallet.countsAfter}
      value={t.nets.blocks(blocks)}
      note={t.wallet.countsNote(t.nets.confirmTime(Math.round(blocks * (id === "btc" ? 10 : 2.5))))}
      action={
        <button type="button" className="a-btn sm" onClick={onEdit}>
          {t.wallet.edit}
        </button>
      }
    />
  );
}

function Figure({ label, value, note, warn, action }: { label: string; value: ReactNode; note: ReactNode; warn?: boolean; action?: ReactNode }) {
  return (
    <div className="a-wfig">
      <div>
        <span className="a-sub">{label}</span>
        <span className={`a-wfig-n${warn ? " a-amb" : ""}`}>{value}</span>
        <span className="a-sub">{note}</span>
      </div>
      {action}
    </div>
  );
}

/** The name on the left, the value on the right, like on System status. */
function Row({ label, children, action }: { label: ReactNode; children: ReactNode; action?: ReactNode }) {
  return (
    <div className="a-wrow">
      <span className="a-wrow-k">{label}</span>
      <span className="a-wrow-v">{children}</span>
      {action}
    </div>
  );
}

/** Burn TRX or rent energy. */
function EnergyRow({ costs, onEdit }: { costs: TransferCost[]; onEdit: (rent: boolean) => void }) {
  const w = useT().wallet;
  const rented = !!costs.find((c) => c.when === "rent")?.now;
  return (
    <Row
      label={w.energy}
      action={
        <button type="button" className="a-link-btn" onClick={() => onEdit(!rented)}>
          {rented ? w.edit : w.rentDo}
        </button>
      }
    >
      {costs.length ? (rented ? w.rented : w.burning) : "—"}
    </Row>
  );
}

/** What one transfer costs on TRON: it depends on the wallet it goes to and on the rental. */
function Costs({ costs }: { costs: TransferCost[] }) {
  const w = useT().wallet;
  return (
    <div className="a-wcosts">
      <h3>{w.costs}</h3>
      {costs.map((c) => (
        <div key={c.when} className={`a-wcost${c.now ? " is-now" : ""}`}>
          <Dot tone={c.now ? "green" : "gray"}>
            <span>
              {w.costWhen[c.when]}
              {c.now && <small>{w.costNow}</small>}
            </span>
          </Dot>
          <span>
            ~{gasAmount(c.gas)} {c.coin}
            {c.usd && <small>≈ ${c.usd}</small>}
          </span>
        </div>
      ))}
      <p className="a-hint">{w.costTip}</p>
    </div>
  );
}
