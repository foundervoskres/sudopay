import { useEffect, useMemo, useState } from "react";
import "./admin.css";
import { api, UNAUTHORIZED_EVENT } from "./api";
import { adminDicts, type Lang } from "./i18n";
import { browserLang } from "../i18n";
import { navigate, useLocation } from "./router";
import { I18nContext } from "./ui";
import { Splash } from "../Splash";
import { Login } from "./pages/Login";
import { Setup } from "./pages/Setup";
import { AdminShell } from "./Shell";

const LANG_KEY = "sudopay:lang";

const stored = (k: string) => {
  try {
    return localStorage.getItem(k);
  } catch {
    return null;
  }
};
const store = (k: string, v: string) => {
  try {
    localStorage.setItem(k, v);
  } catch {
    /* private mode */
  }
};

export default function Root() {
  const loc = useLocation();
  const [lang, setLangState] = useState<Lang>(() => {
    const s = stored(LANG_KEY);
    if (s === "ru" || s === "en") return s;
    return browserLang();
  });
  const i18n = useMemo(
    () => ({
      t: adminDicts[lang],
      lang,
      setLang: (l: Lang) => {
        store(LANG_KEY, l);
        setLangState(l);
      },
    }),
    [lang],
  );

  useEffect(() => {
    document.documentElement.lang = lang;
  }, [lang]);

  // Session gone (logged out elsewhere, password changed): back to the login page.
  useEffect(() => {
    const on = () => {
      const here = window.location.pathname;
      if (here.startsWith("/admin")) navigate(`/login?next=${encodeURIComponent(here + window.location.search)}`, { replace: true });
    };
    window.addEventListener(UNAUTHORIZED_EVENT, on);
    return () => window.removeEventListener(UNAUTHORIZED_EVENT, on);
  }, []);

  let page;
  if (loc.path === "/login") page = <Login />;
  else if (loc.path === "/setup") page = <Setup />;
  else if (loc.path === "/admin" || loc.path.startsWith("/admin/")) page = <AdminShell loc={loc} />;
  else page = <Home />;

  return <I18nContext.Provider value={i18n}>{page}</I18nContext.Provider>;
}

/** "/": the wizard on a fresh install, the front page in the demo, the admin otherwise. */
function Home() {
  useEffect(() => {
    api.setupNeeded().then(
      (r) => navigate(r.needed ? "/setup" : r.demo ? "/login" : "/admin", { replace: true }),
      () => navigate("/admin", { replace: true }),
    );
  }, []);
  return <Splash />;
}
