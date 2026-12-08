/** @type {import('tailwindcss').Config} */
module.exports = {
  // v1.7.0: dark mode is real and opt-in (Settings → Appearance). It is
  // driven by `html[data-theme="dark"]` redefining the CSS variables in
  // globals.css — NOT by Tailwind's dark: variant, so no per-component
  // dark: classes exist anywhere. Every semantic colour below is a
  // variable reference, so flipping the theme flips the whole app.
  // `white` and `black` stay literal: white text on blue buttons and
  // switch knobs must stay white in both themes.
  content: ["./app/**/*.{ts,tsx}", "./components/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        blue: "var(--color-blue)",
        "blue-light": "var(--color-blue-light)",
        "blue-pressed": "var(--color-blue-pressed)",
        green: "var(--color-green)",
        red: "var(--color-red)",
        orange: "var(--color-orange)",
        ink: "rgb(var(--color-black-rgb) / <alpha-value>)",
        "gray-1": "var(--color-gray-1)",
        "gray-2": "var(--color-gray-2)",
        "gray-3": "var(--color-gray-3)",
        surface: "var(--color-surface)",
        background: "var(--color-background)",
      },
      // ─── v1.2.0 unified type scale ─────────────────────────────────────
      // One size per job, used everywhere (Apple's scale, nothing else):
      // largeTitle 34 for big numbers/totals, title 28 for screen
      // titles, body 17 for all reading text and labels, callout 16,
      // subhead 15, footnote 13 for small text, caption 11 for badge
      // numbers and nav labels (those use text-[11px] directly).
      // NOTE: the `caption` utility below renders at 13px, not 11px —
      // that is Apple footnote, and it is what the whole app already
      // uses for small text (timestamps, hints, meta) in 60+ files.
      // Renaming it would touch every file for zero visual benefit,
      // so the class name stays and the value stays 13. True 11px
      // captions live in text-[11px] where they belong. (The landing
      // hero is the single exception: it uses the .text-display class
      // in globals.css.) Notification badges keep their 9–10px micro
      // size — a badge is not body copy.
      // 2026-12-08 (font standardisation): title was 26px — not an
      // Apple size — so it is now 28 (Title 1). The CSS .text-title
      // was changed to match; config and CSS must always agree.
      // New sizes go through this scale, never a one-off inline number.
      fontSize: {
        largeTitle: ["34px", { lineHeight: "41px", letterSpacing: "-0.02em", fontWeight: "700" }],
        title: ["28px", { lineHeight: "34px", letterSpacing: "-0.02em", fontWeight: "700" }],
        body: ["17px", { lineHeight: "26px" }],
        callout: ["16px", { lineHeight: "22px" }],
        subhead: ["15px", { lineHeight: "20px" }],
        footnote: ["13px", { lineHeight: "18px" }],
        caption: ["13px", { lineHeight: "18px" }],
      },
      borderRadius: {
        sm: "16px",
        md: "24px",
        lg: "28px",
        xl: "32px",
      },
      fontFamily: {
        sans: ["-apple-system", "BlinkMacSystemFont", "SF Pro Display", "SF Pro Text", "Inter", "sans-serif"],
        // v1.3.0 calligraphic brand face — Great Vibes with cursive fallback.
        script: ["Great Vibes", "Snell Roundhand", "Segoe Script", "Brush Script MT", "cursive"],
      },
      boxShadow: {
        sm: "var(--shadow-sm)",
        md: "var(--shadow-md)",
      },
    },
  },
  plugins: [],
};
