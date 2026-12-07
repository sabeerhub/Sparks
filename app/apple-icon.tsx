// app/apple-icon.tsx — Sparks Apple touch icon (180x180 PNG),
// generated at build time. Same story as app/icon.tsx: binary
// files cannot be pushed from this repo, so the icon is drawn in
// code and Vercel renders the PNG.
//
// Same v6.0 "Diamond" as app/icon.svg and app/icon.tsx, on the
// same 512 grid, scaled into the 180x180 tile via viewBox — the
// geometry is identical, only the raster size differs. Full-bleed
// white, fully opaque (iOS applies its own rounded mask, so the
// tile must have no transparency and no rounded corners of its
// own). Diamond in Sparks blue #007AFF on white, per the owner's
// colour rule.
import { ImageResponse } from "next/og";

export const size = {
  width: 180,
  height: 180,
};

export const contentType = "image/png";

const BLUE = "#007AFF";
const WHITE = "#FFFFFF";

// v6.0 diamond, 512 grid (identical to app/icon.svg):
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

export default function AppleIcon() {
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
        <svg width="180" height="180" viewBox="0 0 512 512">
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
