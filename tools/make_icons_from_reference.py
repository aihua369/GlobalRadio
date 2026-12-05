#!/usr/bin/env python3
"""Build the 爱华电台 icon set from the user-supplied reference artwork.

Source (``icon-preview/reference.png``, 1440x1440 RGB PNG, AI generated):
a brushed-metal framed radio tuning dial with a wooden knob, a half ring of
ticks, an orange pointer, a ruler and the wordmark 「爱华电台」.

Processing, all with the Python standard library (no Pillow on this machine):
  1. decode the PNG (row filters 0-4, 8-bit RGB, non-interlaced)
  2. locate the icon body by dark-pixel density and CROP to it -- the
     「AI生成」 / 「千问」 watermarks sit outside that box and are removed
     with the surrounding white margin
  3. pad to a square, then flood-fill from the canvas border over light,
     low-saturation pixels: the white backdrop and its drop shadow become
     transparent while the white ticks and white lettering INSIDE the dial
     stay opaque (they are enclosed by the dark panel)
  4. downsample with premultiplied box averaging to each target size; the
     maskable variant is inset into the 78% safe zone
  5. draw a monochrome dial glyph for the foreground-service notification

``--preview`` writes only to ``icon-preview/``. Without it, the shipped
``icons/`` and ``android-shell/res/drawable-*`` files are replaced.
Use ``--source <path>`` to point at a different reference image.
"""
import math
import os
import struct
import sys
import zlib
from collections import deque

TOOLS = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(TOOLS)
sys.path.insert(0, TOOLS)
from make_icons import write_png  # noqa: E402  (shared straight-alpha PNG writer)

SOURCE = os.path.join(ROOT, "icon-preview", "reference.png")
OUT = os.path.join(ROOT, "icons")
RES = os.path.join(ROOT, "android-shell", "res")
PREVIEW = os.path.join(ROOT, "icon-preview")


def clamp(v, lo=0.0, hi=1.0):
    return max(lo, min(hi, v))


# ── PNG decoding ──────────────────────────────────────────────
def decode_png(path):
    data = open(path, "rb").read()
    if data[:8] != b"\x89PNG\r\n\x1a\n":
        raise ValueError("not a PNG: %s" % path)
    pos, idat = 8, b""
    w = h = ct = bd = inter = 0
    while pos < len(data):
        ln = struct.unpack(">I", data[pos:pos + 4])[0]
        tag, chunk = data[pos + 4:pos + 8], data[pos + 8:pos + 8 + ln]
        pos += 12 + ln
        if tag == b"IHDR":
            w, h, bd, ct, _, _, inter = struct.unpack(">IIBBBBB", chunk)
        elif tag == b"IDAT":
            idat += chunk
        elif tag == b"IEND":
            break
    if (bd, inter) != (8, 0) or ct not in (2, 6):
        raise ValueError("expected 8-bit RGB/RGBA non-interlaced PNG, got %s" % ((bd, ct, inter),))
    has_alpha = ct == 6
    bpp = 4 if has_alpha else 3
    raw = zlib.decompress(idat)
    stride = w * bpp
    if len(raw) != (stride + 1) * h:
        raise ValueError("unexpected decompressed size")
    pixels = bytearray(w * h * bpp)
    prev = bytearray(stride)
    p = 0
    for y in range(h):
        f = raw[p]
        p += 1
        line = bytearray(raw[p:p + stride])
        p += stride
        if f == 1:                                     # Sub
            for i in range(bpp, stride):
                line[i] = (line[i] + line[i - bpp]) & 255
        elif f == 2:                                   # Up
            for i in range(stride):
                line[i] = (line[i] + prev[i]) & 255
        elif f == 3:                                   # Average
            for i in range(stride):
                a = line[i - bpp] if i >= bpp else 0
                line[i] = (line[i] + ((a + prev[i]) >> 1)) & 255
        elif f == 4:                                   # Paeth
            for i in range(stride):
                a = line[i - bpp] if i >= bpp else 0
                b = prev[i]
                c = prev[i - bpp] if i >= bpp else 0
                pp = a + b - c
                pa, pb, pc = abs(pp - a), abs(pp - b), abs(pp - c)
                pr = a if (pa <= pb and pa <= pc) else (b if pb <= pc else c)
                line[i] = (line[i] + pr) & 255
        elif f != 0:
            raise ValueError("unsupported row filter %d" % f)
        pixels[y * stride:(y + 1) * stride] = line
        prev = line
    if not has_alpha:
        return w, h, pixels
    # Composite RGBA onto white; the existing flood-fill later turns the white
    # backdrop transparent while keeping white marks inside the dial.
    rgb = bytearray(w * h * 3)
    for i in range(w * h):
        s = i * 4
        d = i * 3
        a = pixels[s + 3] / 255.0
        for ch in range(3):
            rgb[d + ch] = int(pixels[s + ch] * a + 255 * (1 - a))
    return w, h, rgb


# ── Locate the icon body ─────────────────────────────────────
def longest_run(flags, gap_tol=8):
    runs, start, last = [], None, None
    for i, v in enumerate(flags):
        if v:
            if start is None:
                start = i
            last = i
        elif start is not None and i - last > gap_tol:
            runs.append((start, last))
            start = None
    if start is not None:
        runs.append((start, last))
    return max(runs, key=lambda r: r[1] - r[0]) if runs else (0, len(flags) - 1)


def find_bbox(w, h, rgb):
    """Non-white density picks the full body run INCLUDING the bright silver
    rim. Using dark pixels alone crops the metal frame away."""
    step = 4
    cols, rows = [0] * w, [0] * h
    stride = w * 3
    for y in range(0, h, step):
        base = y * stride
        for x in range(0, w, step):
            i = base + x * 3
            r, g, b = rgb[i], rgb[i + 1], rgb[i + 2]
            # "not near-white backdrop" — catches the light silver frame too
            if min(r, g, b) < 238 or max(r, g, b) - min(r, g, b) > 20:
                cols[x] += 1
                rows[y] += 1
    col_hit = [c > (h // step) * 0.10 for c in cols]
    row_hit = [c > (w // step) * 0.10 for c in rows]
    x0, x1 = longest_run(col_hit)
    y0, y1 = longest_run(row_hit)
    return (max(0, x0 - step), max(0, y0 - step),
            min(w - 1, x1 + step), min(h - 1, y1 + step))


def crop_square(w, h, rgb, bbox):
    """Copy only the body box into a transparent square.

    Everything outside the box -- white margin and both watermarks -- is
    never copied, so it cannot survive into any output size.
    """
    x0, y0, x1, y1 = bbox
    cw, ch = x1 - x0 + 1, y1 - y0 + 1
    side = max(cw, ch)
    offx, offy = (side - cw) // 2, (side - ch) // 2
    out = bytearray(side * side * 4)          # all zero => fully transparent
    for y in range(ch):
        src = ((y0 + y) * w + x0) * 3
        dst = ((y + offy) * side + offx) * 4
        for x in range(cw):
            i, j = src + x * 3, dst + x * 4
            out[j], out[j + 1], out[j + 2], out[j + 3] = rgb[i], rgb[i + 1], rgb[i + 2], 255
    return side, out


# ── Remove the white backdrop (keep inner white details) ──────
def is_light(rgba, i):
    j = i * 4
    r, g, b = rgba[j], rgba[j + 1], rgba[j + 2]
    # Only knock out near-pure white backdrop. A bright SILVER rim (which is
    # light but not white, and has a dark outline) must stay opaque.
    return min(r, g, b) >= 244 and max(r, g, b) - min(r, g, b) <= 35


def knock_out_background(side, rgba):
    out = bytearray(rgba)
    seen = bytearray(side * side)
    q = deque()

    def seed(i):
        if is_light(rgba, i) and not seen[i]:
            seen[i] = 1
            q.append(i)

    for x in range(side):
        seed(x)
        seed((side - 1) * side + x)
    for y in range(side):
        seed(y * side)
        seed(y * side + side - 1)

    while q:
        i = q.popleft()
        y, x = divmod(i, side)
        for nx, ny in ((x - 1, y), (x + 1, y), (x, y - 1), (x, y + 1)):
            if 0 <= nx < side and 0 <= ny < side:
                k = ny * side + nx
                if not seen[k] and is_light(rgba, k):
                    seen[k] = 1
                    q.append(k)

    # Pure white -> fully transparent; the soft grey drop shadow fades out.
    for i in range(side * side):
        if seen[i]:
            j = i * 4
            mn = min(out[j], out[j + 1], out[j + 2])
            out[j + 3] = min(out[j + 3], round(255 * clamp((238 - mn) / 33.0)))

    # Kill the dark drop shadow hugging the rounded silhouette. The shadow is
    # an OUTER ring: for each row/column, find where the solid body starts
    # (opaque pixels) and zero out everything beyond it. This works for a
    # neutral grey shadow as well as a dark one, and never touches the metal
    # rim or the dark panel because those lie inside the body boundary.
    solid = bytearray(side * side)
    for i in range(side * side):
        solid[i] = 1 if out[i * 4 + 3] >= 200 else 0
    def first_solid(seq):
        for i, v in enumerate(seq):
            if v:
                return i
        return -1
    row_lo = [first_solid(solid[y * side:(y + 1) * side]) for y in range(side)]
    row_hi = [side - 1 - first_solid(solid[y * side:(y + 1) * side][::-1]) for y in range(side)]
    col_lo = [first_solid(solid[x::side]) for x in range(side)]
    col_hi = [side - 1 - first_solid(solid[x::side][::-1]) for x in range(side)]
    for y in range(side):
        lo, hi = row_lo[y], row_hi[y]
        for x in range(side):
            if x < lo or x > hi or y < col_lo[x] or y > col_hi[x]:
                j = (y * side + x) * 4
                out[j + 3] = 0
    return out


# ── Resize (premultiplied box average, no dark fringes) ───────
def render_icon(src, side, size, inset=1.0):
    target = max(1, round(size * inset))
    off = (size - target) // 2
    out = bytearray(size * size * 4)
    scale = side / target
    for ty in range(target):
        y0 = int(ty * scale)
        y1 = min(side, max(y0 + 1, int((ty + 1) * scale)))
        for tx in range(target):
            x0 = int(tx * scale)
            x1 = min(side, max(x0 + 1, int((tx + 1) * scale)))
            sr = sg = sb = sa = 0.0
            n = 0
            for sy in range(y0, y1):
                base = sy * side
                for sx in range(x0, x1):
                    j = (base + sx) * 4
                    a = src[j + 3] / 255.0
                    sr += src[j] * a
                    sg += src[j + 1] * a
                    sb += src[j + 2] * a
                    sa += a
                    n += 1
            j = ((ty + off) * size + tx + off) * 4
            if sa > 0:
                out[j] = round(sr / sa)
                out[j + 1] = round(sg / sa)
                out[j + 2] = round(sb / sa)
                out[j + 3] = round(255 * sa / n)
    # write_png() expects one bytearray per scanline, not a flat buffer.
    return [out[y * size * 4:(y + 1) * size * 4] for y in range(size)]


# ── Monochrome dial glyph for the notification bar ────────────
def sd_segment(x, y, ax, ay, bx, by):
    vx, vy = bx - ax, by - ay
    wx, wy = x - ax, y - ay
    t = clamp((wx * vx + wy * vy) / (vx * vx + vy * vy))
    return math.hypot(x - (ax + t * vx), y - (ay + t * vy))


def render_badge(size, inset=0.78):
    out = bytearray(size * size * 4)
    scale = 1.0 / inset
    for y in range(size):
        Y = 0.5 + ((y + 0.5) / size - 0.5) * scale
        for x in range(size):
            X = 0.5 + ((x + 0.5) / size - 0.5) * scale
            d = math.hypot(X - 0.5, Y - 0.5)
            c = clamp(0.5 - (abs(d - 0.34) - 0.028) * size * 0.9)   # outer ring
            c = max(c, clamp(0.5 - (d - 0.085) * size * 0.9))        # hub
            c = max(c, clamp(0.5 - (sd_segment(X, Y, 0.5, 0.5, 0.5, 0.24) - 0.018) * size * 0.9))
            for k in range(9):                                       # upper tick arc
                t = math.pi * (0.12 + 0.76 * k / 8)
                ax, ay = 0.5 + 0.40 * math.cos(t), 0.5 - 0.40 * math.sin(t)
                bx, by = 0.5 + 0.465 * math.cos(t), 0.5 - 0.465 * math.sin(t)
                c = max(c, clamp(0.5 - (sd_segment(X, Y, ax, ay, bx, by) - 0.011) * size * 0.9))
            if 0.815 <= Y <= 0.895:                                  # orange-pointer silhouette
                half = (0.895 - Y) / 0.08 * 0.040
                c = max(c, clamp(0.5 - (abs(X - 0.5) - half) * size * 0.9))
            j = (y * size + x) * 4
            out[j] = out[j + 1] = out[j + 2] = 255
            out[j + 3] = round(255 * c)
    return [out[y * size * 4:(y + 1) * size * 4] for y in range(size)]


# ── Main ─────────────────────────────────────────────────────
def main():
    args = sys.argv[1:]
    preview = "--preview" in args
    keep_frame = "--keep-frame" in args
    src_path = SOURCE
    if "--source" in args:
        src_path = args[args.index("--source") + 1]
    dest = PREVIEW if preview else OUT
    print(("PREVIEW MODE - shipped icons untouched" if preview else "SHIP MODE - replacing icons/"))
    print("source:", src_path)

    w, h, rgb = decode_png(src_path)
    if keep_frame:
        # Keep the artwork's original composition: the dial sits centred with
        # a comfortable margin all around. Only the white backdrop is knocked
        # out; nothing is cropped or blown up to the canvas edge.
        bbox = (0, 0, w - 1, h - 1)
        print("image: %dx%d | KEEP-FRAME: full canvas, original composition" % (w, h))
    else:
        bbox = find_bbox(w, h, rgb)
        # Keep the full detected body — the silver rim is part of the icon.
        # No inset: cropping inward would cut off the outer metal frame.
        inset = 0
        print("image: %dx%d | icon body bbox (full frame kept): %s" % (w, h, bbox))
    side, cropped = crop_square(w, h, rgb, bbox)
    rgba = knock_out_background(side, cropped)
    opaque = sum(1 for i in range(side * side) if rgba[i * 4 + 3] > 8)
    print("cropped square: %dpx | opaque %.1f%% | corners now transparent" % (side, 100 * opaque / (side * side)))

    targets = [
        ("icon-192.png", 192, False),
        ("icon-512.png", 512, False),
        ("icon-maskable-512.png", 512, True),
        ("apple-touch-icon.png", 180, False),
    ]
    for name, size, maskable in targets:
        rows = render_icon(rgba, side, size, 0.78 if maskable else 1.0)
        write_png(os.path.join(dest, name), size, rows)

    if preview:
        write_png(os.path.join(PREVIEW, "ic_stat_radio.png"), 96, render_badge(96))
    else:
        for folder, px in [("drawable-mdpi", 24), ("drawable-hdpi", 36),
                           ("drawable-xhdpi", 48), ("drawable-xxhdpi", 72),
                           ("drawable-xxxhdpi", 96)]:
            write_png(os.path.join(RES, folder, "ic_stat_radio.png"), px, render_badge(px))


if __name__ == "__main__":
    main()
