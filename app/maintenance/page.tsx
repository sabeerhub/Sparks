/**
 * app/maintenance/page.tsx — Maintenance page (Phase 5, migration 0043).
 *
 * Shown to signed-in non-admin users while platform_settings
 * maintenance_mode is true (see the check in
 * middleware/auth-middleware.ts). Admins still enter the admin panel.
 * Plain words, no emoji, no gradients.
 */
export default function MaintenancePage() {
  return (
    <div
      className="min-h-dvh flex items-center justify-center px-6"
      style={{ background: "var(--color-gray-2)" }}
    >
      <div className="glass-card rounded-[28px] px-6 py-8 max-w-[480px] w-full text-center">
        <h1 className="text-title font-bold" style={{ color: "var(--color-black)" }}>
          Sparks is under maintenance
        </h1>
        <p className="text-body mt-3" style={{ color: "var(--color-gray-1)" }}>
          We are making Sparks better right now. Please check back in a
          little while — your chats and messages will be here when we are
          done.
        </p>
        <p className="text-body mt-3" style={{ color: "var(--color-gray-1)" }}>
          If this keeps showing for a long time, please try again later.
        </p>
      </div>
    </div>
  );
}
