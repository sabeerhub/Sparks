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

  return (
    <div className="app-surface md:flex md:h-dvh md:w-full">
      <ControlNav />
      <main className="md:flex-1 md:min-w-0 md:h-dvh md:overflow-y-auto">{children}</main>
    </div>
  );
}
