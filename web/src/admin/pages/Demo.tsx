import { api } from "../api";
import { IcCheck } from "../icons";
import { navigate } from "../router";
import { FormError, Spinner, useAction, useI18n } from "../ui";
import { GITHUB, makers, SITE } from "../../Logo";
import { NetIcon } from "../../NetIcon";
import { AuthFrame } from "./AuthFrame";

/** The live demo opens with this instead of the password form: pay as a customer or look around as the owner. What SudoPay is, sudopay.app tells. */
export function Demo({ target }: { target: string }) {
  const { t, lang } = useI18n();
  const d = t.demo;
  const act = useAction();
  return (
    <AuthFrame size="demo">
      <h1>{d.title}</h1>
      <p className="a-demo-sub">{d.sub}</p>

      <div className="a-demo-doors">
        <section className="a-demo-door">
          <CheckoutSketch />
          <h2>{d.payTitle}</h2>
          <p>{d.payText}</p>
          <a className="a-btn a-demo-go" href={`/demo/pay?lang=${lang}`}>
            {d.payGo}
          </a>
        </section>
        <section className="a-demo-door">
          <AdminSketch />
          <h2>{d.ownTitle}</h2>
          <p>{d.ownText}</p>
          <FormError error={act.error} />
          <button
            type="button"
            className="a-btn primary a-demo-go"
            disabled={act.busy}
            onClick={async () => {
              if (await act.run(() => api.demoLogin())) navigate(target, { replace: true });
            }}
          >
            {act.busy && <Spinner />}
            {d.ownGo}
          </button>
        </section>
      </div>

      <p className="a-demo-foot">
        <a href={`${SITE}/?lang=${lang}`}>{d.open}</a>
        <a href={`${GITHUB}#install`} target="_blank" rel="noopener noreferrer">
          {d.install}
        </a>
        <a href={makers(lang)} target="_blank" rel="noopener noreferrer">
          {t.madeBy} MOWAY
        </a>
      </p>
    </AuthFrame>
  );
}

/** Small drawings of the two sides. Decorative: the text under them says the same. */
function CheckoutSketch() {
  const { t } = useI18n();
  return (
    <div className="a-demo-sketch" aria-hidden="true">
      <div className="a-demo-paper">
        <span className="a-demo-k">{t.demo.toPay}</span>
        <span className="a-demo-sum">
          149<i>.00 USD</i>
        </span>
        <span className="a-demo-coin">
          <NetIcon id="usdt_trc20" size={22} />
          USDT <i>TRON</i>
          <b>
            <IcCheck />
          </b>
        </span>
        <span className="a-demo-coin">
          <NetIcon id="usdt_bep20" size={22} />
          USDT <i>BSC</i>
        </span>
      </div>
    </div>
  );
}

function AdminSketch() {
  const { t } = useI18n();
  return (
    <div className="a-demo-sketch" aria-hidden="true">
      <div className="a-demo-paper">
        <span className="a-demo-k">{t.demo.received}</span>
        <span className="a-demo-sum">
          $3 747<i>.66</i>
        </span>
        <svg viewBox="0 0 240 72" preserveAspectRatio="none">
          <path className="area" d="M0 64 L40 61 L80 52 L120 46 L160 32 L200 22 L240 4 V72 H0Z" />
          <path className="line" d="M0 64 L40 61 L80 52 L120 46 L160 32 L200 22 L240 4" vectorEffect="non-scaling-stroke" />
        </svg>
      </div>
    </div>
  );
}
