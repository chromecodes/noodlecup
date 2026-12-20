import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

const serverPort = process.env.NOODLECUP_PORT ?? "4317";
const target = `http://127.0.0.1:${serverPort}`;

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    allowedHosts: [".getbb.app"],
    proxy: {
      "/api": { target, changeOrigin: true },
      "/ws": { target: target.replace("http", "ws"), ws: true },
    },
  },
});
