import { defineConfig } from "vite";

/** Bundles the desktop app's processes, so node_modules (bar the native keychain module) is not shipped. */
export default defineConfig({
  publicDir: false,
  ssr: { noExternal: true },
  build: {
    ssr: true,
    outDir: "out",
    target: "node24",
    minify: true,
    rolldownOptions: {
      input: { main: "electron/main.ts", backend: "electron/backend.ts" },
      external: ["electron", "@napi-rs/keyring"],
      output: { entryFileNames: "[name].js", chunkFileNames: "[name]-[hash].js" },
    },
  },
});
