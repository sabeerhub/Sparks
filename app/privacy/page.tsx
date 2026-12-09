import Link from "next/link";

export const metadata = {
  title: "Privacy Policy — Sparks",
};

const SECTIONS = [
  ["1. Introduction", "s1"],
  ["2. Information We Collect", "s2"],
  ["3. How We Protect Your Data", "s3"],
  ["4. How We Use Your Information", "s4"],
  ["5. Sharing Your Information", "s5"],
  ["6. Your Choices and Controls", "s6"],
  ["7. Data Retention", "s7"],
  ["8. Children's Privacy", "s8"],
  ["9. Changes to This Policy", "s9"],
  ["10. Contact Us", "s10"],
] as const;

export default function PrivacyPolicyPage() {
  return (
    <div className="app-surface min-h-screen">
      <div className="max-w-2xl mx-auto px-6 py-12">
        <Link href="/" aria-label="Back to home" className="pressable inline-flex items-center min-h-11 px-2 -ml-2 text-body font-medium text-blue">← Back to home</Link>

        <h1 className="text-title font-bold mt-6 mb-2 text-ink">Privacy Policy</h1>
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
            <h2 className="text-body font-semibold text-ink mb-2">1. Introduction</h2>
            <p>
              This Privacy Policy explains what information Sparks ("we," "our," "the app") collects, how
              it&apos;s used, and the choices you have. By using Sparks, you agree to the practices described here.
            </p>
          </section>

          <section id="s2">
            <h2 className="text-body font-semibold text-ink mb-2">2. Information We Collect</h2>
            <p className="mb-2"><strong>Account information:</strong> your email address, username, full name, and password (stored securely by our authentication provider, never in plain text).</p>
            <p className="mb-2"><strong>Date of birth:</strong> the date you enter at signup, so we can check you are at least 13. It is stored separately from your public profile and only you can see it.</p>
            <p className="mb-2"><strong>Profile information:</strong> anything you choose to add — avatar, bio, and location.</p>
            <p className="mb-2"><strong>Messages and media:</strong> text messages, images, files, and voice notes you send are stored on our servers so they can be delivered and kept in your chat history.</p>
            <p className="mb-2"><strong>Device and session data:</strong> browser type, operating system, device type, and an approximate location (city/country, derived from IP address) each time you sign in, so you can manage which devices are logged in.</p>
            <p><strong>Usage data:</strong> Spark connections, Sparks point activity, notification preferences, and call metadata (who called whom, call type, and duration — not call audio/video content itself).</p>
          </section>

          <section id="s3">
            <h2 className="text-body font-semibold text-ink mb-2">3. How We Protect Your Data</h2>
            <p className="mb-2">
              All data in transit is protected with HTTPS/TLS encryption. Data at rest in our database is encrypted
              by our infrastructure provider. Access to your data is restricted using row-level security policies,
              meaning our database itself enforces that you can only read data you&apos;re authorized to see.
            </p>
            <p>
              <strong>Important:</strong> messages are currently stored in a readable (not end-to-end encrypted)
              form on our servers, protected by the safeguards above. This means that, in principle, we could
              access message content if required for security, legal, or support purposes. We do not read your
              messages as a matter of routine. Voice and video calls connect directly between participants&apos;
              devices (peer-to-peer) and are not recorded or stored by us.
            </p>
          </section>

          <section id="s4">
            <h2 className="text-body font-semibold text-ink mb-2">4. How We Use Your Information</h2>
            <p>We use your information to: provide and operate the messaging service; show your profile to other users per your privacy settings; send notifications you&apos;ve opted into; maintain account security and detect abuse; and improve the app&apos;s reliability and features.</p>
          </section>

          <section id="s5">
            <h2 className="text-body font-semibold text-ink mb-2">5. Sharing Your Information</h2>
            <p>
              We do not sell your personal data. Information is shared only with: other users, according to what
              your profile and privacy settings make visible; service providers who help operate the app
              (our hosting, database, and authentication infrastructure); and authorities, if required by law.
            </p>
          </section>

          <section id="s6">
            <h2 className="text-body font-semibold text-ink mb-2">6. Your Choices and Controls</h2>
            <p>
              Within the app&apos;s Settings, you can control who sees your last-seen time, online status, read
              receipts, typing indicator, and profile visibility; choose who can send you Spark Requests; block
              other users; manage notification preferences; download a copy of your data; and delete your
              account. Deleting closes your account at once and permanently erases it after 90 days — within
              those 90 days, signing in and choosing to come back restores it, once a year. After 90 days it
              cannot be recovered.
            </p>
          </section>

          <section id="s7">
            <h2 className="text-body font-semibold text-ink mb-2">7. Data Retention</h2>
            <p className="mb-2">
              We keep your information for as long as your account is active. If you ask to delete your account,
              it closes immediately and is permanently erased after 90 days. Within those 90 days you can sign
              in and bring it back, once a year. After 90 days it cannot be recovered.
            </p>
            <p>
              Some safety records are kept longer than your account, and never longer than 2 years: security
              logs up to 1 year, records about reports made against an account up to 1 year (the reported
              evidence itself for 90 days after a case closes), and the admin audit log up to 2 years. Reported
              evidence is kept separately even after an account is deleted, while a case or a legal request
              needs it. We keep data longer only where the law requires it.
            </p>
          </section>

          <section id="s8">
            <h2 className="text-body font-semibold text-ink mb-2">8. Children&apos;s Privacy</h2>
            <p>Sparks is not directed at children under 13, and we do not knowingly collect information from them.</p>
          </section>

          <section id="s9">
            <h2 className="text-body font-semibold text-ink mb-2">9. Changes to This Policy</h2>
            <p>We may update this policy as the app evolves. We&apos;ll update the date at the top of this page when changes are made.</p>
          </section>

          <section id="s10">
            <h2 className="text-body font-semibold text-ink mb-2">10. Contact Us</h2>
            <p className="mb-1">Questions about this policy? Reach us at:</p>
            <a href="mailto:support@sparkschat.app" className="pressable inline-flex items-center min-h-11 text-body font-medium text-blue">support@sparkschat.app</a>
          </section>
        </div>
      </div>
    </div>
  );
}
