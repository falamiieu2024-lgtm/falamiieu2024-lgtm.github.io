#!/usr/bin/env python3
"""Generate the PNG app icons from the same geometry as icons/icon.svg.

No image libraries are available in this project, so the spade is described as
a union of simple primitives and rasterised here with 4x4 supersampling.

Usage: python3 tools/make-icons.py
"""

from __future__ import annotations

import struct
import zlib
from pathlib import Path

BG = (11, 110, 79)  # --accent in the light theme
FG = (255, 255, 255)

# Geometry on a 512x512 canvas. Every point stays within ~160px of the centre,
# so the icon also survives the circular "maskable" safe zone on Android.
TRIANGLE = ((256, 116), (130, 286), (382, 286))
CIRCLES = (((196, 286), 66), ((316, 286), 66))
STEM = ((246, 300), (266, 300), (312, 404), (200, 404))

SIZES = (512, 192, 180)
OUT_DIR = Path(__file__).resolve().parent.parent / "icons"


def point_in_polygon(x: float, y: float, polygon) -> bool:
    """Standard ray-casting test."""
    inside = False
    count = len(polygon)
    j = count - 1
    for i in range(count):
        xi, yi = polygon[i]
        xj, yj = polygon[j]
        if (yi > y) != (yj > y):
            x_cross = (xj - xi) * (y - yi) / (yj - yi) + xi
            if x < x_cross:
                inside = not inside
        j = i
    return inside


def in_spade(x: float, y: float) -> bool:
    if point_in_polygon(x, y, TRIANGLE) or point_in_polygon(x, y, STEM):
        return True
    for (cx, cy), r in CIRCLES:
        if (x - cx) ** 2 + (y - cy) ** 2 <= r * r:
            return True
    return False


def render(size: int) -> list[bytes]:
    scale = 512 / size
    samples = 4
    step = 1.0 / samples
    total = samples * samples
    rows: list[bytes] = []

    for py in range(size):
        row = bytearray()
        for px in range(size):
            hits = 0
            for sy in range(samples):
                y = (py + (sy + 0.5) * step) * scale
                for sx in range(samples):
                    x = (px + (sx + 0.5) * step) * scale
                    if in_spade(x, y):
                        hits += 1
            if hits == 0:
                row += bytes(BG)
            elif hits == total:
                row += bytes(FG)
            else:  # antialiased edge
                t = hits / total
                row += bytes(round(BG[i] + (FG[i] - BG[i]) * t) for i in range(3))
        rows.append(bytes(row))
    return rows


def write_png(path: Path, size: int, rows: list[bytes]) -> None:
    raw = b"".join(b"\x00" + row for row in rows)

    def chunk(tag: bytes, data: bytes) -> bytes:
        return (
            struct.pack(">I", len(data))
            + tag
            + data
            + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)
        )

    png = (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", struct.pack(">IIBBBBB", size, size, 8, 2, 0, 0, 0))
        + chunk(b"IDAT", zlib.compress(raw, 9))
        + chunk(b"IEND", b"")
    )
    path.write_bytes(png)


def main() -> None:
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    for size in SIZES:
        path = OUT_DIR / f"icon-{size}.png"
        write_png(path, size, render(size))
        print(f"wrote {path.relative_to(OUT_DIR.parent)} ({path.stat().st_size} bytes)")


if __name__ == "__main__":
    main()
