import cloudflare from "@astrojs/cloudflare";
import preact from "@astrojs/preact";
import { defineConfig } from "astro/config";

// Pages are prerendered by default; the menu page opts into SSR with `prerender = false`.
export default defineConfig({
  // No sessions (they would add a KV binding) and no image service: menu images are served by the API.
  adapter: cloudflare({ imageService: "passthrough" }),
  // Preact islands (cart, ingredient sheet, order detail); the rest of the site is plain server HTML.
  integrations: [preact()],
  session: false,
  server: { port: 4321 },
  vite: {
    // The Maps loader is only reached through a dynamic import() when the address map opens, so the
    // dev server never prebundles it on startup and the first load 404s. Prebundle it up front.
    // zod comes in through @menucito/shared (consumed as source), so the scanner finds it late, re-optimizes
    // mid-load and the islands fail to hydrate on a stale zod.js hash. Prebundle it too; it is not a
    // direct dependency of web (pnpm keeps it under shared), so it must be named through shared.
    optimizeDeps: { include: ["@googlemaps/js-api-loader", "@menucito/shared > zod"] },
  },
});
