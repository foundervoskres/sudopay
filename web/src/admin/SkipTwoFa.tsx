import { useState } from "react";
import { api } from "./api";
import { Link } from "./router";
import { useSession } from "./session";
import { FormError, Modal, Spinner, useAction, useT } from "./ui";

/** "Not needed" next to "Turn on", with "Without 2FA for sure?" behind it: the checklist and the banner stop asking. */
export function SkipTwoFa({ className }: { className: string }) {
  const t = useT();
  const s = useSession();
  const act = useAction();
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);
  return (
    <>
      <button type="button" className={className} onClick={() => setOpen(true)}>
        {t.ck.skip}
      </button>
      {open && (
        <Modal open onClose={close} title={t.ck.skipTitle}>
          <div className="a-stack">
            <p className="a-text">{t.ck.skipText}</p>
            <p className="a-hint">{t.ck.skipLater}</p>
            <FormError error={act.error} />
            <div className="a-row a-end">
              <button
                type="button"
                className="a-btn"
                disabled={act.busy}
                onClick={async () => {
                  if (!(await act.run(() => api.twoFaSkip()))) return;
                  close();
                  s.refresh();
                }}
              >
                {act.busy && <Spinner />}
                {t.ck.skipGo}
              </button>
              <Link to="/admin/settings/access#twofa" className="a-btn primary" onClick={close}>
                {t.ck.skipEnable}
              </Link>
            </div>
          </div>
        </Modal>
      )}
    </>
  );
}
