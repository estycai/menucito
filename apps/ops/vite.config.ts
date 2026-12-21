import path from "node:path";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: { "@": path.resolve(import.meta.dirname, "src") },
  },
  server: {
    port: 5174,
    strictPort: true,
    proxy: {
      "/api/superadmin": { target: "http://localhost:8787", changeOrigin: false },
    },
  },
});
