import { defineConfig } from "vite";

// Relative base so the same build works at a Vercel root domain AND mounted
// under `/site/` by the Noodlecup server (plus inside the desktop app).
export default defineConfig({
  base: "./",
});
