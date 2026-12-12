import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  resolve: {
    dedupe: ["libsodium-wrappers-sumo", "@meshsdk/core", "@meshsdk/react"],
  },
  optimizeDeps: {
    include: ["@meshsdk/react", "@meshsdk/core"],
  },
  server: {
    host: "0.0.0.0",
    port: 5173,
    proxy: {
      "/api/dns": {
        target: "http://127.0.0.1:3002",
        changeOrigin: true,
      },
      "/api": {
        target: "http://127.0.0.1:3001",
        changeOrigin: true,
      },
    },
  },
});
