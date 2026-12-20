import { day } from "../fmt";
import { Page } from "../Shell";
import { useSession } from "../session";
import { Badge, Card, ExtLink, Loading, useI18n, type Tone } from "../ui";
import { daysLeft, payUrl, useCloud } from "../hosting";

/** Only in a hosted shop: until when it is paid, what it costs, where to pay. */
export function SubscriptionPage() {
  const { t, lang } = useI18n();
  const cloud = useCloud();
  const { overview: o } = useSession();
  if (!o || !cloud)
    return (
      <Page title={t.nav.subscription}>
        <Loading />
      </Page>
    );
  const c = t.cloud;
  const { paused, pay_before, subscription: s } = o;
  const until = s?.paid_until ?? null;
  const left = until ? daysLeft(until) : 0;

  const [tone, tag]: [Tone, string] = paused ? ["amber", c.tagPaused] : pay_before ? ["amber", c.tagDue] : s?.free === false ? ["green", c.tagPaid] : ["green", c.tagFree];
  const title = !until ? c.notStarted : left <= 0 ? c.ended(day(until, lang)) : (s!.free ? c.freeUntil : c.paidUntil)(day(until, lang));
  const price = s && (left > 0 || !until ? c.price : c.priceNow)(s.month, s.year);
  const text = [!until && c.notStartedText, left > 0 && c.daysLeft(left), paused ? c.pausedText : pay_before && c.pauseOn(day(pay_before, lang)), price].filter(Boolean).join(" ");

  return (
    <Page title={t.nav.subscription} how={c.how}>
      <Card title={title} aside={<Badge tone={tone}>{tag}</Badge>}>
        <div className="a-stack">
          <p className="a-sec">{text}</p>
          {until && (
            <div className="a-row">
              <ExtLink href={payUrl(cloud)} className="a-btn primary">
                {c.pay}
              </ExtLink>
            </div>
          )}
          {left > 0 && <p className="a-hint">{c.early}</p>}
        </div>
      </Card>
    </Page>
  );
}
