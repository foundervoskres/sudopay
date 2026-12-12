import { useEffect, useState } from "react";
import { api, type PayLink } from "../api";
import { toCents, usd } from "../fmt";
import { Page } from "../Shell";
import { Async, Card, CopyButton, Empty, ErrorState, ExtLink, Field, FormError, How, Modal, QrCode, Segmented, Spinner, Switch, useAction, useLoad, useT } from "../ui";

const bare = (url: string) => url.replace(/^https?:\/\//, "");

/** Payment links: a page the merchant shares; each customer gets their own invoice. */
export function LinksPage() {
  const t = useT();
  const load = useLoad(() => api.links(), []);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const toggle = async (l: PayLink, active: boolean) => {
    setError(null);
    await api.setLinkActive(l.id, active).catch(setError);
    await load.reload();
  };
  const newButton = (cls: string) => (
    <button type="button" className={cls} onClick={() => setCreating(true)}>
      {t.links.new}
    </button>
  );

  return (
    <Page title={t.nav.links} actions={newButton("a-btn")}>
      <How>{t.links.how}</How>
      {!!error && <ErrorState error={error} />}
      <Async load={load}>
        {({ data }) =>
          data.length ? (
            <Card className="is-flush">
              <div className="a-table a-link-table" role="table">
                <div className="a-tr a-th" role="row">
                  <span>{t.links.what}</span>
                  <span className="r">{t.col.amount}</span>
                  <span>{t.links.link}</span>
                  <span className="r">{t.links.paid}</span>
                  <span />
                </div>
                {data.map((l) => (
                  <div key={l.id} className={`a-tr${l.active ? "" : " is-off"}`} role="row">
                    <span title={l.title}>
                      <span className="a-ellipsis">{l.title}</span>
                    </span>
                    <span className="r">{l.amount ? <span className="a-num">{usd(l.amount)}</span> : <span className="a-sec">{t.links.anyAmount}</span>}</span>
                    <span>
                      <a className="a-link a-mono a-ellipsis" href={l.url} target="_blank" rel="noopener noreferrer">
                        /l/{l.slug}
                      </a>
                      <CopyButton text={l.url} className="a-btn xs" />
                    </span>
                    <span className="r a-num">{t.links.paidLine(l.paid_count, usd(l.paid_total))}</span>
                    <span>
                      <Switch checked={l.active} onChange={(v) => void toggle(l, v)} label={`${t.links.on}: ${l.title}`} />
                    </span>
                  </div>
                ))}
              </div>
            </Card>
          ) : (
            <Card>
              <Empty title={t.links.empty} text={t.links.emptyText}>
                {newButton("a-btn primary")}
              </Empty>
            </Card>
          )
        }
      </Async>
      <CreateLinkModal open={creating} onClose={() => setCreating(false)} onCreated={() => void load.reload()} />
    </Page>
  );
}

function CreateLinkModal({ open, onClose, onCreated }: { open: boolean; onClose: () => void; onCreated: () => void }) {
  const t = useT();
  const [title, setTitle] = useState("");
  const [kind, setKind] = useState<"fixed" | "custom">("fixed");
  const [amount, setAmount] = useState("");
  const [slug, setSlug] = useState("");
  const [successUrl, setSuccessUrl] = useState("");
  const [touched, setTouched] = useState(false);
  const [created, setCreated] = useState<PayLink | null>(null);
  const act = useAction();

  useEffect(() => {
    if (!open) return;
    setTitle("");
    setKind("fixed");
    setAmount("");
    setSlug("");
    setSuccessUrl("");
    setTouched(false);
    setCreated(null);
    act.setError(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const cents = toCents(amount);
  const badAmount = kind === "fixed" && !cents;
  const badSlug = slug !== "" && !/^[a-z0-9-]{3,40}$/.test(slug);

  const submit = async () => {
    setTouched(true);
    if (!title.trim() || badAmount || badSlug) return;
    const l = await act.run(() =>
      api.createLink({
        title: title.trim(),
        amount: kind === "fixed" ? (cents! / 100).toFixed(2) : undefined,
        slug: slug || undefined,
        success_url: successUrl.trim() || undefined,
      }),
    );
    if (!l) return;
    setCreated(l);
    onCreated();
  };

  if (created) {
    return (
      <Modal open={open} onClose={onClose} title={t.links.createdTitle}>
        <div className="a-stack">
          <div className="a-linkbox">
            <span className="a-mono a-linkbox-url">{bare(created.url)}</span>
            <CopyButton text={created.url} className="a-btn sm primary" />
          </div>
          <div className="a-qr-row">
            <QrCode value={created.url} size={120} label={t.newInvoice.qrAlt} />
            <ExtLink href={created.url}>{t.open}</ExtLink>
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
    <Modal open={open} onClose={onClose} title={t.links.new}>
      <form
        className="a-stack"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <Field label={t.links.what} hint={t.links.whatHint}>
          <input className="a-input" maxLength={200} placeholder={t.links.whatPlaceholder} value={title} onChange={(e) => setTitle(e.target.value)} aria-invalid={touched && !title.trim()} autoFocus />
        </Field>
        <div className="a-field">
          <span className="a-label">{t.links.amountKind}</span>
          <Segmented
            label={t.links.amountKind}
            value={kind}
            onChange={setKind}
            options={[
              { value: "fixed", label: t.links.fixed },
              { value: "custom", label: t.links.custom },
            ]}
          />
          {kind === "custom" && <span className="a-hint">{t.links.customHint}</span>}
        </div>
        {kind === "fixed" && (
          <Field label={t.links.amount} error={touched && badAmount ? t.newInvoice.amountInvalid : null}>
            <input className="a-input a-mono" inputMode="decimal" placeholder="49.00" value={amount} onChange={(e) => setAmount(e.target.value)} />
          </Field>
        )}
        <Field label={t.links.slug} aside={t.optional} hint={t.links.slugHint} error={badSlug ? t.links.slugInvalid : null}>
          <input className="a-input a-mono" maxLength={40} placeholder="consultation" value={slug} onChange={(e) => setSlug(e.target.value.trim().toLowerCase())} />
        </Field>
        <Field label={t.links.successUrl} aside={t.optional} hint={t.links.successUrlHint}>
          <input className="a-input a-mono" inputMode="url" placeholder="https://" value={successUrl} onChange={(e) => setSuccessUrl(e.target.value)} />
        </Field>
        <FormError error={act.error} />
        <div className="a-row a-end">
          <button type="button" className="a-btn" onClick={onClose}>
            {t.cancel}
          </button>
          <button type="submit" className="a-btn primary" disabled={act.busy || !title.trim()}>
            {act.busy && <Spinner />}
            {t.links.create}
          </button>
        </div>
      </form>
    </Modal>
  );
}
