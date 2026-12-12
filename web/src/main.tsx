import { StrictMode, Suspense, lazy } from "react";
import { createRoot } from "react-dom/client";
import "@fontsource/inter/400.css";
import "@fontsource/inter/500.css";
import "@fontsource/inter/600.css";
import "@fontsource/jetbrains-mono/400.css";
import "@fontsource/jetbrains-mono/500.css";
import "@fontsource/jetbrains-mono/600.css";
import "./styles.css";
import { App } from "./App";
import { Preview } from "./Preview";
import { LinkPage } from "./LinkPage";
import { TopUpPage } from "./TopUpPage";
import { Splash } from "./Splash";
import { applyTheme, getTheme } from "./admin/theme";

// /pay/:id is the public checkout, /l/:slug a payment link, /d/:id a customer's permanent address. Everything else (/, /login, /setup, /admin/*) is the owner's
// side, loaded as a separate chunk so customers never download it.
const Admin = lazy(() => import("./admin/Root"));
const path = window.location.pathname;
const publicPage = path === "/pay/preview" ? <Preview /> : path.startsWith("/pay/") ? <App /> : path.startsWith("/l/") ? <LinkPage /> : path.startsWith("/d/") ? <TopUpPage /> : null;

if (!publicPage) applyTheme(getTheme()); // before the first paint

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    {publicPage ?? (
      <Suspense fallback={<Splash />}>
        <Admin />
      </Suspense>
    )}
  </StrictMode>,
);
