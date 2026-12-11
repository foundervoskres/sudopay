import path from "node:path";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import fs from "node:fs";

const root = import.meta.dirname;
const version = (JSON.parse(fs.readFileSync(path.join(root, "../package.json"), "utf8")) as { version: string }).version;

// One page app: the checkout (/pay/:id) and, loaded on demand, the owner's admin, login and setup
// wizard. Built into web/dist, which the server sends under a strict CSP: no inline scripts,
// no data: fonts, nothing from other hosts.
export default defineConfig({
  root,
  base: "/",
  plugins: [react()],
  define: { __APP_VERSION__: JSON.stringify(version) },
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
