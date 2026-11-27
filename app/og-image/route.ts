// app/og-image/route.ts
// Serves the Sparks share-preview image (og:image / twitter:image).
// The image bytes live as base64 text in lib/og-image.ts on purpose:
// the GitHub snapshot push carries text files only, so no binary image
// may live in this repo. The route is static content, cached forever.

import { NextResponse } from "next/server";
import { OG_IMAGE_BASE64, OG_IMAGE_CONTENT_TYPE } from "@/lib/og-image";

export function GET() {
  const body = Buffer.from(OG_IMAGE_BASE64, "base64");
  return new NextResponse(body, {
    headers: {
      "Content-Type": OG_IMAGE_CONTENT_TYPE,
      "Cache-Control": "public, max-age=31536000, immutable",
    },
  });
}
