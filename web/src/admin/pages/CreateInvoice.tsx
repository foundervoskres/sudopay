import { useEffect, useState } from "react";
import { api, type Invoice, type PayLink } from "../api";
import { priceOf, sum, toCents, usd } from "../fmt";
import { navigate } from "../router";
import { useSession } from "../session";
import { CopyButton, Field, FormError, Modal, QrCode, Segmented, Spinner, useAction, useI18n, useT } from "../ui";

const TTL = { "30m": 1800, "1h": 3600, "24h": 86400 } as const;
type Ttl = keyof typeof TTL;
/** The currency of the last invoice: most shops price everything in one. */
const CURRENCY_KEY = "sudopay.currency";

/**
 * "New invoice" → "Invoice created": the main flow for merchants without an integration.
 * A reusable one is a page at /l/<slug> (`links` in the API): everyone who pays there gets their own invoice.
 */
export function CreateInvoiceModal({ open, reusable, onClose }: { open: boolean; reusable: boolean; onClose: () => void }) {
  const t = useT();
  const s = useSession();
  const { lang } = useI18n();
  const [times, setTimes] = useState<"once" | "many">("once");
  const [amount, setAmount] = useState("");
  const [rates, setRates] = useState<{ currency: string; usd_rate: string }[]>([{ currency: "USD", usd_rate: "1" }]);
  const [wanted, setWanted] = useState(() => localStorage.getItem(CURRENCY_KEY) ?? "USD");
  const [description, setDescription] = useState("");
  const [order, setOrder] = useState("");
  const [ttl, setTtl] = useState<Ttl>("30m");
  const [slug, setSlug] = useState("");
  const [successUrl, setSuccessUrl] = useState("");
  const [created, setCreated] = useState<Invoice | null>(null);
  const [createdMany, setCreatedMany] = useState<PayLink | null>(null);
  const [touched, setTouched] = useState(false);
  const act = useAction();

  useEffect(() => {
    if (!open) return;
    setTimes(reusable ? "many" : "once");
    setAmount("");
    setDescription("");
    setOrder("");
    setTtl("30m");
    setSlug("");
    setSuccessUrl("");
    setCreated(null);
    setCreatedMany(null);
    setTouched(false);
    act.setError(null);
    api.currencies().then(
      (r) => setRates(r.data),
      () => undefined, // USD always works
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // A currency without a rate today is not offered.
  const { currency, usd_rate } = rates.find((r) => r.currency === wanted) ?? rates[0]!;
  const names = new Intl.DisplayNames([lang], { type: "currency" });
  const amountCents = toCents(amount);
  const many = times === "many";
  // A reusable invoice without an amount lets the customer type it.
  const amountOk = (amountCents !== null && amountCents > 0) || (many && !amount.trim());
  const amountError = touched && !amountOk ? t.newInvoice.amountInvalid : null;
  const inUsd = currency !== "USD" && amountCents ? usd(((amountCents / 100) * Number(usd_rate)).toFixed(2)) : null;
  const amountHint = inUsd ? (many ? t.newInvoice.rateEach(inUsd) : t.newInvoice.rateNow(inUsd)) : many ? t.reusable.amountHint : undefined;
  const slugOk = !slug || /^[a-z0-9-]{3,40}$/.test(slug);

  const submitMany = async () => {
    if (!description.trim() || !slugOk) return;
    const l = await act.run(() =>
      api.createLink({
        title: description.trim(),
        amount: amountCents ? (amountCents / 100).toFixed(2) : undefined,
        currency,
        slug: slug || undefined,
        success_url: successUrl.trim() || undefined,
      }),
    );
    if (l) {
      setCreatedMany(l);
      window.dispatchEvent(new Event("sudopay:invoices-changed"));
    }
  };

  const submit = async () => {
    setTouched(true);
    if (!amountOk) return;
    if (many) return submitMany();
    if (amountCents === null) return;
    const inv = await act.run(() =>
      api.createInvoice({
        amount: (amountCents / 100).toFixed(2),
        currency,
        description: description.trim() || undefined,
        order_id: order.trim() || undefined,
        expires_in: TTL[ttl],
      }),
    );
    if (inv) {
      setCreated(inv);
      s.refresh();
      window.dispatchEvent(new Event("sudopay:invoices-changed"));
    }
  };

  const done = created ?? createdMany;
  if (done) {
    const shown = created ? priceOf(created) : createdMany!.amount && sum(createdMany!.amount, createdMany!.currency);
    const url = created ? created.checkout_url : createdMany!.url;
    return (
      <Modal open={open} onClose={onClose} title={t.newInvoice.createdTitle(shown || t.reusable.anyAmount)}>
        <div className="a-stack">
          <p className="a-text">{created ? t.newInvoice.sendLink : t.reusable.sendLink}</p>
          <div className="a-linkbox">
            <span className="a-mono a-linkbox-url">{url.replace(/^https?:\/\//, "")}</span>
            <CopyButton text={url} className="a-btn sm primary" />
          </div>
          <div className="a-qr-row">
            <QrCode value={url} size={120} label={t.newInvoice.qrAlt} />
            <p className="a-muted">{created ? t.newInvoice.qrHint : t.reusable.qrHint}</p>
          </div>
          <p className="a-muted">{created ? t.newInvoice.whenPaid : t.reusable.whenPaid}</p>
          <div className="a-row a-end">
            <button
              type="button"
              className="a-btn"
              onClick={() => {
                onClose();
                navigate(created ? `/admin/invoices/${created.id}` : "/admin/invoices?tab=reusable");
              }}
            >
              {created ? t.newInvoice.openInvoice : t.reusable.openList}
            </button>
            <button type="button" className="a-btn primary" onClick={onClose}>
              {t.done}
            </button>
          </div>
        </div>
      </Modal>
    );
  }

  return (
    <Modal open={open} onClose={onClose} title={t.newInvoice.title}>
      <form
        className="a-stack"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <div className="a-field">
          <span className="a-label">{t.newInvoice.times}</span>
          <Segmented
            label={t.newInvoice.times}
            value={times}
            onChange={setTimes}
            options={[
              { value: "once", label: t.newInvoice.once },
              { value: "many", label: t.newInvoice.many },
            ]}
          />
          <span className="a-hint">{many ? t.newInvoice.manyHint : t.newInvoice.onceHint}</span>
        </div>
        <Field label={t.newInvoice.amount} error={amountError} hint={amountHint}>
          <div className="a-row a-sum-row">
          <input
            className="a-input a-mono"
            inputMode="decimal"
            placeholder="49.00"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            autoFocus
            aria-invalid={!!amountError}
          />
          <select
            className="a-select"
            aria-label={t.newInvoice.currency}
            value={currency}
            onChange={(e) => {
              setWanted(e.target.value);
              localStorage.setItem(CURRENCY_KEY, e.target.value);
            }}
          >
            {rates.map((r) => (
              <option key={r.currency} value={r.currency}>
                {r.currency} — {names.of(r.currency)}
              </option>
            ))}
          </select>
          </div>
        </Field>
        <Field label={t.newInvoice.description} hint={t.newInvoice.descriptionHint} error={many && touched && !description.trim() ? t.reusable.titleNeeded : null}>
          <input
            className="a-input"
            maxLength={many ? 200 : 500}
            placeholder={many ? t.reusable.titlePlaceholder : t.newInvoice.descriptionPlaceholder}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
          />
        </Field>
        {many ? (
          <>
            <Field label={t.reusable.slug} aside={t.optional} hint={t.reusable.slugHint} error={slugOk ? null : t.reusable.slugInvalid}>
              <input className="a-input a-mono" maxLength={40} placeholder="consultation" value={slug} onChange={(e) => setSlug(e.target.value.trim().toLowerCase())} />
            </Field>
            <Field label={t.reusable.successUrl} aside={t.optional} hint={t.reusable.successUrlHint}>
              <input className="a-input a-mono" inputMode="url" placeholder="https://" value={successUrl} onChange={(e) => setSuccessUrl(e.target.value)} />
            </Field>
          </>
        ) : (
          <>
            <Field label={t.newInvoice.order} aside={t.optional}>
              <input className="a-input a-mono" maxLength={128} value={order} onChange={(e) => setOrder(e.target.value)} />
            </Field>
            <div className="a-field">
              <span className="a-label">{t.newInvoice.ttl}</span>
              <Segmented
                label={t.newInvoice.ttl}
                value={ttl}
                onChange={setTtl}
                options={[
                  { value: "30m", label: t.newInvoice.ttl30m },
                  { value: "1h", label: t.newInvoice.ttl1h },
                  { value: "24h", label: t.newInvoice.ttl24h },
                ]}
              />
            </div>
          </>
        )}
        <FormError error={act.error} />
        <div className="a-row a-end">
          <button type="button" className="a-btn" onClick={onClose}>
            {t.cancel}
          </button>
          <button type="submit" className="a-btn primary" disabled={act.busy}>
            {act.busy && <Spinner />}
            {t.createInvoice}
          </button>
        </div>
      </form>
    </Modal>
  );
}
