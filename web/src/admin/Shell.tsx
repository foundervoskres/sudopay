import { useCallback, useEffect, useState, type ReactNode } from "react";
import { GITHUB, Logo, makers, Mark } from "../Logo";
import { Splash } from "../Splash";
import { api, type Networks, type Overview } from "./api";
import { getTheme, setTheme, type Theme } from "./theme";
import { Link, match, navigate, type Loc } from "./router";
import { SessionContext, useSession } from "./session";
import { SkipTwoFa } from "./SkipTwoFa";
import { ExtLink, Modal, Segmented, useI18n, useT } from "./ui";
import { dt } from "./fmt";
import { useCloud } from "./hosting";
import { IcAuto, IcBack, IcHealth, IcInvoices, IcMoon, IcMore, IcOverview, IcPlus, IcSettings, IcSun, IcTopups, IcWallet, IcWarn } from "./icons";
import { CreateInvoiceModal } from "./pages/CreateInvoice";
import { OverviewPage } from "./pages/Overview";
import { InvoicesPage } from "./pages/Invoices";
import { InvoicePage } from "./pages/Invoice";
import { HealthPage } from "./pages/Health";
import { TopupsPage } from "./pages/Topups";
import { WalletPage } from "./pages/Wallet";
import { SettingsPage } from "./settings/Settings";

const REFRESH_MS = 30_000;
/** Links in old Telegram messages and bookmarks. */
const OLD_WALLET = ["/admin/settings/wallet", "/admin/settings/networks", "/admin/wallet/log"];

export function AdminShell({ loc }: { loc: Loc }) {
  const t = useT();
  const [username, setUsername] = useState<string | null>(null);
  const [overview, setOverview] = useState<Overview | null>(null);
  const [networks, setNetworks] = useState<Networks | null>(null);
  const [shopName, setShopName] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const [creating, setCreating] = useState<false | "once" | "many">(false);

  // Session check first: no session → /login, fresh install → /setup.
  useEffect(() => {
    let stop = false;
    api.me().then(
      (me) => !stop && setUsername(me.username),
      async () => {
        const setup = await api.setupNeeded().catch(() => ({ needed: false }));
        if (stop) return;
        if (setup.needed) navigate("/setup", { replace: true });
        else navigate(`/login?next=${encodeURIComponent(window.location.pathname + window.location.search)}`, { replace: true });
      },
    );
    return () => {
      stop = true;
    };
  }, []);

  const refresh = useCallback(
    () =>
      Promise.all([
        api.overview().then(setOverview, () => undefined),
        api.networks().then(setNetworks, () => undefined),
        api.shop().then((s) => setShopName(s.name?.trim() || null), () => undefined),
      ]),
    [],
  );
  useEffect(() => {
    if (!username) return;
    // Banners, menu and shop name appear together with the page, not one by one.
    void refresh().then(() => setReady(true));
    const id = setInterval(() => {
      if (document.visibilityState === "visible") api.overview().then(setOverview, () => undefined);
    }, REFRESH_MS);
    return () => clearInterval(id);
  }, [username, refresh]);

  useEffect(() => {
    if (username && OLD_WALLET.includes(loc.path)) navigate(loc.hash === "sweeps" || loc.path === "/admin/wallet/log" ? "/admin/wallet#log" : `/admin/wallet${loc.hash && `#${loc.hash}`}`, { replace: true });
  }, [loc, username]);

  useEffect(() => {
    document.title = shopName ? `${shopName} — SudoPay` : "SudoPay";
  }, [shopName]);

  if (!username || !ready) return <Splash />;

  const session = {
    username,
    overview,
    networks,
    shopName,
    twoFa: overview?.checklist.two_fa ?? false,
    testnet: overview?.testnet ?? networks?.testnet ?? false,
    refresh: () => void refresh(),
    createInvoice: (reusable = false) => setCreating(reusable ? "many" : "once"),
  };

  let page: ReactNode;
  let m: Record<string, string> | null;
  if (loc.path === "/admin") page = <OverviewPage />;
  else if (loc.path === "/admin/invoices") page = <InvoicesPage loc={loc} />;
  else if ((m = match("/admin/invoices/:id", loc.path))) page = <InvoicePage key={m.id} id={m.id!} />;
  else if (loc.path === "/admin/topups") page = <TopupsPage loc={loc} />;
  else if (loc.path === "/admin/wallet") page = <WalletPage loc={loc} />;
  else if (OLD_WALLET.includes(loc.path)) page = null;
  else if (loc.path === "/admin/health") page = <HealthPage />;
  else if (loc.path === "/admin/settings") page = <SettingsPage section="shop" loc={loc} />;
  else if ((m = match("/admin/settings/:section", loc.path))) page = <SettingsPage section={m.section!} loc={loc} />;
  else
    page = (
      <Page title={t.notFound}>
        <p className="a-muted">
          <Link to="/admin" className="a-link">
            {t.nav.overview}
          </Link>
        </p>
      </Page>
    );

  const section = loc.path.split("/")[2] ?? "";
  return (
    <SessionContext.Provider value={session}>
      <div className="a-app">
        <Sidebar section={section} />
        <div className="a-main">
          <Banners />
          {page}
        </div>
        <TabBar section={section} />
      </div>
      <CreateInvoiceModal open={creating !== false} reusable={creating === "many"} onClose={() => setCreating(false)} />
    </SessionContext.Provider>
  );
}

/** One column: title, what the page is for, its actions, tabs, then the content. */
export function Page({ title, sub, how, back, actions, tabs, children }: { title: ReactNode; sub?: ReactNode; how?: string; back?: { to: string; label: string }; actions?: ReactNode; tabs?: ReactNode; children: ReactNode }) {
  return (
    <div className="a-page">
      <header className="a-top">
        {back && (
          <Link to={back.to} className="a-back">
            <IcBack />
            {back.label}
          </Link>
        )}
        <div className="a-page-head">
          <div className="a-page-title">
            <h1 className="a-h1">{title}</h1>
            {sub && <div className="a-page-sub">{sub}</div>}
          </div>
          {actions && <div className="a-row a-page-actions">{actions}</div>}
        </div>
        {how && <p className="a-how">{how}</p>}
        {tabs}
      </header>
      {children}
    </div>
  );
}

/** "Create invoice" in the header of Overview and Invoices. On a phone it is in the bottom bar. */
export function CreateButton({ reusable }: { reusable?: boolean }) {
  const t = useT();
  const s = useSession();
  return (
    <button type="button" className="a-btn primary desk-only" onClick={() => s.createInvoice(reusable)}>
      <IcPlus />
      {t.createInvoice}
    </button>
  );
}

function NavItem({ to, icon, label, active, badge }: { to: string; icon: ReactNode; label: string; active?: boolean; badge?: number }) {
  return (
    <Link to={to} className={`a-nav-item${active ? " is-active" : ""}`} aria-current={active ? "page" : undefined}>
      {icon}
      <span className="a-nav-label">{label}</span>
      {!!badge && <span className="a-nav-badge">{badge}</span>}
    </Link>
  );
}

function needsDecision(o: { attention: { kind: string }[] } | null): number {
  return o ? o.attention.filter((a) => a.kind === "invoice_underpaid" || a.kind === "invoice_review" || a.kind === "payment_without_invoice" || a.kind === "deposit_review").length : 0;
}

function Sidebar({ section }: { section: string }) {
  const t = useT();
  const s = useSession();
  const name = s.shopName ?? "SudoPay";
  return (
    <aside className="a-side">
      <div className="a-brand">
        <span className="a-brand-logo" aria-hidden="true">
          {s.shopName ? s.shopName.charAt(0).toUpperCase() : <Mark size={18} />}
        </span>
        <span className="a-brand-text">
          <span className="a-brand-name">{name}</span>
        </span>
      </div>
      <nav className="a-nav" aria-label={t.nav.label}>
        <NavItem to="/admin" icon={<IcOverview />} label={t.nav.overview} active={section === ""} />
        <NavItem to="/admin/wallet" icon={<IcWallet />} label={t.nav.wallet} active={section === "wallet"} />
        <NavItem to="/admin/invoices" icon={<IcInvoices />} label={t.nav.invoices} active={section === "invoices"} badge={needsDecision(s.overview)} />
        <NavItem to="/admin/topups" icon={<IcTopups />} label={t.nav.topups} active={section === "topups"} />
        <span className="a-nav-gap" aria-hidden="true" />
        <NavItem to="/admin/health" icon={<IcHealth />} label={t.nav.health} active={section === "health"} />
        <NavItem to="/admin/settings" icon={<IcSettings />} label={t.nav.settings} active={section === "settings"} />
      </nav>
      <SideFooter />
    </aside>
  );
}

function SideFooter() {
  const t = useT();
  const { lang, setLang } = useI18n();
  const [theme, setThemeState] = useState<Theme>(getTheme);
  return (
    <div className="a-side-foot">
      <div className="a-side-prefs">
        <Segmented
          label={t.theme.label}
          value={theme}
          onChange={(v) => {
            setTheme(v);
            setThemeState(v);
          }}
          options={[
            { value: "system", label: <IcAuto />, hint: t.theme.system },
            { value: "light", label: <IcSun />, hint: t.theme.light },
            { value: "dark", label: <IcMoon />, hint: t.theme.dark },
          ]}
        />
        <Segmented
          label={t.langLabel}
          value={lang}
          onChange={setLang}
          options={[
            { value: "ru", label: "RU" },
            { value: "en", label: "EN" },
          ]}
        />
      </div>
      <div className="a-version">
        <Logo size={15} />
        <span>{__APP_VERSION__}</span>
        <a href={GITHUB} target="_blank" rel="noopener noreferrer">
          GitHub ↗
        </a>
      </div>
      <a className="a-made" href={makers(lang)} target="_blank" rel="noopener noreferrer">
        {t.madeBy} MOWAY ↗
      </a>
    </div>
  );
}

export async function logout() {
  await api.logout().catch(() => undefined);
  navigate("/login", { replace: true });
}

function TabBar({ section }: { section: string }) {
  const t = useT();
  const s = useSession();
  const [more, setMore] = useState(false);
  const badge = needsDecision(s.overview);
  const tab = (to: string, icon: ReactNode, label: string, active: boolean, b?: number) => (
    <Link to={to} className={`a-tab${active ? " is-active" : ""}`} aria-current={active ? "page" : undefined}>
      <span className="a-tab-ic">
        {icon}
        {!!b && <span className="a-tab-badge">{b}</span>}
      </span>
      <span>{label}</span>
    </Link>
  );
  return (
    <>
      <nav className="a-tabs" aria-label={t.nav.label}>
        {tab("/admin", <IcOverview />, t.nav.overview, section === "")}
        {tab("/admin/invoices", <IcInvoices />, t.nav.invoices, section === "invoices", badge)}
        <button type="button" className="a-tab a-tab-plus" onClick={() => s.createInvoice()}>
          <span className="a-tab-ic a-tab-plus-ic">
            <IcPlus />
          </span>
          <span>{t.nav.newInvoiceShort}</span>
        </button>
        {tab("/admin/wallet", <IcWallet />, t.nav.wallet, section === "wallet")}
        <button type="button" className={`a-tab${["topups", "health", "settings"].includes(section) ? " is-active" : ""}`} onClick={() => setMore(true)}>
          <span className="a-tab-ic">
            <IcMore />
          </span>
          <span>{t.nav.more}</span>
        </button>
      </nav>
      <Modal open={more} onClose={() => setMore(false)} title={t.nav.more}>
        <div className="a-stack" onClick={(e) => (e.target as HTMLElement).closest("a") && setMore(false)}>
          <nav className="a-nav">
            <NavItem to="/admin/topups" icon={<IcTopups />} label={t.nav.topups} active={section === "topups"} />
            <span className="a-nav-gap" aria-hidden="true" />
            <NavItem to="/admin/health" icon={<IcHealth />} label={t.nav.health} active={section === "health"} />
            <NavItem to="/admin/settings" icon={<IcSettings />} label={t.nav.settings} active={section === "settings"} />
          </nav>
          <button type="button" className="a-nav-item a-logout" onClick={() => void logout()}>
            {t.logout}
          </button>
          <SideFooter />
        </div>
      </Modal>
    </>
  );
}

function Banners() {
  const { t, lang } = useI18n();
  const cloud = useCloud();
  const s = useSession();
  if (!s.overview) return null;
  const http = window.location.protocol === "http:" && !["localhost", "127.0.0.1", "[::1]"].includes(window.location.hostname);
  const items: ReactNode[] = [];
  const { paused, pay_before } = s.overview;
  if (paused || pay_before)
    items.push(
      <Banner
        key="hosting"
        title={paused ? t.cloud.pausedTitle : t.cloud.payTitle(dt(pay_before!, lang))}
        text={paused ? t.cloud.pausedText : t.cloud.payText}
        action={
          cloud && (
            <ExtLink href={`${cloud}/pay/${window.location.hostname.split(".")[0]}`} className="a-btn sm">
              {t.cloud.pay}
            </ExtLink>
          )
        }
      />,
    );
  if (http)
    items.push(
      <Banner key="http" title={t.banner.httpTitle} text={t.banner.httpText} action={<Link to="/admin#domain" className="a-btn sm">{t.banner.httpAction}</Link>} />,
    );
  if (s.testnet) items.push(<Banner key="testnet" title={t.banner.testnetTitle} text={t.banner.testnetText} action={<Link to="/admin/wallet#testnet" className="a-btn sm">{t.banner.testnetAction}</Link>} />);
  if (!s.twoFa && !s.overview.two_fa_skipped && !s.overview.demo)
    items.push(
      <Banner
        key="2fa"
        title={t.banner.twoFaTitle}
        text={t.banner.twoFaText}
        action={
          <>
            <SkipTwoFa className="a-banner-skip" />
            <Link to="/admin/settings/access#twofa" className="a-btn sm">
              {t.banner.twoFaAction}
            </Link>
          </>
        }
      />,
    );
  if (!items.length) return null;
  return <div className="a-banners">{items}</div>;
}

function Banner({ title, text, action }: { title: string; text: string; action: ReactNode }) {
  return (
    <div className="a-banner">
      <span className="a-banner-ic">
        <IcWarn />
      </span>
      <p className="a-banner-text">
        <b>{title}</b> {text}
      </p>
      <div className="a-banner-actions">{action}</div>
    </div>
  );
}
