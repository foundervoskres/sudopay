import { useEffect, useState, type ReactNode } from "react";
import { api, type DepositAddress, type DepositStatus, type NetworkId } from "../api";
import { assetOf, coin, coinOf, dt, shortHash, txUrl, usd } from "../fmt";
import { useCloud } from "../hosting";
import { NetLabel, OtherMode } from "../NetworkMode";
import { navigate, type Loc } from "../router";
import { Page } from "../Shell";
import { useSession } from "../session";
import { Addr, Async, Badge, Card, CopyButton, Empty, ExtLink, Field, FormError, Modal, QrCode, Spinner, TableFoot, useAction, useI18n, useLoad, usePages, useT, type Tone } from "../ui";

const TONE: Record<DepositStatus, Tone> = { detected: "blue", credited: "green", review: "amber", rejected: "gray", dropped: "gray" };

/** Top-ups to customers' permanent addresses, and the addresses themselves. */
export function TopupsPage({ loc }: { loc: Loc }) {
  const t = useT();
  const tab = loc.query.get("tab") === "addresses" ? "addresses" : "list";
  const customer = loc.query.get("customer") ?? "";
  const [input, setInput] = useState(customer);
  const [creating, setCreating] = useState(false);
  const [version, setVersion] = useState(0);

  const setQuery = (patch: Record<string, string>) => {
    const p = new URLSearchParams(loc.query);
    for (const [k, v] of Object.entries(patch)) v ? p.set(k, v) : p.delete(k);
    const qs = p.toString();
    navigate(`/admin/topups${qs ? `?${qs}` : ""}`);
  };
  const search = () => setQuery({ customer: input.trim() });
  const newButton = (cls: string) => (
    <button type="button" className={cls} onClick={() => setCreating(true)}>
      {t.topups.newAddress}
    </button>
  );
  const empty = (
    <Card>
      {customer ? (
        <Empty title={t.topups.nothingFound} />
      ) : (
        <Empty title={tab === "list" ? t.topups.empty : t.topups.noAddresses} text={t.topups.emptyText}>
          {newButton("a-btn primary")}
        </Empty>
      )}
    </Card>
  );

  return (
    <Page
      title={t.nav.topups}
      how={t.topups.how}
      actions={newButton("a-btn primary")}
      tabs={
        <div className="a-tabs-line" role="tablist">
          {(["list", "addresses"] as const).map((id) => (
            <button key={id} type="button" role="tab" aria-selected={tab === id} onClick={() => setQuery({ tab: id === "list" ? "" : id })}>
              {id === "list" ? t.topups.tabList : t.topups.tabAddresses}
            </button>
          ))}
        </div>
      }
    >
      <form
        className="a-filters"
        onSubmit={(e) => {
          e.preventDefault();
          search();
        }}
      >
        <input className="a-input a-mono a-search" placeholder={t.topups.search} aria-label={t.topups.search} value={input} onChange={(e) => setInput(e.target.value)} onBlur={() => input.trim() !== customer && search()} />
        {customer && (
          <button
            type="button"
            className="a-btn quiet"
            onClick={() => {
              setInput("");
              setQuery({ customer: "" });
            }}
          >
            {t.inv.reset}
          </button>
        )}
      </form>
      {tab === "list" ? <TopupList customer={customer} empty={empty} /> : <AddressList key={version} customer={customer} empty={empty} />}
      <NewAddressModal open={creating} onClose={() => setCreating(false)} onCreated={() => setVersion((v) => v + 1)} />
    </Page>
  );
}

function TopupList({ customer, empty }: { customer: string; empty: ReactNode }) {
  const { t, lang } = useI18n();
  const s = useSession();
  const rules = useLoad(() => api.rules(), []);
  const cloud = useCloud();
  const list = usePages((before) => api.deposits({ customer_id: customer, before }), [customer]);
  return (
    <Async load={list}>
      {(rows) =>
        rows.length ? (
          <>
            <Card className="is-flush">
              <div className="a-table a-topup-table" role="table">
                <div className="a-tr a-th" role="row">
                  <span>{t.col.time}</span>
                  <span>{t.topups.customer}</span>
                  <span className="r">{t.topups.value}</span>
                  <span className="r">{t.topups.credited}</span>
                  <span>{t.col.tx}</span>
                  <span>{t.col.status}</span>
                </div>
                {rows.map((p) => {
                  const url = p.testnet === s.testnet ? txUrl(s.networks?.explorer_tx[p.network], p.tx_hash) : null;
                  return (
                    <div key={p.payment_id} className="a-tr" role="row">
                      <span className="a-time a-sec">{dt(p.seen_at, lang)}</span>
                      <span className="a-mono" title={p.customer_id}>
                        <span className="a-ellipsis">{p.customer_id}</span>
                      </span>
                      <span className="r">
                        <span className="a-num">{coin(p.amount)}</span>
                        <span className="a-unit">
                          <NetLabel id={p.network}>{p.network.startsWith("usdt") ? null : assetOf(p.network)}</NetLabel>
                        </span>
                      </span>
                      <span className="r a-num">{p.credited ? usd(p.credited) : "—"}</span>
                      <span className="a-mono">{url ? <ExtLink href={url}>{shortHash(p.tx_hash)}</ExtLink> : shortHash(p.tx_hash)}</span>
                      <span>
                        <Badge tone={TONE[p.status]}>{t.topups.status[p.status]}</Badge>
                        <OtherMode testnet={p.testnet} />
                      </span>
                    </div>
                  );
                })}
              </div>
            </Card>
            <TableFoot list={list} />
            {rules.data?.rules.clientPaysNetworkFee && (!cloud || rules.data.rules.enabledNetworks.includes("usdt_trc20")) && <p className="a-hint">{t.topups.feeNote}</p>}
          </>
        ) : (
          empty
        )
      }
    </Async>
  );
}

function AddressList({ customer, empty }: { customer: string; empty: ReactNode }) {
  const t = useT();
  const list = usePages((before) => api.depositAddresses({ customer_id: customer, before }), [customer]);
  return (
    <Async load={list}>
      {(rows) =>
        rows.length ? (
          <>
            <Card className="is-flush">
              <div className="a-table a-addr-table" role="table">
                <div className="a-tr a-th" role="row">
                  <span>{t.topups.customer}</span>
                  <span>{t.col.network}</span>
                  <span>{t.col.address}</span>
                  <span />
                </div>
                {rows.map((a) => (
                  <div key={a.id} className="a-tr" role="row">
                    <span className="a-mono" title={a.customer_id}>
                      <span className="a-ellipsis">{a.customer_id}</span>
                    </span>
                    <span className="a-sec">
                      <NetLabel id={a.network} />
                      <OtherMode testnet={a.testnet} />
                    </span>
                    <span>
                      <Addr value={a.address} short />
                    </span>
                    <span>
                      <CopyButton text={a.address} className="a-btn xs" />
                      <ExtLink href={a.url}>{t.topups.page}</ExtLink>
                    </span>
                  </div>
                ))}
              </div>
            </Card>
            <TableFoot list={list} />
          </>
        ) : (
          empty
        )
      }
    </Async>
  );
}

function NewAddressModal({ open, onClose, onCreated }: { open: boolean; onClose: () => void; onCreated: () => void }) {
  const t = useT();
  const s = useSession();
  const networks = s.networks?.enabled ?? [];
  const [customer, setCustomer] = useState("");
  const [network, setNetwork] = useState<NetworkId | null>(null);
  const [made, setMade] = useState<DepositAddress | null>(null);
  const act = useAction();
  useEffect(() => {
    if (!open) return;
    setCustomer("");
    setNetwork(null);
    setMade(null);
    act.setError(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  const chosen = network ?? networks[0];

  if (made) {
    return (
      <Modal open={open} onClose={onClose} title={t.topups.readyTitle(made.customer_id)}>
        <div className="a-stack">
          <div className="a-qr-row">
            <QrCode value={made.address} size={120} label={made.address} />
            <div className="a-stack-sm">
              <span className="a-strong">
                <NetLabel id={made.network} />
              </span>
              <Addr value={made.address} />
              <span>
                <CopyButton text={made.address} />
              </span>
            </div>
          </div>
          <div className="a-stack-sm">
            <span className="a-label">{t.topups.page}</span>
            <div className="a-linkbox">
              <span className="a-mono a-linkbox-url">{made.url.replace(/^https?:\/\//, "")}</span>
              <CopyButton text={made.url} />
            </div>
            <span className="a-hint">{t.topups.pageHint}</span>
          </div>
          <div className="a-row a-end">
            <button type="button" className="a-btn primary" onClick={onClose}>
              {t.done}
            </button>
          </div>
        </div>
      </Modal>
    );
  }
  return (
    <Modal open={open} onClose={onClose} title={t.topups.newAddress}>
      <form
        className="a-stack"
        onSubmit={async (e) => {
          e.preventDefault();
          if (!chosen) return;
          const a = await act.run(() => api.createDeposit({ customer_id: customer.trim(), network: chosen }));
          if (a) (setMade(a), onCreated());
        }}
      >
        <Field label={t.topups.customer} hint={t.topups.customerHint}>
          <input className="a-input a-mono" maxLength={128} placeholder="user-1042" value={customer} onChange={(e) => setCustomer(e.target.value)} autoFocus />
        </Field>
        <Field label={t.col.network}>
          <select className="a-input a-select" value={chosen ?? ""} onChange={(e) => setNetwork(e.target.value as NetworkId)}>
            {networks.map((n) => (
              <option key={n} value={n}>
                {coinOf(n)}
              </option>
            ))}
          </select>
        </Field>
        <FormError error={act.error} />
        <div className="a-row a-end">
          <button type="button" className="a-btn" onClick={onClose}>
            {t.cancel}
          </button>
          <button type="submit" className="a-btn primary" disabled={act.busy || !customer.trim() || !chosen}>
            {act.busy && <Spinner />}
            {t.topups.newAddress}
          </button>
        </div>
      </form>
    </Modal>
  );
}
