"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { motion, MotionConfig } from "framer-motion";
import { ShieldCheck, Phone, UserPlus, Check, ArrowRight, MessageCircle, Activity, User, X } from "lucide-react";
import { SparkWordmark } from "@/components/brand/SparkWordmark";
import { SparkSplash } from "@/components/brand/SparkSplash";

const spring = { type: "spring" as const, stiffness: 110, damping: 16 };

const FEATURES = [
  {
    icon: UserPlus,
    title: "The Spark Request",
    body: "Nobody can message you until you accept their Spark. No strangers in your inbox, no spam — every conversation starts with your yes.",
    points: ["Accept or decline every request", "No strangers in your inbox", "Block anyone, any time"],
  },
  {
    icon: ShieldCheck,
    title: "Private by design",
    body: "One-to-one chats only, protected by sign-in, row-level security, and encryption in transit and at rest. End-to-end encryption is on the roadmap — we will not claim it before it is built.",
    points: ["One-to-one chats only", "Sign-in and row-level security", "Encrypted in transit and at rest"],
  },
  {
    icon: Phone,
    title: "Calls that feel like calls",
    body: "Real voice and video calls, peer to peer, with a ringtone, a call history you can call back from, and a connection that tries to recover before it gives up on you.",
    points: ["Ringtone and call history", "Tap any call to call back", "Reconnects before it drops"],
  },
];

const HOW_IT_WORKS = [
  { step: "1", title: "Send a Spark", body: "Find someone and send a Spark Request." },
  { step: "2", title: "They say yes", body: "They accept — and only then can you message." },
  { step: "3", title: "Chat & call", body: "Message, share media, and call — voice or video." },
];

export default function LandingPage() {
  // Intro splash, once per browser session — tap to skip. The hero is
  // the landing on every screen size, phone included: a visitor must
  // be able to answer what Sparks is, why it is different, and what to
  // tap next before being sent to a sign-in form.
  // null until the session check runs, so the splash never flashes
  // for a returning visitor. Logged-in users never reach this
  // component at all — the middleware sends them to /chats.
  const [showSplash, setShowSplash] = useState<boolean | null>(null);

  useEffect(() => {
    try {
      const seen = window.sessionStorage.getItem("sparks-splash-seen");
      setShowSplash(!seen);
      if (!seen) window.sessionStorage.setItem("sparks-splash-seen", "1");
    } catch {
      setShowSplash(true);
    }
  }, []);

  if (showSplash === null) {
    return <div className="min-h-screen bg-background" aria-hidden="true" />;
  }

  return (
    <MotionConfig reducedMotion="user">
      {showSplash && <SparkSplash onDone={() => setShowSplash(false)} />}

      {/* v1.4.3: overflow-x-clip, NOT overflow-hidden — `overflow: hidden`
          on this wrapper made it the scroll container, so the nav's
          `sticky top-0` never stuck while the page scrolled (a real
          browser saw the nav vanish after ~0.35 screen of scrolling).
          `clip` still trims the horizontal overflow from the floating
          aurora, but it does NOT
          create a scroll container, so sticky works again. */}
      <div className="app-surface relative min-h-screen flex flex-col overflow-x-clip">
        {/* Rich aurora behind everything — this is what makes the glass
            visible. Frosted panels over a uniform pale grey looked like
            flat white; over these soft blue-grey tones the blur, the
            hairline edge and the sheen actually show. */}
        <div aria-hidden="true" className="landing-aurora" />

        <div className="relative z-10 flex min-h-screen flex-col">
          {/* Sticky glass nav — wordmark home, one primary action.
              Arshan's navigation lesson, restrained: the bar stays put
              and stays quiet; Sparks' 4-tab app nav is untouched. */}
          <nav className="frosted-header sticky top-0 z-10 flex items-center justify-between gap-3 px-5 py-2 md:px-12">
            <Link href="/" className="pressable inline-flex min-h-11 shrink-0 items-center" aria-label="Sparks home">
              <SparkWordmark size="small" />
            </Link>

            <div className="flex items-center gap-2 sm:gap-6">
              <Link href="#how-it-works" className="pressable hidden min-h-11 items-center text-body text-gray-1 transition-colors duration-200 hover:text-ink md:flex">
                How it works
              </Link>
              <Link href="/support" className="pressable hidden min-h-11 items-center text-body text-gray-1 transition-colors duration-200 hover:text-ink sm:flex">
                Support
              </Link>
              <Link href="/login" className="pressable flex min-h-11 items-center px-2 text-body font-medium text-ink transition-opacity duration-200 hover:opacity-70">
                Log In
              </Link>
              <Link
                href="/signup"
                className="pressable flex min-h-11 items-center rounded-full bg-blue px-4 py-2 text-body font-medium text-white transition-colors duration-200 hover:bg-blue-pressed"
              >
                Sign Up
              </Link>
            </div>
          </nav>

          {/* Hero — STRONGER rebuild after Sabeer saw the live quiet
              version and said it was not the UI he expected. Reference
              first: Apple's centered product band (oversized tight
              headline, one subhead, blue pill pair, product as the
              hero object below the copy), the pattern Supahero's
              gallery repeats. Rebuilt in Sparks' own system only:
              calligraphic wordmark, blue #007AFF, system font, blue
              aurora, honest preview, no invented people/messages. */}
          <main className="relative isolate overflow-hidden px-5 pb-20 pt-14 md:px-12 lg:pb-28 lg:pt-20">
            {/* Stronger background animation: three pools of the
                approved blue aurora light, clearly moving on a phone
                (CSS only, transform/opacity, still under reduced
                motion — see .hero-background in globals.css).
                Decorative, so aria-hidden. */}
            <div aria-hidden="true" className="hero-background">
              <span className="hero-aurora-blob hero-aurora-blob--one" />
              <span className="hero-aurora-blob hero-aurora-blob--two" />
              <span className="hero-aurora-blob hero-aurora-blob--three" />
            </div>

            <div className="relative mx-auto flex w-full max-w-4xl flex-col items-center text-center">
              <motion.div
                initial={{ opacity: 0, y: 20 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ ...spring, delay: 0.05 }}
                className="flex min-w-0 flex-col items-center"
              >
                <SparkWordmark size="hero" animate />
                <p className="glass mt-7 inline-flex min-h-11 items-center gap-2 rounded-full px-5 text-footnote font-semibold uppercase tracking-wide text-ink">
                  <span aria-hidden="true" className="h-2 w-2 rounded-full bg-blue" />
                  Private 1-to-1 messaging
                </p>
                <h1 className="text-display mt-6 break-words text-balance text-ink">
                  Every conversation starts with{" "}
                  <span className="text-blue">your yes.</span>
                </h1>
                <p className="hero-subhead mx-auto mt-6 max-w-2xl text-gray-1">
                  Nobody can message you until you accept their Spark
                  Request. Then chat, share media, and call — voice or
                  video.
                </p>

                <div className="mt-9 flex w-full max-w-md flex-col gap-3 sm:w-auto sm:max-w-none sm:flex-row sm:justify-center">
                  <Link
                    href="/signup"
                    className="pressable group inline-flex min-h-[52px] items-center justify-center gap-2 rounded-full bg-blue px-8 py-3.5 text-callout font-semibold text-white transition-colors duration-200 hover:bg-blue-pressed"
                    style={{ boxShadow: "0 12px 32px rgba(0,122,255,0.38)" }}
                  >
                    Create free account
                    <ArrowRight
                      size={18}
                      strokeWidth={2.2}
                      aria-hidden="true"
                      className="transition-transform duration-200 group-hover:translate-x-0.5"
                    />
                  </Link>
                  <Link
                    href="/login"
                    className="pressable glass inline-flex min-h-[52px] items-center justify-center rounded-full px-8 py-3.5 text-callout font-semibold text-ink"
                  >
                    Log In
                  </Link>
                </div>

                <p className="mt-6 inline-flex items-center gap-2 text-footnote font-semibold text-ink">
                  <ShieldCheck size={16} color="var(--color-blue)" strokeWidth={2.2} aria-hidden="true" />
                  No strangers in your inbox
                </p>
              </motion.div>

              {/* Honest product preview as the hero object: the real
                  Spark Request handshake and empty state, no invented
                  people, messages, or call state. Decorative for
                  assistive tech; the copy above carries the meaning. */}
              <motion.div
                initial={{ opacity: 0, y: 36 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ ...spring, delay: 0.18 }}
                className="relative mt-14 flex w-full min-w-0 justify-center lg:mt-16"
                aria-hidden="true"
              >
                <div aria-hidden="true" className="hero-phone-glow" />
                <div className="hero-phone-float relative">
                  <div
                    className="glass-strong relative aspect-[9/19] w-[min(340px,88vw)] rounded-[52px] p-3"
                    style={{
                      background: "rgba(29,29,31,0.94)",
                      boxShadow: "0 32px 80px rgba(0,122,255,0.30), 0 18px 44px rgba(29,29,31,0.22)",
                    }}
                  >
                    <div className="relative flex h-full w-full flex-col overflow-hidden rounded-[40px] bg-surface px-5 pb-5 pt-12">
                      <div className="absolute left-1/2 top-0 h-6 w-28 -translate-x-1/2 rounded-b-2xl bg-ink" />
                      <div className="flex justify-center">
                        <SparkWordmark size="medium" />
                      </div>

                      {/* The signature handshake, shown as real UI */}
                      <div className="glass-card mt-8 rounded-[28px] px-5 py-5 text-center">
                        <span className="glass mx-auto flex h-12 w-12 items-center justify-center rounded-2xl">
                          <UserPlus size={22} color="var(--color-blue)" strokeWidth={1.9} />
                        </span>
                        <p className="mt-3 text-body font-semibold text-ink">Spark Request</p>
                        <p className="mt-1 text-footnote text-gray-1">
                          Nothing starts until you say yes.
                        </p>
                        <div className="mt-4 flex gap-2">
                          <span className="flex min-h-11 flex-1 items-center justify-center gap-1.5 rounded-full bg-blue text-subhead font-semibold text-white">
                            <Check size={16} strokeWidth={2.5} /> Accept
                          </span>
                          <span className="glass flex min-h-11 flex-1 items-center justify-center gap-1.5 rounded-full text-subhead font-semibold text-ink">
                            <X size={16} strokeWidth={2.5} /> Decline
                          </span>
                        </div>
                      </div>

                      <div className="mt-4 rounded-[28px] bg-gray-2 px-5 py-5 text-center">
                        <p className="text-body font-semibold text-ink">No chats yet</p>
                        <p className="mt-1 text-footnote text-gray-1">
                          Search for people and send a Spark Request to connect.
                        </p>
                      </div>

                      <p className="mt-auto pt-6 text-center text-footnote font-medium text-gray-1">
                        Preview of the real app
                      </p>

                      {/* Real 4-tab bar, as in the app */}
                      <div className="glass mt-3 flex items-center justify-around rounded-full px-2 py-2">
                        <span className="flex flex-col items-center gap-0.5 text-blue">
                          <MessageCircle size={20} strokeWidth={2} />
                          <span className="text-[11px] font-semibold">Chats</span>
                        </span>
                        <span className="flex flex-col items-center gap-0.5 text-gray-1">
                          <Phone size={20} strokeWidth={2} />
                          <span className="text-[11px] font-medium">Calls</span>
                        </span>
                        <span className="flex flex-col items-center gap-0.5 text-gray-1">
                          <Activity size={20} strokeWidth={2} />
                          <span className="text-[11px] font-medium">Activity</span>
                        </span>
                        <span className="flex flex-col items-center gap-0.5 text-gray-1">
                          <User size={20} strokeWidth={2} />
                          <span className="text-[11px] font-medium">Profile</span>
                        </span>
                      </div>
                    </div>
                  </div>
                </div>
              </motion.div>
            </div>
          </main>

          {/* How it works */}
          <section id="how-it-works" className="px-6 md:px-12 pb-16">
            <div className="w-full max-w-7xl mx-auto">
              <motion.h2
                initial={{ opacity: 0, y: 16 }}
                whileInView={{ opacity: 1, y: 0 }}
                viewport={{ once: true, margin: "-80px" }}
                transition={spring}
                className="text-title font-semibold tracking-tight text-ink text-center"
              >
                How Sparks works
              </motion.h2>
              {/* Three steps, separated by space not by three identical
                  cards — the old version was three equal glass cards in
                  a row, the classic AI-generated look. A numbered flow
                  reads as steps, not as a card grid. */}
              <div className="mt-10 flex flex-col md:flex-row gap-8 md:gap-12 md:justify-center">
                {HOW_IT_WORKS.map((step, i) => (
                  <motion.div
                    key={step.title}
                    initial={{ opacity: 0, y: 24 }}
                    whileInView={{ opacity: 1, y: 0 }}
                    viewport={{ once: true, margin: "-80px" }}
                    transition={{ ...spring, delay: i * 0.1 }}
                    className="flex gap-4 md:max-w-xs"
                  >
                    <span className="shrink-0 w-10 h-10 rounded-full bg-blue text-white text-body font-semibold flex items-center justify-center">
                      {step.step}
                    </span>
                    <span>
                      <span className="block text-body font-semibold text-ink">{step.title}</span>
                      <span className="block mt-1 text-body leading-relaxed text-gray-1">{step.body}</span>
                    </span>
                  </motion.div>
                ))}
              </div>
            </div>
          </section>

          {/* What makes Sparks different — only real features, no invented claims */}
          <section className="px-6 md:px-12 pb-16">
            <div className="w-full max-w-7xl mx-auto">
              <motion.h2
                initial={{ opacity: 0, y: 16 }}
                whileInView={{ opacity: 1, y: 0 }}
                viewport={{ once: true, margin: "-80px" }}
                transition={spring}
                className="text-title font-semibold tracking-tight text-ink text-center"
              >
                What makes Sparks different
              </motion.h2>
              <motion.p
                initial={{ opacity: 0, y: 16 }}
                whileInView={{ opacity: 1, y: 0 }}
                viewport={{ once: true, margin: "-80px" }}
                transition={{ ...spring, delay: 0.08 }}
                className="mt-3 text-body text-gray-1 text-center max-w-xl mx-auto"
              >
                Not another copy of the big chat apps. Three things, done properly.
              </motion.p>
              <div className="mt-10 grid gap-4 md:grid-cols-3">
                {FEATURES.map((feature, i) => (
                  <motion.div
                    key={feature.title}
                    initial={{ opacity: 0, y: 24 }}
                    whileInView={{ opacity: 1, y: 0 }}
                    viewport={{ once: true, margin: "-80px" }}
                    transition={{ ...spring, delay: i * 0.1 }}
                    whileHover={{ y: -4 }}
                    className="glass-card glass-sheen rounded-[28px] p-6"
                  >
                    <div className="glass w-11 h-11 rounded-2xl flex items-center justify-center mb-4">
                      <feature.icon size={20} color="var(--color-blue)" strokeWidth={1.8} />
                    </div>
                    <h3 className="text-body font-semibold text-ink">{feature.title}</h3>
                    <p className="mt-2 text-body leading-relaxed text-gray-1">{feature.body}</p>
                    <ul className="mt-4 space-y-2">
                      {feature.points.map((point) => (
                        <li key={point} className="flex items-start gap-2 text-body text-ink/70">
                          <Check size={16} color="var(--color-blue)" strokeWidth={2.5} className="shrink-0 mt-0.5" />
                          {point}
                        </li>
                      ))}
                    </ul>
                  </motion.div>
                ))}
              </div>
            </div>
          </section>

          {/* Closing wordmark */}
          <section className="px-6 md:px-12 pb-16">
            <motion.div
              initial={{ opacity: 0, y: 16 }}
              whileInView={{ opacity: 1, y: 0 }}
              viewport={{ once: true, margin: "-80px" }}
              transition={spring}
              className="w-full max-w-7xl mx-auto glass-card rounded-[32px] px-6 py-10 flex flex-col items-center text-center"
            >
              <SparkWordmark size="large" />
              <p className="text-body text-gray-1 mt-3 max-w-md">
                Your people, your yes. Start a conversation that starts with you.
              </p>
              <Link
                href="/signup"
                className="pressable mt-6 text-body font-medium text-white bg-blue px-7 py-4 rounded-full hover:bg-blue-pressed transition-colors"
              >
                Create Account — it&apos;s free
              </Link>
            </motion.div>
          </section>

          {/* Footer */}
          <footer className="px-6 md:px-12 py-6 flex flex-col sm:flex-row items-center justify-between gap-3 text-caption text-gray-1">
            <span>© {new Date().getFullYear()} Sparks</span>
            <div className="flex gap-5">
              <Link href="/privacy" className="hover:text-ink/70 transition-colors min-h-11 inline-flex items-center">Privacy Policy</Link>
              <Link href="/terms" className="hover:text-ink/70 transition-colors min-h-11 inline-flex items-center">Terms</Link>
              <Link href="/support" className="hover:text-ink/70 transition-colors min-h-11 inline-flex items-center">Support</Link>
            </div>
          </footer>
        </div>
      </div>
    </MotionConfig>
  );
}
