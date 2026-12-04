/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  images: {
    remotePatterns: [
      {
        protocol: "https",
        // ** matches any subdomain (your Supabase project ref). Per Next.js
        // remotePatterns syntax, a single "*" only matches one path segment
        // and would NOT correctly match "<ref>.supabase.co" — "**" is required.
        hostname: "**.supabase.co",
      },
    ],
  },
  // Wave H (T11 + headers): security headers on every route.
  // Permissions-Policy is deliberately OMITTED: the app needs camera
  // and microphone for voice/video calls, and the default (no header)
  // allows them. Restricting them here would break calls.
  //
  // CSP — what each source is, verified against the real code:
  //   script-src 'unsafe-inline' — REQUIRED, known weakness: the
  //     no-flash theme script is inline in app/layout.tsx
  //     (dangerouslySetInnerHTML with the THEME_INIT_SCRIPT constant
  //     from lib/theme.ts) and Next.js itself emits inline scripts.
  //     A nonce-based CSP was NOT implemented; do not claim one.
  //   style-src 'unsafe-inline' — Next.js inline styles + React
  //     inline style attributes throughout the app.
  //   img-src data: — landing characters are base64 data URIs
  //     (lib/landing-characters.ts); api.qrserver.com — the profile
  //     QR code image in components/profile/ShareProfileSheet.tsx
  //     (an <img> to that host; without it the QR breaks).
  //   connect-src wss://*.supabase.co — Realtime (postgres_changes +
  //     broadcast signaling); https://ipapi.co — city/country lookup
  //     on login (services/session-service.ts); https://*.supabase.co
  //     — signed Storage URLs are also fetched (voice-note decode,
  //     message forward).
  //   media-src blob: — avatar crop previews / image viewer object
  //     URLs; https://*.supabase.co — voice notes play from signed
  //     Storage URLs (components/chat/VoiceMessagePlayer.tsx uses
  //     new Audio(signedUrl)), so Supabase must be allowed here or
  //     voice playback breaks.
  //   font-src 'self' — no external font host is used (verified: no
  //     fonts.googleapis.com / fonts.gstatic.com reference anywhere).
  // No other hosts are allowlisted. Headers are config only — they
  // CANNOT be verified live from here (no live deploy); the build
  // passing proves the config compiles, nothing more.
  async headers() {
    const csp = [
      "default-src 'self'",
      "script-src 'self' 'unsafe-inline'",
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data: https://*.supabase.co https://api.qrserver.com",
      "connect-src 'self' https://*.supabase.co wss://*.supabase.co https://ipapi.co",
      "media-src 'self' blob: https://*.supabase.co",
      "font-src 'self'",
      "frame-ancestors 'none'",
      "object-src 'none'",
      "base-uri 'self'",
      "form-action 'self'",
    ].join("; ");
    return [
      {
        source: "/:path*",
        headers: [
          { key: "Content-Security-Policy", value: csp },
          { key: "X-Frame-Options", value: "DENY" },
          {
            key: "Strict-Transport-Security",
            value: "max-age=63072000; includeSubDomains; preload",
          },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
        ],
      },
    ];
  },
};

module.exports = nextConfig;
