import { api } from "../api";
import { ago, assetNet, dt } from "../fmt";
import { NetLabel } from "../NetworkMode";
import { Link } from "../router";
import { Page } from "../Shell";
import { SourcesCard } from "./Sources";
import { useSession } from "../session";
import { Async, Card, Dot, useI18n, useLoad } from "../ui";
import { dec } from "../../format";

const STALE_MS = 15 * 60_000;

/** The server's links with the outside: data sources, rates, webhooks. Coins, gas and transfers are on the Wallet page. */
export function HealthPage() {
  const { t, lang } = useI18n();
  const s = useSession();
  const load = useLoad(() => Promise.all([api.networks(), api.webhooks()]), []);
  return (
    <Page title={t.nav.health} sub={load.data && <span className="a-sec">{t.health.updated(ago(Date.now(), t))}</span>}>
      <Async load={load}>
        {([nets, hooks]) => {
          const failed = hooks.events.filter((e) => e.status === "failed");
          const pending = hooks.events.filter((e) => e.status === "pending");
          const lastOk = hooks.events.find((e) => e.status === "delivered");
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
              <div className="a-grid-2">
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
            </div>
          );
        }}
      </Async>
    </Page>
  );
}
