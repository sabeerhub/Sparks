import type { NextRequest } from "next/server";
import { authMiddleware } from "@/middleware/auth-middleware";

export function middleware(request: NextRequest) {
  return authMiddleware(request);
}

export const config = {
  matcher: [
    /*
     * Match all paths except static assets and Next.js internals.
     * manifest.webmanifest is excluded on purpose: the generated
     * manifest (app/manifest.ts) must be fetchable by logged-out
     * visitors, or a new visitor can never add Sparks to their
     * home screen — the auth middleware would 307 it to /login.
     * icon and apple-icon are excluded for the same reason: the
     * dynamic icon routes (app/icon.tsx, app/apple-icon.tsx)
     * are served extensionless at /icon and /apple-icon, so the
     * .png/.svg extension rule does not cover them, and without
     * this exclusion a logged-out visitor's tab icon and home
     * screen icon would 307 to /login instead of loading.
     * (The favicon.ico exclusion is now dead config — no such
     * file exists — but it is harmless, so it stays.)
     * sw.js is excluded for the same reason: the service worker
     * must be fetchable by the browser even when the session has
     * expired, or push delivery breaks — the browser re-fetches
     * the worker on its own, and a 307 to /login would return
     * HTML as the worker script.
     */
    "/((?!_next/static|_next/image|favicon.ico|manifest.webmanifest|icon|apple-icon|sw.js|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)",
  ],
};
