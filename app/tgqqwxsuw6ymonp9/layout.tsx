/**
 * app/tgqqwxsuw6ymonp9/layout.tsx
 * ─────────────────────────────────────────────────────────────────────────
 * Sparks Control — shell for /tgqqwxsuw6ymonp9/* (Phase 1). Server component.
 *
 * Defense in depth, on top of the middleware guard: the layout re-checks
 * the admin role server-side (createServerSupabaseClient + is_admin()
 * RPC) before rendering anything. The middleware already refuses
 * non-admins, but a page must never trust the middleware alone — if a
 * route were ever reached past it, this check still refuses. A non-admin
 * is sent to /chats; a signed-out user to /login. Nothing about the
 * admin area renders for either.
 *
 * The MFA (AAL2) check lives ONLY in the middleware: the layout does
 * not repeat it, because the challenge page (the MFA challenge page) is a child
 * of this layout and must stay reachable at AAL1. Re-checking AAL here
 * would lock the admin out of the challenge itself.
 */
import { redirect } from "next/navigation";
import { createServerSupabaseClient } from "@/lib/supabase-server";
import { ControlNav } from "@/components/control/ControlNav";

export default async function ControlLayout({ children }: { children: React.ReactNode }) {
  const supabase = createServerSupabaseClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    redirect("/login");
  }

  // 2026-12-07 — pass user.id explicitly (see middleware note: the
  // RPC's auth.uid() default can be null on a fresh sign-in, wrongly
  // refusing the owner). (supabase as any): arg-bearing RPCs use the
  // repo's established cast (auth-service, call-service, chat-service).
  const { data: isAdmin, error } = await (supabase as any).rpc("is_admin", { p_user: user.id });
  if (error || !isAdmin) {
    redirect("/chats");
  }

  // COORDINATOR FIX (2026-12-07): nav queue badges. Phase 2 built the
  // optional `counts` prop on ControlNav and Phase 5 added the three
  // counts to admin_home_counts (0043), but neither phase wired the
  // layout to fetch them — the badges never showed. Fetch here (one
  // cheap aggregate call per admin navigation) and pass them through.
  // Any failure leaves the badges hidden; it never blocks the panel.
  let counts:
    | { pendingVerifications?: number; pendingReports?: number; criticalEvents?: number }
    | undefined;
  try {
    const { data: homeCounts } = await (supabase as any).rpc("admin_home_counts", {
      p_tz: "Africa/Lagos",
    });
    if (homeCounts && homeCounts.ok === true) {
      counts = {
        pendingVerifications:
          typeof homeCounts.pending_verifications === "number"
            ? homeCounts.pending_verifications
            : undefined,
        pendingReports:
          typeof homeCounts.pending_reports === "number" ? homeCounts.pending_reports : undefined,
        criticalEvents:
          typeof homeCounts.critical_events_today === "number"
            ? homeCounts.critical_events_today
            : undefined,
      };
    }
  } catch {
    counts = undefined;
  }

  return (
    <div className="app-surface md:flex md:h-dvh md:w-full">
      <ControlNav counts={counts} />
      {/* One centred container for every section: content pages cap at
          960px, centred, on PC; on mobile it is full-width. Pages keep
          their own padding but no longer set their own max-width
          (Settings keeps a deliberate narrower 760px inner cap, centred
          inside this shell). overflow-x-clip stops any page-level
          sideways scroll without creating a scroll container, so the
          sticky first columns inside tables still work. */}
      <main className="min-w-0 overflow-x-clip md:flex-1 md:min-w-0 md:h-dvh md:overflow-y-auto">
        <div className="mx-auto w-full max-w-[960px]">{children}</div>
      </main>
    </div>
  );
}
