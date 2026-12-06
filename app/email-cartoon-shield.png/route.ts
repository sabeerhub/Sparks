// app/email-cartoon-shield.png/route.ts
// Serves the emotion cartoon for the security-alert email (shield: protected, reassured) for the Sparks email templates.
// The image bytes live as base64 text in lib/email-images.ts on purpose:
// the GitHub snapshot push carries text files only, so no binary image
// may live in this repo. The route is static content, cached forever.

import { NextResponse } from "next/server";
import { EMAIL_CARTOON_SHIELD_BASE64, EMAIL_IMAGE_CONTENT_TYPE } from "@/lib/email-images";

export function GET() {
  const body = Buffer.from(EMAIL_CARTOON_SHIELD_BASE64, "base64");
  return new NextResponse(body, {
    headers: {
      "Content-Type": EMAIL_IMAGE_CONTENT_TYPE,
      "Cache-Control": "public, max-age=31536000, immutable",
    },
  });
}
