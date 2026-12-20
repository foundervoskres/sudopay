import { useCallback, useEffect, useState, type ReactNode } from "react";
import { GITHUB, Logo, makers, Mark } from "../Logo";
import { Splash } from "../Splash";
import { api, type Networks, type Overview } from "./api";
import { getTheme, setTheme, type Theme } from "./theme";
import { Link, match, navigate, type Loc } from "./router";
import { SessionContext, useSession } from "./session";
import { SkipTwoFa } from "./SkipTwoFa";
import { Cmd, ExtLink, Modal, Segmented, useI18n, useT } from "./ui";
import { dt } from "./fmt";
import { daysLeft, payUrl, useClosed, useCloud } from "./hosting";
import { IcAuto, IcBack, IcCode, IcHealth, IcInvoices, IcLogout, IcMoon, IcMore, IcOverview, IcPlus, IcSettings, IcSubscription, IcSun, IcTopups, IcWallet, IcWarn } from "./icons";
import { CreateInvoiceModal } from "./pages/CreateInvoice";
import { OverviewPage } from "./pages/Overview";
import { InvoicesPage } from "./pages/Invoices";
import { InvoicePage } from "./pages/Invoice";
import { ApiPage } from "./pages/Api";
import { HealthPage } from "./pages/Health";
import { TopupsPage } from "./pages/Topups";
import { SubscriptionPage } from "./pages/Subscription";
import { WalletPage } from "./pages/Wallet";
import { SettingsPage } from "./settings/Settings";

const REFRESH_MS = 30_000;
/** Links in old Telegram messages and bookmarks. */
const OLD_WALLET = ["/admin/settings/wallet", "/admin/settings/networks", "/admin/wallet/log"];

export function AdminShell({ loc }: { loc: Loc }) {
  const t = useT();
  const cloud = useCloud();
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

  // Where the page was before it moved to the menu.
  useEffect(() => {
    if (username && loc.path === "/admin/settings/api") navigate(`/admin/api${loc.hash && `#${loc.hash}`}`, { replace: true });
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
  else if (loc.path === "/admin/api") page = <ApiPage loc={loc} />;
  else if (loc.path === "/admin/health") page = <HealthPage />;
  else if (cloud && loc.path === "/admin/subscription") page = <SubscriptionPage />;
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
          <Banners overviewPage={section === ""} />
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
  const cloud = useCloud();
  const name = s.shopName ?? "SudoPay";
  return (
    <aside className="a-side">
      <div className="a-brand">
        <span className="a-brand-logo" aria-hidden="true">
          {s.shopName ? s.shopName.charAt(0).toUpperCase() : <Mark size={18} />}
        </span>
        <span className="a-brand-text">
          <span className="a-brand-name">{name}</span>
          {s.overview?.cashier && <span className="a-hint">{t.cloud.cashier}</span>}
        </span>
      </div>
      <nav className="a-nav" aria-label={t.nav.label}>
        <NavItem to="/admin" icon={<IcOverview />} label={t.nav.overview} active={section === ""} />
        <NavItem to="/admin/wallet" icon={<IcWallet />} label={t.nav.wallet} active={section === "wallet"} />
        <NavItem to="/admin/invoices" icon={<IcInvoices />} label={t.nav.invoices} active={section === "invoices"} badge={needsDecision(s.overview)} />
        <NavItem to="/admin/topups" icon={<IcTopups />} label={t.nav.topups} active={section === "topups"} />
        <span className="a-nav-gap" aria-hidden="true" />
        <NavItem to="/admin/api" icon={<IcCode />} label={t.nav.api} active={section === "api"} />
        <NavItem to="/admin/health" icon={<IcHealth />} label={t.nav.health} active={section === "health"} />
        <NavItem to="/admin/settings" icon={<IcSettings />} label={t.nav.settings} active={section === "settings"} />
        {cloud && <NavItem to="/admin/subscription" icon={<IcSubscription />} label={t.nav.subscription} active={section === "subscription"} />}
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
      <button type="button" className="a-nav-item a-logout" onClick={() => void logout()}>
        <IcLogout />
        {t.logout}
      </button>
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
  const cloud = useCloud();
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
        <button type="button" className={`a-tab${["topups", "api", "health", "settings", "subscription"].includes(section) ? " is-active" : ""}`} onClick={() => setMore(true)}>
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
            <NavItem to="/admin/api" icon={<IcCode />} label={t.nav.api} active={section === "api"} />
            <NavItem to="/admin/health" icon={<IcHealth />} label={t.nav.health} active={section === "health"} />
            <NavItem to="/admin/settings" icon={<IcSettings />} label={t.nav.settings} active={section === "settings"} />
            {cloud && <NavItem to="/admin/subscription" icon={<IcSubscription />} label={t.nav.subscription} active={section === "subscription"} />}
          </nav>
          <SideFooter />
        </div>
      </Modal>
    </>
  );
}

function Banners({ overviewPage }: { overviewPage: boolean }) {
  const { t, lang } = useI18n();
  const cloud = useCloud();
  const s = useSession();
  const [freeClosed, closeFree] = useClosed("free-month");
  const [remindClosed, closeRemind] = useClosed("pay", 86_400_000);
  if (!s.overview) return null;
  const http = window.location.protocol === "http:" && !["localhost", "127.0.0.1", "[::1]"].includes(window.location.hostname);
  const items: ReactNode[] = [];
  const { paused, pay_before, subscription: sub } = s.overview;
  if (paused || (pay_before && !remindClosed))
    items.push(
      <Banner
        key="hosting"
        title={paused ? t.cloud.pausedTitle : t.cloud.payTitle(dt(pay_before!, lang))}
        text={paused ? t.cloud.pausedText : t.cloud.payText}
        action={
          cloud && (
            <>
              <ExtLink href={payUrl(cloud)} className="a-btn sm">
                {t.cloud.pay}
              </ExtLink>
              {!paused && <CloseButton onClick={closeRemind} />}
            </>
          )
        }
      />,
    );
  // The free month is running: said once on the main page, then it is in the menu.
  else if (overviewPage && sub?.free && sub.paid_until && !pay_before && !freeClosed)
    items.push(
      <Banner
        key="free"
        calm
        title={t.cloud.freeLeft(daysLeft(sub.paid_until))}
        text={t.cloud.price(sub.month, sub.year)}
        action={
          <>
            <Link to="/admin/subscription" className="a-btn sm">
              {t.nav.subscription}
            </Link>
            <CloseButton onClick={closeFree} />
          </>
        }
      />,
    );
  if (overviewPage && s.overview.update) items.push(<UpdateBanner key="update" update={s.overview.update} />);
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

/** Closed for this version only: the next one is told about again. */
function UpdateBanner({ update }: { update: { version: string; url: string } }) {
  const t = useT();
  const [closed, close] = useClosed(`update-${update.version}`);
  const [how, setHow] = useState(false);
  if (closed) return null;
  return (
    <>
      <Banner
        calm
        title={t.banner.updateTitle(update.version)}
        text={t.banner.updateText(__APP_VERSION__)}
        action={
          <>
            <ExtLink href={update.url} className="a-btn sm">
              {t.banner.updateNew}
            </ExtLink>
            <button type="button" className="a-btn sm" onClick={() => setHow(true)}>
              {t.banner.updateHow}
            </button>
            <CloseButton onClick={close} />
          </>
        }
      />
      <Modal open={how} onClose={() => setHow(false)} title={t.banner.updateHow}>
        <p className="a-text">{t.banner.updateRun}</p>
        <Cmd cmd="curl -fsSL https://raw.githubusercontent.com/foundervoskres/sudopay/main/install.sh | sh" />
        <p className="a-hint">{t.banner.updateKept}</p>
      </Modal>
    </>
  );
}

function CloseButton({ onClick }: { onClick: () => void }) {
  const t = useT();
  return (
    <button type="button" className="a-banner-x" onClick={onClick} aria-label={t.cloud.close} title={t.cloud.close}>
      ×
    </button>
  );
}

function Banner({ title, text, action, calm }: { title: string; text: string; action: ReactNode; calm?: boolean }) {
  return (
    <div className={`a-banner${calm ? " is-calm" : ""}`}>
      {!calm && (
        <span className="a-banner-ic">
          <IcWarn />
        </span>
      )}
      <p className="a-banner-text">
        <b>{title}</b> {text}
      </p>
      <div className="a-banner-actions">{action}</div>
    </div>
  );
}
