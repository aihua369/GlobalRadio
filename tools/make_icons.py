#!/usr/bin/env python3
"""Generate the 爱华电台 (Aihua Radio) icon set without third-party deps.

Design: a friendly retro radio set standing on a fully transparent canvas --
no background plate, no dark/white fill, no corner mask. Analytic SDF shapes
draw a rounded body, speaker grille, tuning dial and a slim nameplate. There
is no antenna and no pair of knobs. The warm red-to-gold body is the "华"
(radiance), a small heart at the tip of the tuning needle is the "爱", and
the dial makes it unmistakably a radio.

Outputs:
  icons/icon-192.png, icon-512.png, icon-maskable-512.png,
  apple-touch-icon.png
  android-shell/res/drawable-{m,h,xh,xxh,xxxh}dpi/ic_stat_radio.png
  (white monochrome glyph for the foreground-service notification)
"""
import math
import os
import struct
import sys
import zlib

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "icons")
RES = os.path.join(ROOT, "android-shell", "res")

INK = (36, 19, 32)          # dark inset colour (speaker / dial)
GOLD = (255, 214, 150)
CREAM = (255, 248, 235)


def clamp(v, low=0.0, high=1.0):
    return max(low, min(high, v))


def mix(dst, src, alpha):
    """Source-over blend of an opaque RGB `src` at coverage `alpha` over RGBA dst.

    PNG stores straight (non-premultiplied) colour, so on a transparent canvas
    the RGB channels must be divided by the resulting alpha. A plain lerp would
    darken every antialiased edge and leave a dark halo around the radio.
    """
    sa = clamp(alpha)
    if sa <= 0:
        return dst
    dr, dg, db, da = dst
    da_n = da / 255.0
    oa = sa + da_n * (1.0 - sa)
    if oa <= 0:
        return (0, 0, 0, 0)
    w = da_n * (1.0 - sa) / oa
    s = sa / oa
    return (
        round(src[0] * s + dr * w),
        round(src[1] * s + dg * w),
        round(src[2] * s + db * w),
        round(oa * 255),
    )


def sd_round_rect(x, y, left, right, top, bottom, radius):
    cx, cy = (left + right) / 2, (top + bottom) / 2
    qx = abs(x - cx) - ((right - left) / 2 - radius)
    qy = abs(y - cy) - ((bottom - top) / 2 - radius)
    return math.hypot(max(qx, 0.0), max(qy, 0.0)) + min(max(qx, qy), 0.0) - radius


def sd_circle(x, y, cx, cy, radius):
    return math.hypot(x - cx, y - cy) - radius


def sd_segment(x, y, ax, ay, bx, by):
    vx, vy = bx - ax, by - ay
    wx, wy = x - ax, y - ay
    t = clamp((wx * vx + wy * vy) / (vx * vx + vy * vy))
    return math.hypot(x - (ax + t * vx), y - (ay + t * vy))


def heart_inside(x, y, cx, cy, r):
    """Small heart used as the tuning-window emblem."""
    X = (x - cx) / r
    Y = -(y - cy) / r
    t = X * X + Y * Y - 1.0
    return t * t * t - X * X * Y * Y * Y < 0.0


def coverage(distance, px):
    """Turn a signed distance (in design units) into antialiased coverage."""
    return clamp(0.5 - distance * px * 0.9)


def shade(X, Y, size, maskable, square, monochrome, corner):
    """Return the RGBA tuple for one pixel. X/Y are normalised design coords.

    The canvas is fully transparent: only the radio is drawn, so there is no
    white plate, no black plate and no background picture. `maskable` still
    insets the artwork via the renderer's 0.78 safe-area scale.
    """
    px = size * (0.78 if maskable else 1.0)
    bg = (0, 0, 0, 0)

    # ── Body: larger, rounder, centred, no antenna ───────────
    body = sd_round_rect(X, Y, 0.060, 0.940, 0.235, 0.765, 0.115)
    a = coverage(body, px)
    if a > 0:
        if monochrome:
            col = (255, 255, 255)
        else:
            g = clamp((X - 0.080) / 0.84)
            col = (round(255 - 4 * g), round(78 + 108 * g), round(88 + 12 * g))
        bg = mix(bg, col, a)
        # Bright top edge for a little "华" sheen.
        if not monochrome:
            sheen = coverage(abs(Y - 0.250), px) * 0.50 * a
            if sheen > 0 and 0.16 < X < 0.84:
                bg = mix(bg, (255, 240, 214), sheen)

    # ── Speaker grille (left) ────────────────────────────────
    speaker = sd_circle(X, Y, 0.290, 0.500, 0.175)
    a = coverage(speaker, px)
    if a > 0:
        if monochrome:
            bg = (bg[0], bg[1], bg[2], round(bg[3] * (1 - a)))
        else:
            bg = mix(bg, INK, a)
            for ring in (0.065, 0.110, 0.150):
                rd = abs(sd_circle(X, Y, 0.290, 0.500, ring))
                if rd < 0.010:
                    bg = mix(bg, GOLD, coverage(rd - 0.007, px) * 0.65 * a)
            dot = sd_circle(X, Y, 0.290, 0.500, 0.028)
            if dot < 0:
                bg = mix(bg, GOLD, coverage(dot, px) * 0.9)

    # ── Tuning window (right) ────────────────────────────────
    dial = sd_round_rect(X, Y, 0.520, 0.880, 0.385, 0.640, 0.035)
    a = coverage(dial, px)
    if a > 0:
        if monochrome:
            bg = (bg[0], bg[1], bg[2], round(bg[3] * (1 - a)))
        else:
            bg = mix(bg, INK, a)
            # Scale ticks.
            for k in range(5):
                ty = 0.425 + k * 0.042
                tick = sd_segment(X, Y, 0.555, ty, 0.845 if k == 2 else 0.785, ty) - 0.005
                tc = coverage(tick, px)
                if tc > 0:
                    bg = mix(bg, GOLD, tc * 0.75 * a)
            # Tuning needle.
            needle = sd_segment(X, Y, 0.700, 0.418, 0.700, 0.610) - 0.008
            nc = coverage(needle, px)
            if nc > 0:
                bg = mix(bg, (255, 118, 118), nc * a)
            # A tiny heart on top of the needle keeps the "爱" in the name.
            if heart_inside(X, Y, 0.700, 0.398, 0.020):
                bg = mix(bg, (255, 108, 112), 0.95)

    # ── Slim nameplate replaces the two knobs ────────────────
    # One low bar closes the composition; there are no wheel/knob shapes.
    if not monochrome:
        plate = sd_round_rect(X, Y, 0.410, 0.590, 0.692, 0.710, 0.009)
        pa = coverage(plate, px)
        if pa > 0:
            bg = mix(bg, GOLD, pa * 0.80)

    return (bg[0], bg[1], bg[2], bg[3])


def render(size, maskable=False, square=False, monochrome=False):
    scale = 0.78 if maskable else 1.0
    corner = 0.22
    rows = []
    for y in range(size):
        row = bytearray()
        Yp = (y + 0.5) / size
        Y = 0.5 + (Yp - 0.5) / scale
        for x in range(size):
            Xp = (x + 0.5) / size
            X = 0.5 + (Xp - 0.5) / scale
            p = shade(X, Y, size, maskable, square, monochrome, corner)
            row.extend(p)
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
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "wb") as f:
        f.write(blob)
    print(f"{os.path.relpath(path, ROOT)}: {size}x{size}, {len(blob) // 1024} KB")


def main():
    targets = [
        ("icon-192.png", 192, False, False),
        ("icon-512.png", 512, False, False),
        ("icon-maskable-512.png", 512, True, False),
        ("apple-touch-icon.png", 180, False, True),
    ]

    # --preview writes a review-only set and never touches the shipped icons.
    if "--preview" in sys.argv[1:]:
        dest = os.path.join(ROOT, "icon-preview")
        print("PREVIEW MODE - shipped icons are untouched")
        for name, size, maskable, square in targets:
            write_png(os.path.join(dest, name), size, render(size, maskable, square))
        write_png(os.path.join(dest, "ic_stat_radio.png"), 96,
                  render(96, maskable=True, square=True, monochrome=True))
        return

    for name, size, maskable, square in targets:
        write_png(os.path.join(OUT, name), size, render(size, maskable, square))

    # Monochrome status-bar glyph at each density (24dp -> px).
    for folder, px in [("drawable-mdpi", 24), ("drawable-hdpi", 36),
                       ("drawable-xhdpi", 48), ("drawable-xxhdpi", 72),
                       ("drawable-xxxhdpi", 96)]:
        write_png(os.path.join(RES, folder, "ic_stat_radio.png"), px,
                  render(px, maskable=True, square=True, monochrome=True))


if __name__ == "__main__":
    main()
