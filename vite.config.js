import { defineConfig } from "vite";
import vue from "@vitejs/plugin-vue";

// The Vue app lives in web/ and builds to web/dist, which server/index.js serves.
export default defineConfig({
  root: "web",
  plugins: [vue()],
  build: {
    outDir: "dist",
    emptyOutDir: true,
    assetsDir: "assets",
  },
  server: {
    port: 5173,
    proxy: {
      "/api": "http://127.0.0.1:8765",
    },
  },
});
