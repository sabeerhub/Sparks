import Link from "next/link";

export const metadata = {
  title: "Support — Sparks",
};

const FAQS = [
  { q: "How do I connect with someone?", a: "Search for their username, open their profile, and send a Spark Request. Once they accept, you can start chatting." },
  { q: "How do Sparks (points) work?", a: "You earn Sparks for account milestones — like completing your profile or connecting with new people. Your Spark count is shown on your profile." },
  { q: "Can I control who sees my activity?", a: "Yes — under Settings → Privacy, you can control your last-seen visibility, online status, read receipts, typing indicator, and who can send you Spark Requests." },
  { q: "How do I delete my account?", a: "Go to Settings → Account → Delete Account. Your account closes at once and is permanently erased after 90 days — within those 90 days, signing in and choosing to come back restores it, once a year. After 90 days it cannot be recovered." },
  { q: "Are my calls recorded?", a: "No. Voice and video calls connect directly between devices and are never recorded or stored by Sparks." },
];

export default function SupportPage() {
  return (
    <div className="app-surface min-h-screen">
      <div className="max-w-2xl mx-auto px-6 py-12">
        <Link href="/" aria-label="Back to home" className="pressable inline-flex items-center min-h-11 px-2 -ml-2 text-body font-medium text-blue">← Back to home</Link>

        <h1 className="text-title font-bold mt-6 mb-2 text-ink">Support</h1>
        <p className="text-body text-ink/60 mb-8">
          Need help? Check the questions below, or email us directly at{" "}
          <a href="mailto:support@sparkschat.app" className="pressable inline-flex items-center min-h-11 text-body font-medium text-blue">support@sparkschat.app</a>.
        </p>

        <h2 className="text-body font-semibold text-ink mb-4">Frequently Asked Questions</h2>
        <div className="space-y-4">
          {FAQS.map((faq) => (
            <div key={faq.q} className="glass-card rounded-[24px] p-5">
              <h3 className="text-body font-semibold text-ink mb-1">{faq.q}</h3>
              <p className="text-body text-ink/70 leading-relaxed">{faq.a}</p>
            </div>
          ))}
        </div>

        <div className="glass-card mt-10 p-5 rounded-2xl">
          <h3 className="text-body font-semibold text-ink mb-1">Still need help?</h3>
          <p className="text-body text-ink/60 mb-3">Our team typically responds within 24 hours.</p>
          <a href="mailto:support@sparkschat.app" className="pressable inline-flex items-center min-h-11 text-body font-semibold text-white px-4 rounded-full" style={{ background: "#007AFF" }}>
            Email Support
          </a>
        </div>
      </div>
    </div>
  );
}
