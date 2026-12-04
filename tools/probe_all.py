#!/usr/bin/env python3
"""Deep-liveness probe for every stream line in radio_clean.json.

A line counts as playable only if:
  1. the playlist (m3u8/mpd) is fetchable and has valid content, and
  2. the first media segment is actually downloadable (HLS), or the MPD has
     a usable BaseURL/Representation (DASH).

Every line is probed twice on failure to avoid killing a station on a single
network hiccup. Results go to tools/probe_report.json.
"""
import concurrent.futures
import datetime
import json
import os
import sys
import urllib.parse
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.path.join(ROOT, "radio_clean.json")
REPORT = os.path.join(ROOT, "tools", "probe_report.json")

UA = "Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 Chrome/120 Mobile Safari/537.36"
TIMEOUT = 9
WORKERS = 40


def fetch(url, referer, byte_range=None, timeout=TIMEOUT):
    headers = {
        "User-Agent": UA,
        "Accept": "*/*",
        "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
    }
    if referer:
        headers["Referer"] = referer
    if byte_range:
        headers["Range"] = byte_range
    req = urllib.request.Request(url, headers=headers)
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        code = getattr(resp, "status", resp.getcode())
        body = resp.read(65536)
    return code, body


def first_media_line(text):
    for line in text.splitlines():
        line = line.strip()
        if not line or line.startswith("#"):
            continue
        return line
    return ""


def segment_format(body):
    """Identify the media segment container.

    hls.js in Android WebView can only play MPEG-TS (0x47 sync byte) or
    fragmented MP4 (ftyp box) segments. Bare MP3 (ID3 / 0xFFFB) or bare AAC
    (0xFFF1 ADTS) wrapped in an m3u8 LOOKS fetchable but FAILS on phones - this
    was the root cause of stations showing "暂时无法播放" in the app.
    """
    if len(body) < 16:
        return "too_small"
    if body[0] == 0x47:
        return "ts"
    if len(body) >= 8 and body[4:8] == b"ftyp":
        return "fmp4"
    if body[:3] == b"ID3" or (body[0] == 0xFF and (body[1] & 0xE0) == 0xE0):
        return "bare_mp3"
    if body[0] == 0xFF and (body[1] & 0xF0) == 0xF0:
        return "bare_aac"
    return "unknown"


def resolve_media_playlist(url, referer, depth=0):
    """Follow master/variant playlists down to a media playlist; return its
    first segment URL. Handles nested masters (e.g. hndt.com uses 2 levels)."""
    if depth > 4:
        return "", "too_many_levels"
    code, body = fetch(url, referer)
    if code not in (200, 206):
        return "", "playlist_http_%d" % code
    text = body.decode("utf-8", "replace").lstrip("\ufeff \t\r\n")

    if "<MPD" in text or "<mpd" in text:
        if "<BaseURL" in text or "Representation" in text or ".m4s" in text:
            return "", "dash_ok"
        return "", "dash_no_media"

    if not text.startswith("#EXTM3U"):
        return "", "not_m3u8"
    lines = [l.strip() for l in text.splitlines() if l.strip()]
    media = first_media_line(text)
    if not media:
        return "", "m3u8_no_media"
    seg_url = urllib.parse.urljoin(url, media)
    is_master = any(l.startswith("#EXT-X-STREAM-INF") for l in lines) or \
        ".m3u8" in media.lower()
    if is_master:
        return resolve_media_playlist(seg_url, referer, depth + 1)
    return seg_url, "ok"


def probe_line(url):
    """Return (ok, reason) for one stream URL."""
    try:
        host = urllib.parse.urlparse(url).netloc
        referer = "https://" + host + "/"
        seg_url, why = resolve_media_playlist(url, referer)
        if why == "dash_ok":
            return True, "dash_ok"
        if why != "ok":
            return False, why

        # Download the first real media segment and inspect its container.
        code3, body3 = fetch(seg_url, referer, "bytes=0-4095")
        if code3 not in (200, 206):
            return False, "segment_http_%d" % code3
        fmt = segment_format(body3)
        if fmt in ("ts", "fmp4"):
            return True, fmt
        return False, "segment_" + fmt
    except Exception as exc:
        name = type(exc).__name__
        detail = str(exc)[:80].replace('"', "'")
        return False, "%s:%s" % (name, detail)


def probe_confirmed(url):
    ok, reason = probe_line(url)
    if ok:
        return True, reason
    ok2, reason2 = probe_line(url)
    if ok2:
        return True, "retry_ok"
    return False, reason2


def main():
    data = json.load(open(DATA, encoding="utf-8"))
    stations = data["stations"]
    tasks = []
    for idx, st in enumerate(stations):
        for li, url in enumerate(st.get("urls", [])):
            tasks.append((idx, li, url))
    print("probing %d lines across %d stations ..." % (len(tasks), len(stations)), flush=True)

    results = {}
    done = 0
    with concurrent.futures.ThreadPoolExecutor(max_workers=WORKERS) as pool:
        futures = {pool.submit(probe_confirmed, url): (idx, li, url) for idx, li, url in tasks}
        for fut in concurrent.futures.as_completed(futures):
            idx, li, url = futures[fut]
            try:
                ok, reason = fut.result()
            except Exception as exc:
                ok, reason = False, "worker_error:%s" % type(exc).__name__
            results.setdefault(idx, {})[li] = {"url": url, "ok": ok, "reason": reason}
            done += 1
            if done % 100 == 0:
                print("  %d/%d probed" % (done, len(tasks)), flush=True)

    report = {
        "time": datetime.datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
        "total_stations": len(stations),
        "total_lines": len(tasks),
        "stations": [],
    }
    alive_stations = 0
    alive_lines = 0
    for idx, st in enumerate(stations):
        lines = results.get(idx, {})
        line_list = []
        for li, url in enumerate(st.get("urls", [])):
            r = lines.get(li, {"url": url, "ok": False, "reason": "no_result"})
            line_list.append(r)
            if r["ok"]:
                alive_lines += 1
        station_alive = any(r["ok"] for r in line_list)
        if station_alive:
            alive_stations += 1
        report["stations"].append({
            "name": st["name"],
            "group": st.get("group", "其它"),
            "alive": station_alive,
            "lines": line_list,
        })

    report["alive_stations"] = alive_stations
    report["alive_lines"] = alive_lines
    with open(REPORT, "w", encoding="utf-8") as f:
        json.dump(report, f, ensure_ascii=False, indent=1)
    print("report: %s" % REPORT)
    print("alive stations: %d/%d, alive lines: %d/%d" %
          (alive_stations, len(stations), alive_lines, len(tasks)))
    return 0


if __name__ == "__main__":
    sys.exit(main())
