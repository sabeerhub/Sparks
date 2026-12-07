// app/icon.tsx — Sparks app icon (512x512 PNG), generated at build time.
//
// WHY DYNAMIC: the repo is pushed with a text-only snapshot tool —
// binary PNG/ICO files can never be pushed, so the v5.0 raster icons
// (public/icon-512.png, icon-192.png, apple-touch-icon.png,
// favicon.ico) could never go live. Next.js dynamic icons fix that:
// this file is text, it is pushed, and Vercel renders the PNG at
// build time. No binary files in the repo at all.
//
// THE MARK (v6.0 "Diamond", geometry copied exactly from
// app/icon.svg, same 512 grid): redrawn from the owner's pick —
// Flaticon diamond 11387991 — as Sparks' own drawing. The
// Flaticon FILE is not shipped. A wide crown split into 3 facets
// (left, centre, right) by clean white gaps; a pavilion split
// into 3 facets (left, centre triangle, right) by clean white
// gaps; THREE short shine rays above the crown (centre one
// tallest); a short horizontal base line under the bottom point.
// The shine rays and the base line are part of the mark — they
// are what make it read as a diamond instantly.
//
// COLOUR (owner's rule): the diamond is Sparks blue #007AFF on
// a WHITE tile — the blue diamond on white is the look.
// (v5.0 and earlier were flipped: white diamond on blue.)
//
// Full-bleed white (no rounded corners) on purpose, like the
// v5.0 PNGs were full-bleed blue: this is the maskable icon, and
// maskable icons must be opaque to the edges. The gem spans
// 110..401 x 102..409 — well inside the 204.8px maskable safe
// radius. The SVG source (app/icon.svg) keeps its rx=112 white
// squircle; the raster icon is the same diamond on the same
// white, just full-bleed.
import { ImageResponse } from "next/og";

export const size = {
  width: 512,
  height: 512,
};

export const contentType = "image/png";

const BLUE = "#007AFF";
const WHITE = "#FFFFFF";

// v6.0 diamond, 512 grid (identical to app/icon.svg):
// Crown trapezoid, pavilion triangle, facet gaps (white, 10),
// shine rays (blue, 8, round caps), base line (blue, 8).
const CROWN_PATH = "M143 154 L368 154 L401 231 L110 231 Z";
const PAVILION_PATH = "M110 241 L401 241 L256 400 Z";
const GAP_PATHS = [
  "M205 154 L191 231", // crown left gap
  "M306 154 L320 231", // crown right gap
  "M191 241 L256 400", // pavilion left gap
  "M320 241 L256 400", // pavilion right gap
];
const RAY_PATHS = [
  "M210 110 L216 128", // left ray (leans out)
  "M256 106 L256 132", // centre ray (tallest)
  "M301 110 L295 128", // right ray (leans out)
];
const BASE_LINE_PATH = "M187 405 L324 405";

export default function Icon() {
  return new ImageResponse(
    (
      <div
        style={{
          display: "flex",
          width: "100%",
          height: "100%",
          background: WHITE,
        }}
      >
        <svg width="512" height="512" viewBox="0 0 512 512">
          <path fill={BLUE} d={CROWN_PATH} />
          <path fill={BLUE} d={PAVILION_PATH} />
          {GAP_PATHS.map((d) => (
            <path key={d} d={d} fill="none" stroke={WHITE} strokeWidth={10} />
          ))}
          {RAY_PATHS.map((d) => (
            <path
              key={d}
              d={d}
              fill="none"
              stroke={BLUE}
              strokeWidth={8}
              strokeLinecap="round"
            />
          ))}
          <path
            d={BASE_LINE_PATH}
            fill="none"
            stroke={BLUE}
            strokeWidth={8}
            strokeLinecap="round"
          />
        </svg>
      </div>
    ),
    {
      ...size,
    },
  );
}
