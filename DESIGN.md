---
version: "alpha"
name: Sparks
description: "Private 1-to-1 messaging. Light by default, dark opt-in. Apple-inspired, minimal, liquid glass. Agent-readable summary of docs/DESIGN_SYSTEM.md — that document always wins if the two ever disagree."
colors:
  primary: "#007AFF"
  primary-dark: "#0A84FF"
  primary-tint: "#E8F1FF"
  primary-pressed: "#006AE0"
  success: "#34C759"
  success-dark: "#30D158"
  danger: "#FF3B30"
  danger-dark: "#FF453A"
  warning: "#FF9500"
  warning-dark: "#FF9F0A"
  ink: "#1D1D1F"
  ink-dark: "#F5F5F7"
  grey-1: "#6E6E73"
  grey-1-dark: "#98989D"
  grey-2: "#F5F5F7"
  grey-2-dark: "#1C1C1E"
  grey-3: "#E5E5EA"
  grey-3-dark: "#2C2C2E"
  white: "#FFFFFF"
  background: "#FFFFFF"
  background-dark: "#000000"
  surface: "#FFFFFF"
  surface-dark: "#1C1C1E"
typography:
  display:
    fontFamily: '-apple-system, BlinkMacSystemFont, "SF Pro Display", "SF Pro Text", Inter, sans-serif'
    fontSize: "clamp(52px, 14vw, 92px)"
    fontWeight: 700
    lineHeight: 1.02
    letterSpacing: "-0.04em"
  hero-subhead:
    fontFamily: '-apple-system, BlinkMacSystemFont, "SF Pro Display", "SF Pro Text", Inter, sans-serif'
    fontSize: "21px"
    lineHeight: "30px"
    letterSpacing: "-0.01em"
  title:
    fontFamily: '-apple-system, BlinkMacSystemFont, "SF Pro Display", "SF Pro Text", Inter, sans-serif'
    fontSize: "24px"
    fontWeight: 700
  section-heading:
    fontFamily: '-apple-system, BlinkMacSystemFont, "SF Pro Display", "SF Pro Text", Inter, sans-serif'
    fontSize: "20px"
    fontWeight: 700
  body:
    fontFamily: '-apple-system, BlinkMacSystemFont, "SF Pro Display", "SF Pro Text", Inter, sans-serif'
    fontSize: "16px"
    lineHeight: "24px"
  caption:
    fontFamily: '-apple-system, BlinkMacSystemFont, "SF Pro Display", "SF Pro Text", Inter, sans-serif'
    fontSize: "12px"
    lineHeight: "16px"
  wordmark:
    fontFamily: '"Great Vibes", "Snell Roundhand", "Segoe Script", "Brush Script MT", cursive'
rounded:
  sm: 16px
  md: 24px
  lg: 28px
  xl: 32px
  full: 9999px
spacing:
  xs: 8px
  sm: 16px
  md: 24px
  screen-padding: 20px
  touch-target: 44px
components:
  button-primary:
    backgroundColor: "{colors.primary}"
    textColor: "{colors.white}"
    rounded: "{rounded.full}"
    height: 44px
  message-bubble-own:
    backgroundColor: "{colors.primary}"
    textColor: "{colors.white}"
    rounded: "{rounded.md}"
  message-bubble-theirs:
    backgroundColor: "{colors.grey-2}"
    textColor: "{colors.ink}"
    rounded: "{rounded.md}"
  bottom-nav:
    backgroundColor: "rgba(255,255,255,0.95)"
    height: 44px
---

## Overview

Sparks is private 1-to-1 messaging built around one signature moment:
the **Spark Request handshake**. Every conversation starts with your
yes — accepting a Spark is clear, deliberate, and visible
(Accept / Decline), never hidden. Sparks is not a WhatsApp or
Telegram clone; its uniqueness comes from consent-first messaging,
not loud colours or gimmicks.

The look is premium, minimalist, Apple-level: one accent colour, one
system font stack, flat colour, generous spacing, liquid glass over
blurred content. Light is the default; dark is opt-in
(Settings → Appearance: Light / Dark / System, stored in
localStorage as `sparks-theme`, painted before first paint so there
is no white flash; dark is an `html[data-theme="dark"]` token
override, with no per-component `dark:` classes).

**Boss rule:** `docs/DESIGN_SYSTEM.md` is the source of truth. This
file is its agent-readable summary. If a design choice is not in
that document, it is not approved — do not invent new colours,
fonts, radii, or components. If this file and DESIGN_SYSTEM.md ever
disagree, DESIGN_SYSTEM.md wins.

**Brand:** the brand is ONLY the word "Sparks" in calligraphy
(Great Vibes, `components/brand/SparkWordmark.tsx`), finished with
a plain blue dot. There is no icon next to it and no lightning bolt
anywhere in the app — no lightning character, no Zap/Bolt icon. The
wordmark writes itself in on entry, then loops with a soft light
shimmer and slow glow (static under reduced motion). It appears on
the landing hero, the splash, every auth screen, and the
Chats / Calls / Activity empty states.

## Colors

One accent: Sparks blue `#007AFF` (dark `#0A84FF`), with tint
`#E8F1FF` and pressed `#006AE0` from `styles/globals.css`. Green
`#34C759` means success / online / accept. Red `#FF3B30` means
danger / decline / end call. Orange `#FF9500` is warning. Ink
`#1D1D1F` is text; grey-1 `#6E6E73` is secondary text; grey-2
`#F5F5F7` is fills; grey-3 `#E5E5EA` is borders. White `#FFFFFF`
never changes — it is text on blue and switch knobs. Page
background is white (true black in dark); solid cards are white
(`#1C1C1E` in dark). Dark values for every token are in the YAML
front matter above.

No new colours, and no hex values invented on the spot — everything
flows through the tokens in `styles/globals.css`. Flat colour only:
**no gradients**, with exactly two approved exceptions, both already
in `globals.css` — the blue aurora light behind glass on the
landing/app surface (soft radial pools of the same approved blue
hues, drifting slowly in the hero only), and a white light sheen on
glass. Never a rainbow, never a new gradient palette.

## Typography

System font stack only:
`-apple-system, BlinkMacSystemFont, "SF Pro Display", "SF Pro Text", Inter, sans-serif`.
The one exception is the calligraphic wordmark (Great Vibes).

One size per job. Landing hero display is the single exception to
the unified scale: `clamp(52px, 14vw, 92px)`, weight 700,
line-height 1.02, letter-spacing -0.04em (`.text-display`), with a
21px/30px hero subhead. In the app: page title 24px bold, section
heading 20px bold, name / primary row text 15px semibold,
body / message text 14–15px regular (16px/24px base token),
secondary text 12–13px in grey-1, settings section labels 12px
semibold uppercase tracking-wide grey-1. No random sizes.

## Layout

Base spacing unit 8px; standard gaps 8 / 16 / 24px. Screen side
padding 20px (`px-5`). Rows have 12–16px vertical padding and are
at least 68px tall. Cards have 16px padding and 16–28px radius —
white on grey-2 background in settings, grey-2 fill on white for
chat-list search. Mobile first: every screen must be standard on a
phone (360–430px), no horizontal scroll, long words and links wrap.
Check every new screen in a light AND a dark viewport.

## Elevation & Depth

Liquid glass is the depth system: layered translucent white over
blurred content (`.glass` / `.glass-strong` / `.glass-card` /
`.glass-dark` / `.glass-input` in `styles/globals.css`), bright
hairline edges, soft shadows, spring motion. Translucency and blur
are the glass. Shadows stay soft: sm `0 1px 3px rgba(0,0,0,0.06)`,
md `0 4px 16px rgba(0,0,0,0.08)` — nothing heavier except the
landing phone frame and the call end-button glow.

## Shapes

Radii: sm 16px, md 24px, lg 28px, xl 32px, full 9999px. Message
bubbles: own = blue with white text and a tight 4px bottom-right
corner; theirs = grey-2 with ink text and a tight 4px bottom-left
corner; padding and radius follow the user's bubble-size setting
(compact / standard / large). Avatars are circles.

## Components

- **Avatar:** circle, initials on a stable colour from the name, or
  the user's photo. Online = green dot. Unread = blue badge.
- **Composer:** rounded input on grey-2, 44px blue send button,
  44px attach / emoji / mic buttons. Recording state is a red-dot
  bar with a live waveform.
- **BottomNav (mobile):** frosted white `rgba(255,255,255,0.95)`,
  hairline top border, safe-area bottom padding, 4 tabs — Chats,
  Calls, Activity, Profile. Search and New Chat live in the Chats
  header, not in the nav. Do not change the 4 tabs.
- **DesktopNavRail:** 72px icon rail, active tab in blue tint.
- **CallScreen:** full-screen, black when video is live,
  frosted-glass control bar (`blur(24px) saturate(1.4)`), pulsing
  ring around the avatar while ringing, 72px red end button, 56px
  controls.
- **Empty states:** a glass tile holding the calligraphic wordmark
  (Chats / Calls / Activity) or a plain dot, a bold title, one line
  of grey-1 explanation, and one action button when there is
  something to do.
- **Settings toggles:** Glisse liquid-glass switches, in Settings
  only, where a toggle already exists. One component library per
  page — never assemble a page from several libraries.

## Motion & Accessibility

Minimum touch target **44 × 44 pt** on every interactive element;
every icon-only button is 44px and needs an `aria-label`; every
input needs a label or a placeholder that says what it is.
Transitions are **200ms ease-out**; press feedback is a subtle
`active:scale-95` or opacity — respond instantly on press, never a
bounce, never a flash. Background animation (hero aurora, phone
float/glow) is slow, transform/opacity only, cheap on a low-end
phone, and text stays readable at its brightest frame.

**Reduced motion is mandatory:** all CSS animations stop under
`prefers-reduced-motion: reduce`; the landing uses
`MotionConfig reducedMotion="user"`. Content stays still and
readable — the hero keeps its depth as a still wash of light.
Loading uses **skeletons**, not bare spinners; every list and
thread has a skeleton state, an empty state, and an error state.
Secondary text uses grey-1, never faint grey that fails contrast.

## Standing design skills (checks, not overrides)

Use all of these as checks on every build; none of them overrides
`docs/DESIGN_SYSTEM.md`:

- Joanna Stoffregen's 9 UI/UX frameworks — comprehension first,
  then craft, then drama, then proof.
- Apple HIG look skill and Apple motion skill (installed
  markdown-only as Kavi's working skills) — Apple's documented
  rules for layout, type, colour, spacing, icons, dark mode, and
  motion that can be grabbed mid-move.
- Goated-web method — real reference first (never invent taste),
  one component library per page, verify on a real phone.
- Frontend-design critique and UI UX Pro Max checklist — critique
  and checklist only, never their palettes, fonts, or styles.
- Security audit method for anything touching data or accounts —
  map the system first, then hunt, then try to prove findings
  wrong, and run it more than once.

## Do's and Don'ts

Do:

- Use the tokens above for every colour, radius, and shadow.
- Keep one clear promise and one primary action per screen.
- Show honest previews only — real app screens, labelled as
  previews.
- Keep every button and link real and working.
- Verify on a real phone before calling anything Apple-standard.

Don't:

- Don't invent colours, fonts, radii, components, people,
  messages, or call states. No fake features, no "coming soon",
  no disabled-looking button that is actually alive.
- Don't use a lightning bolt, Zap/Bolt icon, or any icon next to
  the wordmark — calligraphic "Sparks" plus blue dot only.
- Don't add gradients beyond the approved blue aurora and white
  glass sheen.
- Don't use AI-slop layout: generic hero, competing loud elements,
  happy-talk copy that could belong to any app.
- Don't break reduced motion, 44pt targets, or dark mode.
- Don't describe Sparks messages as end-to-end encrypted — v1
  messages are plain text; E2E is planned, not built.
