"""Generate stations.js (built-in station list) from tools/stations-source.m3u."""
import json
import os
import re

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
SRC = os.path.join(HERE, "stations-source.m3u")
OUT = os.path.join(ROOT, "stations.js")


def parse(path):
    entries = []
    pending = ""
    with open(path, "r", encoding="utf-8") as fh:
        for raw in fh:
            line = raw.strip()
            if not line:
                continue
            if line.upper().startswith("#EXTINF:"):
                pending = line.split(",", 1)[-1].strip()
                continue
            if line.startswith("#"):
                continue
            if re.match(r"^https?://", line, re.I):
                name = pending or re.sub(r"^www\.", "", re.sub(r"^https?://", "", line, flags=re.I)).split("/")[0]
                entries.append({"name": name, "url": line})
                pending = ""
    return entries


def dedupe(entries):
    seen = set()
    out = []
    for item in entries:
        url = item["url"]
        # A bare trailing '?' is meaningless; query strings otherwise matter.
        key = url[:-1] if url.endswith("?") else url
        if key in seen:
            continue
        seen.add(key)
        item["url"] = key
        out.append(item)
    return out


def main():
    entries = dedupe(parse(SRC))
    http = sum(1 for e in entries if e["url"].lower().startswith("http://"))
    js = (
        "/* 爱华电台 - 内置音乐台列表（由 tools/stations-source.m3u 生成） */\n"
        "window.AIHUA_STATIONS = "
        + json.dumps(entries, ensure_ascii=False, separators=(",", ":"))
        + ";\n"
    )
    with open(OUT, "w", encoding="utf-8", newline="\n") as fh:
        fh.write(js)
    print("wrote %s: %d stations (%d https, %d http)" % (OUT, len(entries), len(entries) - http, http))


if __name__ == "__main__":
    main()
