import { defineConfig } from "vite";
import solid from "vite-plugin-solid";
import pkg from "./package.json";

declare const process: { env: Record<string, string | undefined> };

const host = process.env.TAURI_DEV_HOST;

// https://vite.dev/config/
export default defineConfig({
  // the start banner (`splash.html`) shows the version before any script runs
  plugins: [solid(), { name: "app-version", transformIndexHtml: (html) => html.replace("%APP_VERSION%", pkg.version) }],
  // shown in the About dialog (`features/dialogs/aboutInfo.ts`)
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
    __BUILD_DATE__: JSON.stringify(new Date().toISOString()),
  },
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host ? { protocol: "ws", host, port: 1421 } : undefined,
    watch: { ignored: ["**/src-tauri/**", "**/crates/**", "**/target/**"] },
  },
  build: {
    target: "es2022",
    sourcemap: false,
    rollupOptions: { input: ["index.html", "splash.html"] },
  },
});
