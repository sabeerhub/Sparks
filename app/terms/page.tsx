import Link from "next/link";

export const metadata = {
  title: "Terms of Service — Sparks",
};

const SECTIONS = [
  ["1. Acceptance of Terms", "s1"],
  ["2. Eligibility", "s2"],
  ["3. Your Account", "s3"],
  ["4. Acceptable Use", "s4"],
  ["5. Content Responsibility", "s5"],
  ["6. Sparks and Virtual Points", "s6"],
  ["7. Calls", "s7"],
  ["8. Termination", "s8"],
  ["9. Disclaimer of Warranties", "s9"],
  ["10. Limitation of Liability", "s10"],
  ["11. Changes to These Terms", "s11"],
  ["12. Contact", "s12"],
] as const;

export default function TermsPage() {
  return (
    <div className="app-surface min-h-screen">
      <div className="max-w-2xl mx-auto px-6 py-12">
        <Link href="/" aria-label="Back to home" className="pressable inline-flex items-center min-h-11 px-2 -ml-2 text-body font-medium text-blue">← Back to home</Link>

        <h1 className="text-title font-bold mt-6 mb-2 text-ink">Terms of Service</h1>
        <p className="text-body text-ink/50 mb-8">Last updated: December 2026</p>

        <nav aria-label="On this page" className="glass-card rounded-[28px] p-6 mb-8">
          <p className="text-body font-semibold text-ink mb-1">On this page</p>
          <ul>
            {SECTIONS.map(([label, id]) => (
              <li key={id}>
                <a href={`#${id}`} className="pressable flex items-center min-h-11 text-body text-blue">{label}</a>
              </li>
            ))}
          </ul>
        </nav>

        <div className="glass-card rounded-[28px] p-6 md:p-8 space-y-8 text-body leading-relaxed text-ink/80">
          <section id="s1">
            <h2 className="text-body font-semibold text-ink mb-2">1. Acceptance of Terms</h2>
            <p>By creating an account or using Sparks, you agree to these Terms of Service and our Privacy Policy. If you don&apos;t agree, please don&apos;t use the app.</p>
          </section>

          <section id="s2">
            <h2 className="text-body font-semibold text-ink mb-2">2. Eligibility</h2>
            <p>You must be at least 13 years old to use Sparks. By creating an account, you confirm that you meet this requirement and that the information you provide is accurate.</p>
          </section>

          <section id="s3">
            <h2 className="text-body font-semibold text-ink mb-2">3. Your Account</h2>
            <p>You&apos;re responsible for keeping your password secure and for all activity under your account. Notify us immediately if you suspect unauthorized access.</p>
          </section>

          <section id="s4">
            <h2 className="text-body font-semibold text-ink mb-2">4. Acceptable Use</h2>
            <p className="mb-2">You agree not to use Sparks to:</p>
            <ul className="list-disc pl-5 space-y-1">
              <li>Harass, threaten, or abuse other users</li>
              <li>Send spam, malware, or unsolicited advertising</li>
              <li>Impersonate another person or entity</li>
              <li>Share content that is illegal, hateful, or exploitative</li>
              <li>Attempt to access other users&apos; accounts or data without authorization</li>
              <li>Interfere with or disrupt the service or its infrastructure</li>
            </ul>
          </section>

          <section id="s5">
            <h2 className="text-body font-semibold text-ink mb-2">5. Content Responsibility</h2>
            <p>You retain ownership of the messages and media you send. You&apos;re solely responsible for the content you share and for having the right to share it. We may remove content or suspend accounts that violate these Terms.</p>
          </section>

          <section id="s6">
            <h2 className="text-body font-semibold text-ink mb-2">6. Sparks and Virtual Points</h2>
            <p>Sparks points earned through app activity have no monetary value, cannot be exchanged for cash, and may be adjusted or removed if we detect abuse of the system.</p>
          </section>

          <section id="s7">
            <h2 className="text-body font-semibold text-ink mb-2">7. Calls</h2>
            <p>Voice and video calls connect directly between users&apos; devices (peer to peer). Sparks does not record your calls. If you record a call yourself using another tool, you&apos;re responsible for having consent from the other participant before recording, in accordance with applicable law in your location.</p>
          </section>

          <section id="s8">
            <h2 className="text-body font-semibold text-ink mb-2">8. Termination</h2>
            <p>You may delete your account at any time from Settings. Deleting closes your account at once and permanently erases it after 90 days — within those 90 days, signing in and choosing to come back restores it, once a year. After 90 days it cannot be recovered. We may suspend or terminate accounts that violate these Terms, at our discretion.</p>
          </section>

          <section id="s9">
            <h2 className="text-body font-semibold text-ink mb-2">9. Disclaimer of Warranties</h2>
            <p>Sparks is provided "as is." We don&apos;t guarantee the service will be uninterrupted, error-free, or completely secure.</p>
          </section>

          <section id="s10">
            <h2 className="text-body font-semibold text-ink mb-2">10. Limitation of Liability</h2>
            <p>To the fullest extent permitted by law, Sparks is not liable for indirect, incidental, or consequential damages arising from your use of the service.</p>
          </section>

          <section id="s11">
            <h2 className="text-body font-semibold text-ink mb-2">11. Changes to These Terms</h2>
            <p>We may update these Terms from time to time. Continued use of the app after changes means you accept the updated Terms.</p>
          </section>

          <section id="s12">
            <h2 className="text-body font-semibold text-ink mb-2">12. Contact</h2>
            <p className="mb-1">Questions about these Terms? Reach us at:</p>
            <a href="mailto:support@sparkschat.app" className="pressable inline-flex items-center min-h-11 text-body font-medium text-blue">support@sparkschat.app</a>
          </section>
        </div>
      </div>
    </div>
  );
}
