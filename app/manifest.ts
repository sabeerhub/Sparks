// app/manifest.ts — Sparks web app manifest, generated at build
// time. Replaces public/manifest.json (deleted): a JSON file in
// public/ is fine, but the manifest's icon entries pointed at
// binary PNGs (public/icon-192.png, public/icon-512.png) that can
// never be pushed from this repo, so the manifest now points at
// the generated routes instead. Next.js serves this at
// /manifest.webmanifest and links it in the HTML automatically.
//
// Icons: /icon is the 512x512 generated icon — it is a real
// PNG, so it qualifies as both "any" and "maskable" (it is
// full-bleed opaque, and the gem sits well inside the maskable
// safe zone). /apple-icon is the 180x180 generated icon.
// NOTE the extensionless URLs: Next.js serves dynamic icon
// routes at /icon and /apple-icon (no .png — /icon.png 404s),
// so the manifest must use the same URLs the HTML links use.
// No 192 entry: the generated icon is 512 only, and browsers
// downscale it — a 192 entry would have to point at a file that
// does not exist.
import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Sparks",
    short_name: "Sparks",
    description: "Private, secure, real-time messaging.",
    start_url: "/",
    display: "standalone",
    background_color: "#ffffff",
    theme_color: "#007AFF",
    icons: [
      {
        src: "/icon",
        sizes: "512x512",
        type: "image/png",
        purpose: "any",
      },
      {
        src: "/icon",
        sizes: "512x512",
        type: "image/png",
        purpose: "maskable",
      },
      {
        src: "/apple-icon",
        sizes: "180x180",
        type: "image/png",
        purpose: "any",
      },
    ],
  };
}
