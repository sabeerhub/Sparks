import type { Metadata, Viewport } from "next";
import "@/styles/globals.css";
// Glisse (Liquid Glass) styles — imported here, not in a client component,
// so the Switch CSS is in the server-rendered bundle. Only the Settings
// toggles use Glisse; nothing else in the app does.
import "glisse/styles.css";
import { CallProvider } from "@/components/call/CallProvider";
import PushBootstrap from "@/components/push/PushBootstrap";
import { AppearanceApplier } from "@/components/appearance/AppearanceApplier";
import { THEME_INIT_SCRIPT } from "@/lib/theme";

export const metadata: Metadata = {
  title: "Sparks",
  description: "Private, secure, real-time messaging.",
  // App icon (v6.0): "Diamond" — redrawn from the owner's pick,
  // Flaticon diamond 11387991, as Sparks' own drawing (the
  // Flaticon file is NOT shipped — same as the verified badge).
  // A wide crown split into 3 facets, a pavilion split into 3
  // facets, THREE short shine rays above the crown (centre one
  // tallest), and a short base line under the bottom point. The
  // rays and the base line are part of the mark — they are what
  // make it read as a diamond instantly. COLOUR (owner's rule):
  // the diamond is Sparks blue #007AFF on a WHITE tile. No face,
  // no character — the v3.0 "Wisp" creature is gone (a face on
  // the icon reads as scary). No letter, no text, no
  // star/flame/bolt/bubble — our own shape. It does not depend
  // on the name "Sparks", so it still works if the name changes.
  //
  // Served by Next.js dynamic icons, not by files: app/icon.tsx
  // (512x512 /icon), app/apple-icon.tsx (180x180
  // /apple-icon) and app/manifest.ts (/manifest.webmanifest)
  // draw the diamond in code and Vercel renders the PNGs at build
  // time. That is the whole point — the repo is pushed with a
  // text-only snapshot tool, so binary PNG/ICO files can never be
  // pushed; the old raster icons (public/icon-512.png,
  // icon-192.png, apple-touch-icon.png, favicon.ico) and
  // public/manifest.json are gone for that reason. The source of
  // truth is app/icon.svg (text, pushable). No icons/manifest
  // block is declared here on purpose: the Next.js icon and
  // manifest conventions add the links automatically.
  // (v5.0 was the white diamond on blue, full facet pattern in
  // thick blue lines — dropped by the owner's colour rule, the
  // diamond must be blue on white; v4.0 was the single-girdle
  // diamond — dropped, it did not look like a real diamond; v3.0
  // was the Wisp creature — dropped, faces are scary on an icon;
  // v2.0 was a bold geometric "S" — dropped, a letter is not a
  // shape; v1.x was a four-point spark — dropped, it looked like
  // Gemini's star.)
  openGraph: {
    title: "Sparks",
    description: "Private, secure, real-time messaging.",
    url: "https://sparkes.vercel.app",
    siteName: "Sparks",
    images: [
      {
        url: "https://sparkes.vercel.app/og-image",
        width: 1200,
        height: 630,
        alt: "Sparks — Made for real conversations",
      },
    ],
  },
  twitter: {
    card: "summary_large_image",
    title: "Sparks",
    description: "Private, secure, real-time messaging.",
    images: ["https://sparkes.vercel.app/og-image"],
  },
};

// v1.8.0 — interactiveWidget resizes-content: on Android Chrome the
// keyboard resizes the layout viewport instead of overlaying it, so
// the composer stays above the keyboard instead of sliding under it
// and being shoved around. (No maximumScale: the composer text is
// already 16px, so iOS never zooms on focus — pinch zoom stays
// available for everyone.)
export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  interactiveWidget: "resizes-content",
  // Matches the app icon + manifest so the browser chrome and the
  // installed-app splash carry the same Sparks blue.
  themeColor: "#007AFF",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    // suppressHydrationWarning: the blocking theme script below sets
    // data-theme on <html> before React hydrates, so the attribute
    // React sees can differ from the server render — that is expected,
    // not a bug. Without this flag Next logs a hydration warning.
    <html lang="en" suppressHydrationWarning>
      <body>
        {/* v1.7.0 no-flash theme: this inline script runs before first
            paint and puts the user's saved theme (or Light) on <html>,
            so a dark-mode user never sees a white flash. Same logic as
            lib/theme.ts applyTheme, inlined because it must run before
            React. */}
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
        <AppearanceApplier />
        <PushBootstrap />
        <CallProvider>{children}</CallProvider>
      </body>
    </html>
  );
}
