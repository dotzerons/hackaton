import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  define: {
    global: "globalThis",
    process: "globalThis.process",
    Buffer: "globalThis.Buffer",
  },
  resolve: {
    dedupe: [
      "libsodium-wrappers-sumo",
      "@meshsdk/core",
      "@meshsdk/core-cst",
      "@meshsdk/common",
      "@meshsdk/transaction",
      "@meshsdk/react",
      "bech32",
    ],
  },
  optimizeDeps: {
    include: [
      "buffer",
      "bech32",
      "libsodium-wrappers-sumo",
      "@meshsdk/core",
      "@meshsdk/core-cst",
      "@meshsdk/common",
      "@meshsdk/transaction",
      "@meshsdk/react",
    ],
  },
  server: {
    host: "0.0.0.0",
    port: 5173,
    proxy: {
      "/api": {
        target: "http://127.0.0.1:3001",
        changeOrigin: true,
      },
    },
  },
});
