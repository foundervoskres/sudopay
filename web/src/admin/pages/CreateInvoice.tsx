import { useEffect, useState } from "react";
import { api, type Invoice } from "../api";
import { usd, toCents } from "../fmt";
import { navigate } from "../router";
import { useSession } from "../session";
import { CopyButton, Field, FormError, Modal, QrCode, Segmented, Spinner, useAction, useT } from "../ui";

const TTL = { "30m": 1800, "1h": 3600, "24h": 86400 } as const;
type Ttl = keyof typeof TTL;

/** "New invoice" → "Invoice created": the main flow for merchants without an integration. */
export function CreateInvoiceModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const t = useT();
  const s = useSession();
  const [amount, setAmount] = useState("");
  const [description, setDescription] = useState("");
  const [order, setOrder] = useState("");
  const [ttl, setTtl] = useState<Ttl>("30m");
  const [created, setCreated] = useState<Invoice | null>(null);
  const [touched, setTouched] = useState(false);
  const act = useAction();

  useEffect(() => {
    if (!open) return;
    setAmount("");
    setDescription("");
    setOrder("");
    setTtl("30m");
    setCreated(null);
    setTouched(false);
    act.setError(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const amountCents = toCents(amount);
  const amountError = touched && (amountCents === null || amountCents <= 0) ? t.newInvoice.amountInvalid : null;

  const submit = async () => {
    setTouched(true);
    if (amountCents === null || amountCents <= 0) return;
    const inv = await act.run(() =>
      api.createInvoice({
        amount: (amountCents / 100).toFixed(2),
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

  if (created) {
    return (
      <Modal open={open} onClose={onClose} title={t.newInvoice.createdTitle(usd(created.amount))}>
        <div className="a-stack">
          <p className="a-text">{t.newInvoice.sendLink}</p>
          <div className="a-linkbox">
            <span className="a-mono a-linkbox-url">{created.checkout_url.replace(/^https?:\/\//, "")}</span>
            <CopyButton text={created.checkout_url} className="a-btn sm primary" />
          </div>
          <div className="a-qr-row">
            <QrCode value={created.checkout_url} size={120} label={t.newInvoice.qrAlt} />
            <p className="a-muted">{t.newInvoice.qrHint}</p>
          </div>
          <p className="a-muted">{t.newInvoice.whenPaid}</p>
          <div className="a-row a-end">
            <button
              type="button"
              className="a-btn"
              onClick={() => {
                onClose();
                navigate(`/admin/invoices/${created.id}`);
              }}
            >
              {t.newInvoice.openInvoice}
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
        <Field label={t.newInvoice.amount} error={amountError}>
          <input
            className="a-input a-mono"
            inputMode="decimal"
            placeholder="49.00"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            onBlur={() => setTouched(true)}
            autoFocus
            aria-invalid={!!amountError}
          />
        </Field>
        <Field label={t.newInvoice.description} hint={t.newInvoice.descriptionHint}>
          <input className="a-input" maxLength={500} placeholder={t.newInvoice.descriptionPlaceholder} value={description} onChange={(e) => setDescription(e.target.value)} />
        </Field>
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
