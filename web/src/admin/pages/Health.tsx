import { api, type Rate } from "../api";
import { ago, assetNet, dt } from "../fmt";
import { IcChevron } from "../icons";
import { NetLabel } from "../NetworkMode";
import { Link } from "../router";
import { Page } from "../Shell";
import { SourcesCard } from "./Sources";
import { useSession } from "../session";
import { Async, Card, Dot, useI18n, useLoad, useT } from "../ui";
import { dec } from "../../format";

/** Same as on the server: with an older rate customers can't pick BTC or LTC. */
const STALE_MS = 10 * 60_000;

/** The server's links with the outside: data sources, rates, webhooks. Coins, gas and transfers are on the Wallet page. */
export function HealthPage() {
  const { t, lang } = useI18n();
  const s = useSession();
  const load = useLoad(() => Promise.all([api.networks(), api.webhooks(), api.webhookEvents({ limit: 100 })]), []);
  return (
    <Page title={t.nav.health} sub={load.data && <span className="a-sec">{t.health.updated(ago(Date.now(), t))}</span>}>
      <Async load={load}>
        {([nets, hooks, { data: events }]) => {
          const failed = events.filter((e) => e.status === "failed");
          const pending = events.filter((e) => e.status === "pending");
          const lastOk = events.find((e) => e.status === "delivered");
          const gaps = (s.overview?.attention ?? []).filter((a) => a.kind === "chain_gap");
          return (
            <div className="a-col">
              <SourcesCard
                nets={nets}
                gaps={
                  gaps.length > 0 && (
                    <div className="a-kv">
                      <span className="a-kv-k">{t.health.gaps}</span>
                      <span className="a-kv-v">
                        <Link to="/admin" className="a-link">
                          <Dot tone="amber">{t.health.gapsCount(gaps.length)}</Dot>
                        </Link>
                      </span>
                    </div>
                  )
                }
              />
              <RatesCard rates={nets.rates} />
              <Card title={t.health.webhooks} aside={hooks.url && <Link to="/admin/settings/api" className="a-link">{t.settings.api}</Link>}>
                {hooks.url ? (
                  <div className="a-kvs">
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
                ) : (
                  <div className="a-stack">
                    <p className="a-muted">{t.health.noUrl}</p>
                    <div className="a-row">
                      <Link to="/admin/settings/api#webhooks" className="a-btn">
                        {t.health.setUrl}
                      </Link>
                    </div>
                  </div>
                )}
              </Card>
            </div>
          );
        }}
      </Async>
    </Page>
  );
}

/** Where each rate comes from: the price we use, inside it the price of every exchange. */
function RatesCard({ rates }: { rates: Rate[] }) {
  const t = useT();
  return (
    <Card id="rates" title={t.health.rates} aside={<span className="a-hint">{t.health.ratesEvery}</span>}>
      <p className="a-text a-sec">{t.health.ratesHow}</p>
      {rates.length ? (
        <div>
          {rates.map((r) => {
            const stale = Date.now() - Date.parse(r.updated_at) > STALE_MS;
            return (
              <details key={r.asset} className="a-details a-src-net">
                <summary>
                  <NetLabel id={assetNet(r.asset)}>
                    {r.asset}
                  </NetLabel>
                  <span className="a-num">${dec.norm(r.usd)}</span>
                  <Dot tone={stale ? "amber" : "green"}>
                    {ago(r.updated_at, t)}
                    <span className="a-sec"> · {stale && (r.asset === "BTC" || r.asset === "LTC") ? t.health.staleRate(r.asset) : t.health.answer(Object.keys(r.sources).length, r.asked.length)}</span>
                  </Dot>
                  <span className="a-src-open">
                    <IcChevron />
                  </span>
                </summary>
                <div className="a-kvs a-rate-list">
                  <div className="a-kv a-th">
                    <span>{t.col.exchange}</span>
                    <span>{t.col.price}</span>
                  </div>
                  {r.asked.map((name) => (
                    <div key={name} className="a-kv">
                      <span className="a-kv-k">{EXCHANGE[name] ?? name}</span>
                      <span className="a-kv-v">{r.sources[name] ? <span className="a-num">${dec.norm(r.sources[name])}</span> : <Dot tone="gray">{t.health.noPrice}</Dot>}</span>
                    </div>
                  ))}
                </div>
              </details>
            );
          })}
        </div>
      ) : (
        <p className="a-muted">{t.health.noRates}</p>
      )}
    </Card>
  );
}

const EXCHANGE: Record<string, string> = { binance: "Binance", okx: "OKX", bybit: "Bybit", kraken: "Kraken", coinbase: "Coinbase", bitstamp: "Bitstamp" };
