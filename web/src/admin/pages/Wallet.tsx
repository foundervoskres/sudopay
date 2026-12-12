import { useEffect, useState, type ReactNode } from "react";
import { api, ApiError, type GasBalance, type NetworkId, type Networks, type RulesResponse, type Wallet } from "../api";
import { assetOf, coin, gasAmount, NETWORK_ORDER, shortAddr, TOKEN_NETS } from "../fmt";
import { IcChevron } from "../icons";
import { ModeSwitch } from "../NetworkMode";
import { Link, navigate, type Loc } from "../router";
import { Page } from "../Shell";
import { useSession } from "../session";
import { TestnetCoins } from "../TestnetCoins";
import { Addr, Async, CopyButton, Dot, FormError, Spinner, Switch, useAction, useLoad, useT, type Tone } from "../ui";
import { NetIcon } from "../../NetIcon";
import { ChangeAddressModal, CONFIRM_LEVELS, EnergyModal, gasCoin, GasModal, LevelModal, ModeModal, SweepJournal, XpubModal } from "./WalletParts";

/** What each coin's card needs from the server. Balances come later: they are asked from the blockchain. */
type Data = { nets: Networks; wallet: Wallet; rules: RulesResponse };

type Opened = { what: "address"; id: NetworkId; turnsOn: boolean } | { what: "gas" | "level"; id: NetworkId } | { what: "mode"; to: "live" | "test" };

/** Settings of the coins, one card each: is it on, where its money goes, is there gas. How much came in is the Overview's job. */
export function WalletPage({ loc }: { loc: Loc }) {
  const t = useT();
  const s = useSession();
  const load = useLoad(async (): Promise<Data> => {
    const [nets, wallet, rules] = await Promise.all([api.networks(), api.wallet(), api.rules()]);
    return { nets, wallet, rules };
  }, []);
  const gas = useLoad(() => api.gas(), []);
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

  // "#gas" (Telegram, Overview) opens the gas address that needs attention, "#testnet" shows the free coins.
  const gasReady = !!d && !gas.loading;
  useEffect(() => {
    if (loc.hash === "gas" && gasReady) {
      const on = TOKEN_NETS.filter((n) => d!.nets.enabled.includes(n));
      const id = on.find((n) => gas.data?.data.find((g) => g.network === n)?.low) ?? on[0];
      if (id) setOpened({ what: "gas", id });
      navigate("/admin/wallet", { replace: true });
    }
    if (loc.hash === "testnet" && d) document.getElementById("testnet")?.scrollIntoView({ behavior: "smooth", block: "start" });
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
                  gasLoading={gas.loading}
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
            <p className="a-wlinks">
              <Link to="/admin/wallet/log" className="a-link">
                {t.wallet.journal}
              </Link>
            </p>
            <TestnetCoins nets={nets} />

            {opened?.what === "address" &&
              (isKeyCoin(opened.id) ? (
                <XpubModal coin={opened.id} turnsOn={opened.turnsOn} onClose={() => setOpened(null)} onDone={() => (opened.turnsOn ? void enable(opened.id, true) : reload())} />
              ) : (
                <ChangeAddressModal network={opened.id} current={wallet.collect[opened.id] ?? null} turnsOn={opened.turnsOn} onClose={() => setOpened(null)} onDone={() => (opened.turnsOn ? void enable(opened.id, true) : reload())} />
              ))}
            {opened?.what === "gas" && (
              <GasModal network={opened.id} address={opened.id === "usdt_trc20" ? nets.gas.tron : nets.gas.evm} g={gas.data?.data.find((g) => g.network === opened.id)} onClose={() => setOpened(null)} />
            )}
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

const NAME: Record<NetworkId, [string, string]> = { usdt_trc20: ["USDT", "TRON"], usdt_bep20: ["USDT", "BSC"], btc: ["BTC", "Bitcoin"], ltc: ["LTC", "Litecoin"] };

export function CoinName({ id }: { id: NetworkId }) {
  return (
    <span className="a-coin-title">
      {NAME[id][0]} <span>{NAME[id][1]}</span>
    </span>
  );
}

function CoinCard({
  id,
  nets,
  wallet,
  rules,
  gas,
  gasLoading,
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
  gasLoading: boolean;
  busy: boolean;
  disabled: boolean;
  open: (o: Opened) => void;
  onSwitch: (on: boolean) => void;
}) {
  const t = useT();
  const w = t.wallet;
  const [more, setMore] = useState(false);
  const key = isKeyCoin(id);
  const here = !!nets.available.find((n) => n.id === id)?.released;
  const on = here && nets.enabled.includes(id);
  const to = destination(wallet, id);
  const [tone, status]: [Tone, string] = !here ? ["gray", w.notHere] : !on ? ["gray", w.off] : !to ? ["amber", key ? w.noKey : w.noAddress] : gas?.low ? ["amber", w.lowGas] : ["green", w.accepts];

  const head = (
    <header className="a-wcoin-head">
      <NetIcon id={id} size={38} />
      <div className="a-wcoin-name">
        <CoinName id={id} />
        <span className={`a-wcoin-state tone-${tone}`}>
          <Dot tone={tone}>{status}</Dot>
        </span>
      </div>
      {busy && <Spinner />}
      <Switch label={w.accept(`${NAME[id][0]} ${NAME[id][1]}`)} checked={on} disabled={disabled || !here} onChange={onSwitch} />
    </header>
  );

  if (!on) {
    return (
      <section className="a-wcoin is-off">
        {head}
        <p className="a-wcoin-why">
          {!here ? w.offNotHere : to ? w.offReady : key ? w.offKey : w.offAddress}
        </p>
      </section>
    );
  }

  const got = wallet.received.find((r) => r.network === id);
  const spent = wallet.spent.find((x) => x.network === id);
  const blocks = key ? (rules.rules.confirmations[id] ?? CONFIRM_LEVELS[id].normal[0]) : 0;
  return (
    <section className="a-wcoin">
      {head}
      <div className="a-wrows">
        <Row
          label={
            key ? (
              <>
                <span className="desk-only">{w.yourKey}</span>
                <span className="phone-only">{w.yourKeyShort}</span>
              </>
            ) : (
              w.yourAddress
            )
          }
          action={
            <button type="button" className={`a-btn sm${to ? "" : " primary"}`} onClick={() => open({ what: "address", id, turnsOn: false })}>
              {to ? w.change : w.set}
            </button>
          }
        >
          {to ? <Destination value={to} /> : <span className="a-amb">{w.notSet}</span>}
        </Row>
        <Row
          label={w.gas}
          action={
            !key && (
              <button type="button" className={`a-btn sm${gas?.low ? " primary" : ""}`} onClick={() => open({ what: "gas", id })}>
                {w.topUp}
              </button>
            )
          }
        >
          {key ? (
            w.gasFree
          ) : gas ? (
            gas.balance === null ? (
              <span className="a-sec">{w.gasUnknown}</span>
            ) : (
              <span className={gas.low ? "a-amb" : undefined}>
                {gasAmount(gas.balance)} {gas.coin}
              </span>
            )
          ) : gasLoading ? (
            <Spinner />
          ) : (
            <span className="a-sec">{w.gasUnknown}</span>
          )}
        </Row>
        <Row
          label={w.counts}
          action={
            key && (
              <button type="button" className="a-btn sm" onClick={() => open({ what: "level", id })}>
                {w.edit}
              </button>
            )
          }
        >
          {key ? `${t.nets.blocks(blocks)}, ${t.nets.confirmTime(Math.round(blocks * (id === "btc" ? 10 : 2.5)))}` : id === "usdt_trc20" ? w.countsTron : w.countsBsc}
        </Row>
      </div>
      <footer className="a-wcoin-foot">
        <span className="a-wcame">
          <span>{got ? `${w.came(`${coin(got.amount)} ${assetOf(id)}`)} · ${w.payments(got.payments)}` : w.cameNone}</span>
          {got?.on_way && <span className="a-amb">{w.onWay(coin(got.on_way))}</span>}
        </span>
        <button type="button" className="a-more" aria-expanded={more} onClick={() => setMore(!more)}>
          {w.more} <IcChevron />
        </button>
      </footer>
      {more && (
        <div className="a-wrows a-wmore">
          {id === "usdt_trc20" && <EnergyRow />}
          {!key && (
            <Row label={w.gasMonth}>
              {spent ? `${gasAmount(spent.gas)} ${gasCoin(id)}${spent.usd ? ` (${spent.usd === "0.00" ? "< $0.01" : `≈ $${spent.usd}`})` : ""}, ${w.transfers(spent.collections)}` : w.gasMonthNone}
            </Row>
          )}
          {!key && (
            <Row
              label={w.moveFrom}
              action={
                <Link to="/admin/settings/rules" className="a-btn sm">
                  {w.edit}
                </Link>
              }
            >
              ${((rules.rules.sweepMinCents[id] ?? rules.rules.minAmountCents[id]) / 100).toFixed(2)}
            </Row>
          )}
          <Row
            label={w.sources}
            action={
              <Link to="/admin/health#sources" className="a-btn sm">
                {w.open}
              </Link>
            }
          >
            {w.sourcesShort}
          </Row>
        </div>
      )}
    </section>
  );
}

function Row({ label, children, action }: { label: ReactNode; children: ReactNode; action?: ReactNode }) {
  return (
    <div className="a-wrow">
      <span className="a-wrow-k">{label}</span>
      <span className="a-wrow-v">{children}</span>
      {action}
    </div>
  );
}

/** Burn TRX or rent energy: asked only when the rare settings are open. */
function EnergyRow() {
  const t = useT();
  const load = useLoad(() => api.energy(), []);
  const [editing, setEditing] = useState(false);
  const e = load.data;
  return (
    <Row
      label={t.wallet.energy}
      action={
        <button type="button" className="a-btn sm" onClick={() => setEditing(true)}>
          {t.wallet.edit}
        </button>
      }
    >
      {e ? (e.enabled ? t.wallet.rentFrom(e.provider === "catfee" ? "CatFee" : "TronPool") : t.wallet.burn) : load.loading ? <Spinner /> : "—"}
      {editing && (
        <EnergyModal
          onClose={() => {
            setEditing(false);
            void load.reload();
          }}
        />
      )}
    </Row>
  );
}

/** Short until pressed; then whole, to compare and to copy. */
function Destination({ value }: { value: string }) {
  const [open, setOpen] = useState(false);
  if (open)
    return (
      <span className="a-wdest">
        <Addr value={value} />
        <CopyButton text={value} className="a-btn xs" />
      </span>
    );
  return (
    <button type="button" className="a-wshort a-mono" title={value} aria-expanded={false} onClick={() => setOpen(true)}>
      {value.length > 60 ? `${value.slice(0, 6)}…${value.slice(-4)}` : shortAddr(value)}
    </button>
  );
}

/** Every transfer from the server's addresses to the owner's. */
export function TransfersPage() {
  const t = useT();
  const load = useLoad(() => api.wallet(), []);
  return (
    <Page title={t.wallet.journal} back={{ to: "/admin/wallet", label: t.nav.wallet }} how={t.wallet.journalHow}>
      <Async load={load}>{(w) => <SweepJournal sweeps={w.sweeps} reload={() => void load.reload()} />}</Async>
    </Page>
  );
}
