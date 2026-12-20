import { useEffect, useRef } from "react";
import { Link, type Loc } from "../router";
import { Page } from "../Shell";
import { useT } from "../ui";
import { ShopSettings } from "./Shop";
import { RulesSettings } from "./Rules";
import { TelegramSettings } from "./Telegram";
import { AccessSettings } from "./Access";
import { BackupSettings } from "./Backup";
import { useScrollToHash } from "./parts";

const SECTIONS = ["shop", "rules", "telegram", "access", "backup"] as const;
type Section = (typeof SECTIONS)[number];

export function SettingsPage({ section, loc }: { section: string; loc: Loc }) {
  const t = useT();
  const cur: Section = (SECTIONS as readonly string[]).includes(section) ? (section as Section) : "shop";
  const how: Record<Section, string> = {
    shop: t.shop.how,
    rules: t.rules.how,
    telegram: t.tg.how,
    access: t.access.how,
    backup: t.backup.how,
  };

  // On a phone the tabs scroll sideways: keep the open one in sight.
  const tabs = useRef<HTMLElement>(null);
  useEffect(() => {
    const center = () => {
      const nav = tabs.current;
      const on = nav?.querySelector<HTMLElement>(".is-active");
      if (nav && on) nav.scrollLeft = on.offsetLeft - nav.offsetLeft - (nav.clientWidth - on.offsetWidth) / 2;
    };
    center();
    void document.fonts.ready.then(center); // the web font makes the tabs wider
  }, [cur]);

  useScrollToHash(loc.hash, cur);

  return (
    <Page
      title={t.nav.settings}
      how={how[cur]}
      tabs={
        <nav ref={tabs} className="a-tabs-line a-set-tabs" aria-label={t.nav.settings}>
          {SECTIONS.map((s) => (
            <Link key={s} to={`/admin/settings/${s}`} className={s === cur ? "is-active" : ""} aria-current={s === cur ? "page" : undefined}>
              {t.settings[s]}
            </Link>
          ))}
        </nav>
      }
    >
      <div className="a-settings-body">
        {cur === "shop" && <ShopSettings />}
        {cur === "rules" && <RulesSettings />}
        {cur === "telegram" && <TelegramSettings />}
        {cur === "access" && <AccessSettings />}
        {cur === "backup" && <BackupSettings />}
      </div>
    </Page>
  );
}
