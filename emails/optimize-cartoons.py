#!/usr/bin/env python3
"""Optimize the 8 Sparks email cartoons for sending.

- Auto-crops near-white borders (content bounding box + padding).
- Normalizes near-white (>=248 on all channels) to pure white so the
  image blends into the email's white background.
- Resizes to 192px wide (2x the 88px display size, for retina).
- Saves optimized PNGs to ~/workspace/sparks/public/email-cartoon-*.png
  (the files the templates reference on sparkes.vercel.app).
"""
import os

from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__))
RAW_DIR = os.path.join(HERE, "cartoons-raw")
OUT_DIR = os.path.join(HERE, "..", "public")

MAPPING = {
    "media-generation-cartoon-shield-0-ddf2d804-efe1-44ab-bc3c-2501748d1f36.png": "email-cartoon-shield.png",
    "media-generation-cartoon-relieved-0-c69bdcff-92db-4ecc-9348-49f06cb5aa69.png": "email-cartoon-relieved.png",
    "media-generation-cartoon-envelope-0-68faf8e1-6add-41bc-81f5-86dbaee5ecc6.png": "email-cartoon-envelope.png",
    "media-generation-cartoon-linked-0-5bb67994-863b-4e67-9155-5f259ad8ff48.png": "email-cartoon-linked.png",
    "media-generation-cartoon-unlinked-0-5ca345b3-b95a-4770-906e-9f7b99bb71e6.png": "email-cartoon-unlinked.png",
    "media-generation-cartoon-mfa-on-0-5a8fd96d-1f2c-46ab-94dd-4a2148986c5f.png": "email-cartoon-mfa-on.png",
    "media-generation-cartoon-mfa-off-0-db13e6d3-4d1e-48b6-a465-1e1d4d4655b2.png": "email-cartoon-mfa-off.png",
    "media-generation-cartoon-phone-0-9b74152b-fd76-4261-9ec2-ebb0ba70dbb9.png": "email-cartoon-phone.png",
}

TARGET_WIDTH = 192
PAD = 16


def process(src_path: str, dst_path: str) -> tuple[int, int, int]:
    img = Image.open(src_path).convert("RGB")
    # Normalize near-white to pure white.
    px = img.load()
    w, h = img.size
    for y in range(h):
        for x in range(w):
            r, g, b = px[x, y]
            if r >= 248 and g >= 248 and b >= 248:
                px[x, y] = (255, 255, 255)
    # Bounding box of non-white content, from a thresholded mask
    # (white is non-zero, so getbbox() on the RGB image would return
    # the whole canvas).
    gray = img.convert("L")
    mask = gray.point(lambda v: 0 if v >= 250 else 255)
    box = mask.getbbox()
    assert box, f"no content found in {src_path}"
    left = max(0, box[0] - PAD)
    upper = max(0, box[1] - PAD)
    right = min(w, box[2] + PAD)
    lower = min(h, box[3] + PAD)
    img = img.crop((left, upper, right, lower))
    # Resize to target width, keep aspect.
    cw, ch = img.size
    new_h = round(ch * TARGET_WIDTH / cw)
    img = img.resize((TARGET_WIDTH, new_h), Image.LANCZOS)
    img.save(dst_path, format="PNG", optimize=True)
    return os.path.getsize(dst_path), TARGET_WIDTH, new_h


for raw_name, out_name in MAPPING.items():
    src = os.path.join(RAW_DIR, raw_name)
    dst = os.path.join(OUT_DIR, out_name)
    size, w, h = process(src, dst)
    print(f"{out_name}: {w}x{h}, {size} bytes")
print("done,", len(MAPPING), "cartoons")
