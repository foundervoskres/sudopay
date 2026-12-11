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

// /pay/:id is the public checkout. Everything else (/, /login, /setup, /admin/*) is the owner's
// side, loaded as a separate chunk so customers never download it.
const Admin = lazy(() => import("./admin/Root"));
const isCheckout = window.location.pathname.startsWith("/pay/");

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    {isCheckout ? (
      <App />
    ) : (
      <Suspense fallback={<div className="page" aria-busy="true" />}>
        <Admin />
      </Suspense>
    )}
  </StrictMode>,
);
