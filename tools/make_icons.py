"""Generate GlobalRadio PNG launcher icons without third-party dependencies.

Usage:  python tools/make_icons.py
Writes: icons/icon-192.png, icon-512.png, icon-maskable-512.png,
        apple-touch-icon.png

The mark is an amber broadcast dial with three signal arcs, drawn pixel by
pixel so the repository stays free of binary build dependencies.
"""

import math
import os
import struct
import zlib

OUT = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "icons")


def clamp(value, low=0.0, high=1.0):
    return max(low, min(high, value))


def mix(dst, src, alpha):
    """Blend an RGB source over an RGBA destination pixel."""
    r, g, b, a = dst
    if alpha <= 0:
        return dst
    if alpha >= 1:
        return (src[0], src[1], src[2], 255)
    return (
        round(r * (1 - alpha) + src[0] * alpha),
        round(g * (1 - alpha) + src[1] * alpha),
        round(b * (1 - alpha) + src[2] * alpha),
        255,
    )


def icon(size, maskable=False, square=False):
    c = (size - 1) / 2.0
    scale = 0.78 if maskable else 1.0
    radius = 0.35 * size * scale
    center_dot = 0.05 * size * scale
    arcs = [0.135, 0.215, 0.295]
    arcs = [a * size * scale for a in arcs]
    arc_half = 0.021 * size * scale
    corner = 0.22 * size

    rows = []
    for y in range(size):
        row = bytearray()
        for x in range(size):
            # Deep navy vertical gradient.
            t = y / max(1, size - 1)
            bg = (
                round(17 - 8 * t),
                round(27 - 15 * t),
                round(45 - 25 * t),
                255,
            )

            # Rounded corners for the regular launcher icon.
            if not maskable and not square:
                dx = max(corner - x, x - (size - 1 - corner), 0)
                dy = max(corner - y, y - (size - 1 - corner), 0)
                edge = math.hypot(dx, dy)
                if edge > corner:
                    alpha = clamp(corner - edge + 0.8)
                    bg = (bg[0], bg[1], bg[2], round(alpha * 255))
                if edge > corner + 1:
                    row.extend((0, 0, 0, 0))
                    continue

            d = math.hypot(x - c, y - c)

            # Thin outer ring.
            ring = math.fabs(d - (radius + 0.018 * size * scale))
            if ring < 0.008 * size * scale:
                bg = mix(bg, (255, 255, 255), 0.22 * clamp(0.008 * size * scale - ring + 0.5))

            # Amber dial.
            cover = clamp(radius - d + 0.6)
            if cover > 0:
                gt = clamp((y - (c - radius)) / (2 * radius))
                dial = (
                    round(255 - 20 * gt),
                    round(176 - 90 * gt),
                    round(92 - 40 * gt),
                )
                bg = mix(bg, dial, cover)

                # Three signal arcs cut out of the dial (upper right quadrant).
                ang = math.atan2(y - c, x - c)
                if -1.44 < ang < -0.12 and d < radius - 0.02 * size:
                    for ar in arcs:
                        delta = math.fabs(d - ar)
                        if delta < arc_half:
                            a = clamp((arc_half - delta) * 0.9) * cover
                            bg = mix(bg, (14, 22, 38), a)

            # Bright center dot.
            dot = clamp(center_dot - d + 0.6) * (1 if d < radius else 0)
            if dot > 0:
                bg = mix(bg, (255, 255, 255), dot)

            row.extend((bg[0], bg[1], bg[2], bg[3]))
        rows.append(row)
    return rows


def write_png(path, size, rows):
    raw = b"".join(b"\x00" + bytes(r) for r in rows)

    def chunk(tag, data):
        return (
            struct.pack(">I", len(data))
            + tag
            + data
            + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)
        )

    ihdr = struct.pack(">IIBBBBB", size, size, 8, 6, 0, 0, 0)
    blob = (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", ihdr)
        + chunk(b"IDAT", zlib.compress(raw, 9))
        + chunk(b"IEND", b"")
    )
    with open(path, "wb") as f:
        f.write(blob)
    print(f"{os.path.basename(path)}: {size}x{size}, {len(blob) // 1024} KB")


def main():
    os.makedirs(OUT, exist_ok=True)
    targets = [
        ("icon-192.png", 192, False, False),
        ("icon-512.png", 512, False, False),
        ("icon-maskable-512.png", 512, True, False),
        ("apple-touch-icon.png", 180, False, True),
    ]
    for name, size, maskable, square in targets:
        write_png(os.path.join(OUT, name), size, icon(size, maskable, square))


if __name__ == "__main__":
    main()
