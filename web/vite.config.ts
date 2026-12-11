import path from "node:path";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const root = import.meta.dirname;

// The checkout page. Built into web/dist, which the server sends at /pay/:id under a strict CSP:
// no inline scripts, no data: fonts, nothing from other hosts.
export default defineConfig({
  root,
  base: "/",
  plugins: [react()],
  build: {
    outDir: path.join(root, "dist"),
    emptyOutDir: true,
    assetsInlineLimit: 0,
    modulePreload: { polyfill: false },
  },
  server: {
    port: 5173,
    proxy: { "/api": process.env.SUDOPAY_URL ?? "http://localhost:8080" },
  },
});
