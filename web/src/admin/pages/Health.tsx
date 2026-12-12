import { api, type GasBalance, type Sweep } from "../api";
import { addressUrl, ago, assetNet, assetOf, coin, dt, TOKEN_NETS } from "../fmt";
import { NetLabel } from "../NetworkMode";
import { Link } from "../router";
import { Page } from "../Shell";
import { useSession } from "../session";
import { Addr, Async, Card, CopyButton, Dot, ExtLink, useI18n, useLoad } from "../ui";
import { dec } from "../../format";

const STALE_MS = 15 * 60_000;

/** Live data only: rates, gas wallet, collection queue, webhooks, skipped block ranges. */
export function HealthPage() {
  const { t, lang } = useI18n();
  const s = useSession();
  const load = useLoad(() => Promise.all([api.networks(), api.wallet(), api.webhooks(), api.gas()]), []);
  return (
    <Page title={t.nav.health} sub={load.data && <span className="a-sec">{t.health.updated(ago(Date.now(), t))}</span>}>
      <Async load={load}>
        {([nets, wallet, hooks, gas]) => {
          const open = wallet.sweeps.filter((x) => x.status === "gas" || x.status === "transfer" || x.status === "review");
          const failed = hooks.events.filter((e) => e.status === "failed");
          const pending = hooks.events.filter((e) => e.status === "pending");
          const lastOk = hooks.events.find((e) => e.status === "delivered");
          const gaps = (s.overview?.attention ?? []).filter((a) => a.kind === "chain_gap");
          return (
            <div className="a-grid-2 a-health">
              <Card title={t.health.networks} aside={<Link to="/admin/settings/networks" className="a-link">{t.settings.networks}</Link>}>
                <div className="a-kvs">
                  {nets.available
                    .filter((n) => nets.enabled.includes(n.id))
                    .map((n) => (
                      <div key={n.id} className="a-kv">
                        <span className="a-kv-k"><NetLabel id={n.id}>{n.title}</NetLabel></span>
                        <span className="a-kv-v"><NetState ready={n.ready} readAt={nets.read[n.id]?.updated_at} /></span>
                      </div>
                    ))}
                  {gaps.length > 0 && (
                    <div className="a-kv">
                      <span className="a-kv-k">{t.health.gaps}</span>
                      <span className="a-kv-v">
                        <Link to="/admin" className="a-link">
                          <Dot tone="amber">{t.health.gapsCount(gaps.length)}</Dot>
                        </Link>
                      </span>
                    </div>
                  )}
                </div>
                <p className="a-hint">{nets.testnet ? t.health.modeTestnet : t.health.modeMainnet}</p>
              </Card>

              <Card title={t.health.rates} aside={<span className="a-hint">{t.health.ratesFor}</span>}>
                {nets.rates.length ? (
                  <div className="a-kvs">
                    {nets.rates.map((r) => {
                      const stale = Date.now() - Date.parse(r.updated_at) > STALE_MS;
                      return (
                        <div key={r.asset} className="a-kv">
                          <span className="a-kv-k">
                            <NetLabel id={assetNet(r.asset)}>{r.asset}</NetLabel>
                          </span>
                          <span className="a-kv-v a-row a-gap-sm a-wrap">
                            <span className="a-num">${dec.norm(r.usd)}</span>
                            <span className="a-sec">{t.health.sources(Object.keys(r.sources).length)}</span>
                            {stale ? <Dot tone="amber">{ago(r.updated_at, t)}</Dot> : <Dot tone="green">{ago(r.updated_at, t)}</Dot>}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <p className="a-muted">{t.health.noRates}</p>
                )}
              </Card>

              <Card title={t.health.gas} aside={<Link to="/admin/settings/wallet#gas" className="a-link">{t.settings.wallet}</Link>}>
                {TOKEN_NETS.filter((n) => nets.enabled.includes(n)).map((n) => {
                  const address = n === "usdt_trc20" ? nets.gas.tron : nets.gas.evm;
                  const url = addressUrl(nets.explorer_tx[n], address);
                  const g = gas.data.find((x) => x.network === n);
                  return (
                    <div key={n} className="a-inset a-stack-sm">
                      <div className="a-row a-between">
                        <span className="a-strong"><NetLabel id={n} size={20}>{n === "usdt_trc20" ? "TRX · TRON" : "BNB · BSC"}</NetLabel></span>
                        <CopyButton text={address} className="a-btn xs" />
                      </div>
                      {g && <GasLine g={g} />}
                      <Addr value={address} short />
                      {url && <ExtLink href={url}>{t.health.balanceInExplorer}</ExtLink>}
                    </div>
                  );
                })}
                {nets.testnet && (
                  <p className="a-hint">
                    <Link to="/admin/settings/networks#testnet" className="a-link">
                      {t.testnetCoins.title}
                    </Link>
                  </p>
                )}
              </Card>

              <Card title={t.health.queue} aside={<Link to="/admin/settings/wallet#sweeps" className="a-link">{t.health.journal}</Link>}>
                <div className="a-kvs">
                  {TOKEN_NETS.filter((n) => nets.enabled.includes(n)).map((n) => {
                    const q = open.filter((x) => x.network === n);
                    return (
                      <div key={n} className="a-kv">
                        <span className="a-kv-k">
                          <NetLabel id={n} />
                        </span>
                        <span className="a-kv-v">{q.length ? <QueueLine q={q} /> : <Dot tone="green">{t.health.queueEmpty}</Dot>}</span>
                      </div>
                    );
                  })}
                </div>
              </Card>

              <Card title={t.health.webhooks} aside={<Link to="/admin/settings/api" className="a-link">{t.settings.api}</Link>}>
                <div className="a-kvs">
                  <div className="a-kv">
                    <span className="a-kv-k">URL</span>
                    <span className="a-kv-v a-mono a-ellipsis">{hooks.url ?? <span className="a-mute">{t.health.noUrl}</span>}</span>
                  </div>
                  <div className="a-kv">
                    <span className="a-kv-k">{t.health.inQueue}</span>
                    <span className="a-kv-v">{pending.length ? <Dot tone="blue">{pending.length}</Dot> : <Dot tone="green">0</Dot>}</span>
                  </div>
                  <div className="a-kv">
                    <span className="a-kv-k">{t.health.failed}</span>
                    <span className="a-kv-v">
                      {failed.length ? (
                        <Dot tone="amber">
                          {failed.length} · {failed[0]!.last_status ?? failed[0]!.last_error ?? ""}
                        </Dot>
                      ) : (
                        <Dot tone="green">0</Dot>
                      )}
                    </span>
                  </div>
                  <div className="a-kv">
                    <span className="a-kv-k">{t.health.lastDelivery}</span>
                    <span className="a-kv-v a-time a-sec">{lastOk?.delivered_at ? `${dt(lastOk.delivered_at, lang)} · ${lastOk.last_status ?? ""}` : "—"}</span>
                  </div>
                </div>
              </Card>
            </div>
          );
        }}
      </Async>
    </Page>
  );
}

function NetState({ ready, readAt }: { ready: boolean; readAt?: number }) {
  const { t } = useI18n();
  if (!ready) return <Dot tone="amber">{t.health.notReady}</Dot>;
  if (!readAt) return <Dot tone="green">{t.health.ready}</Dot>;
  const stale = Date.now() - readAt > STALE_MS;
  return <Dot tone={stale ? "amber" : "green"}>{stale ? t.health.noAnswer(ago(readAt, t)) : `${t.health.ready} · ${t.health.readAgo(ago(readAt, t))}`}</Dot>;
}

/** The gas wallet's balance: green while it is enough, amber when it runs low or nobody answered. */
export function GasLine({ g }: { g: GasBalance }) {
  const { t } = useI18n();
  if (g.balance === null) return <Dot tone="amber">{t.health.noBalance}</Dot>;
  return (
    <Dot tone={g.low ? "amber" : "green"}>
      <span className="a-num">{coin(g.balance, g.coin === "BNB" ? 5 : 2)}</span> <span className="a-unit">{g.coin}</span>
      {g.lasts !== null && <span className="a-sec"> · {t.health.gasLasts(g.lasts)}</span>}
    </Dot>
  );
}

function QueueLine({ q }: { q: Sweep[] }) {
  const { t } = useI18n();
  const sum = dec.sum(q.map((x) => x.amount));
  const review = q.filter((x) => x.status === "review").length;
  const gas = q.filter((x) => x.status === "gas").length;
  return (
    <Dot tone={review ? "amber" : "blue"}>
      {t.health.queueLine(q.length, `${coin(sum)} ${assetOf(q[0]!.network)}`, gas, review)}
    </Dot>
  );
}
