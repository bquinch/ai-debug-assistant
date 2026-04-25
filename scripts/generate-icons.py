#!/usr/bin/env python3
"""
Generate PNG icons for the AI Debug Assistant Chrome extension.
Produces solid indigo (#6366F1) squares at 16, 32, 48, 128px.

Run from the extension root:
    python3 scripts/generate-icons.py
"""

import struct
import zlib
import os

ICON_COLOR = (99, 102, 241)  # #6366F1 indigo
SIZES = [16, 32, 48, 128]


def make_chunk(chunk_type: bytes, data: bytes) -> bytes:
    crc = zlib.crc32(chunk_type + data) & 0xFFFFFFFF
    return struct.pack(">I", len(data)) + chunk_type + data + struct.pack(">I", crc)


def create_png(size: int, r: int, g: int, b: int) -> bytes:
    signature = b"\x89PNG\r\n\x1a\n"

    ihdr_data = struct.pack(">IIBBBBB", size, size, 8, 2, 0, 0, 0)
    ihdr = make_chunk(b"IHDR", ihdr_data)

    raw = b""
    for _ in range(size):
        raw += b"\x00" + bytes([r, g, b]) * size

    idat = make_chunk(b"IDAT", zlib.compress(raw, 9))
    iend = make_chunk(b"IEND", b"")

    return signature + ihdr + idat + iend


def main():
    out_dir = os.path.join(os.path.dirname(__file__), "..", "icons")
    os.makedirs(out_dir, exist_ok=True)

    r, g, b = ICON_COLOR
    for size in SIZES:
        path = os.path.join(out_dir, f"icon{size}.png")
        with open(path, "wb") as f:
            f.write(create_png(size, r, g, b))
        print(f"  ✓ icons/icon{size}.png ({size}x{size})")

    print("\nDone. Load the extension in chrome://extensions → Load unpacked.")


if __name__ == "__main__":
    main()
