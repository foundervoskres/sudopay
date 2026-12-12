import { useEffect, useRef } from "react";
import { Link, type Loc } from "../router";
import { IcLogout } from "../icons";
import { logout, Page } from "../Shell";
import { useT } from "../ui";
import { ShopSettings } from "./Shop";
import { WalletSettings } from "./Wallet";
import { NetworksSettings } from "./Networks";
import { RulesSettings } from "./Rules";
import { TelegramSettings } from "./Telegram";
import { ApiSettings } from "./Api";
import { AccessSettings } from "./Access";
import { BackupSettings } from "./Backup";

const SECTIONS = ["shop", "wallet", "networks", "rules", "telegram", "api", "access", "backup"] as const;
type Section = (typeof SECTIONS)[number];

export function SettingsPage({ section, loc }: { section: string; loc: Loc }) {
  const t = useT();
  const cur: Section = (SECTIONS as readonly string[]).includes(section) ? (section as Section) : "shop";
  const label: Record<Section, string> = {
    shop: t.settings.shop,
    wallet: t.settings.wallet,
    networks: t.settings.networks,
    rules: t.settings.rules,
    telegram: t.settings.telegram,
    api: t.settings.api,
    access: t.settings.access,
    backup: t.settings.backup,
  };
  const how: Record<Section, string> = {
    shop: t.shop.how,
    wallet: t.wallet.how,
    networks: t.nets.how,
    rules: t.rules.how,
    telegram: t.tg.how,
    api: t.apiS.how,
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

  // "#words", "#twofa", "#testnet": scroll to that block once it is on the page.
  useEffect(() => {
    if (!loc.hash) return;
    let tries = 0;
    const id = setInterval(() => {
      const el = document.getElementById(loc.hash);
      if (el || ++tries > 50) {
        clearInterval(id);
        el?.scrollIntoView({ behavior: "smooth", block: "start" });
      }
    }, 100);
    return () => clearInterval(id);
  }, [loc.hash, cur]);

  return (
    <Page
      title={t.nav.settings}
      how={how[cur]}
      tabs={
        <nav ref={tabs} className="a-tabs-line" aria-label={t.nav.settings}>
          {SECTIONS.map((s) => (
            <Link key={s} to={`/admin/settings/${s}`} className={s === cur ? "is-active" : ""} aria-current={s === cur ? "page" : undefined}>
              {label[s]}
            </Link>
          ))}
          <button type="button" className="a-tabs-end" onClick={() => void logout()}>
            <IcLogout /> {t.logout}
          </button>
        </nav>
      }
    >
      <div className="a-settings-body">
        {cur === "shop" && <ShopSettings />}
        {cur === "wallet" && <WalletSettings />}
        {cur === "networks" && <NetworksSettings />}
        {cur === "rules" && <RulesSettings />}
        {cur === "telegram" && <TelegramSettings />}
        {cur === "api" && <ApiSettings />}
        {cur === "access" && <AccessSettings />}
        {cur === "backup" && <BackupSettings />}
      </div>
    </Page>
  );
}
