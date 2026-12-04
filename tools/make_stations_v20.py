#!/usr/bin/env python3
"""Generate stations.js for v2.0: 5 CNR fallback + a cooltv snapshot.

The snapshot is a *preloaded cache*, not the primary source. At runtime the
app always tries the live cooltv feed first, then falls back to the
localStorage cache, then this snapshot, then the 5 hardcoded CNR stations.
"""
import json
import os

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(ROOT, "..", "cooltv_sample.json")
OUT = os.path.join(ROOT, "stations.js")

# cooltv's satellitepull.cnr.cn feeds redirect to a signed, IP-bound 100ycdn
# URL that fails on mobile networks. These official snrtv streams are stable.
STREAM_FIX = {
    "陕西音乐广播": "http://radio.snrtv.com/audio/music/index.m3u8",
    "陕西经济广播": "http://radio.snrtv.com/audio/encnomy/index.m3u8",
    "陕西交通广播": "http://radio.snrtv.com/audio/traffic/index.m3u8",
    "陕西农村广播": "http://radio.snrtv.com/audio/country/index.m3u8",
    "陕西新闻广播": "http://radio.snrtv.com/audio/news/index.m3u8",
}

FALLBACK = [
    {"name": "中国之声", "url": "http://ngcdn001.cnr.cn/live/zgzs/index.m3u8", "group": "国家台"},
    {"name": "经济之声", "url": "http://ngcdn002.cnr.cn/live/jjzs/index.m3u8", "group": "国家台"},
    {"name": "音乐之声", "url": "http://ngcdn003.cnr.cn/live/yyzs/index.m3u8", "group": "国家台"},
    {"name": "经典音乐广播", "url": "http://ngcdn004.cnr.cn/live/dszs/index.m3u8", "group": "国家台"},
    {"name": "环球资讯广播", "url": "https://sk.cri.cn/905.m3u8", "group": "国家台"},
]


def usable_url(item):
    raw = item.get("stream_url") or ""
    for part in raw.split(";"):
        u = part.strip()
        if not u.startswith(("http://", "https://")):
            continue
        if "/api/stream/s/" in u:  # requires cooltv auth, skip
            continue
        return u
    return ""


data = json.load(open(SRC, encoding="utf-8"))
snapshot = []
seen = set()
for item in data.get("data", []):
    name = str(item.get("name") or "").strip()
    url = usable_url(item)
    if name in STREAM_FIX:
        url = STREAM_FIX[name]
    if not name or not url or url in seen:
        continue
    seen.add(url)
    snapshot.append({"name": name, "url": url, "group": str(item.get("location") or "其它").strip()})

payload_fb = json.dumps(FALLBACK, ensure_ascii=False, separators=(",", ":"))
payload_sn = json.dumps(snapshot, ensure_ascii=False, separators=(",", ":"))
with open(OUT, "w", encoding="utf-8", newline="\n") as f:
    f.write("/* 爱华电台 v2.0 - 5条央广兜底 + cooltv预置快照(非主数据源) */\n")
    f.write("window.AIHUA_FALLBACK=" + payload_fb + ";\n")
    f.write("window.AIHUA_STATIONS=" + payload_sn + ";\n")

print("fallback:", len(FALLBACK), "snapshot:", len(snapshot))
print("wrote", OUT, os.path.getsize(OUT), "bytes")
print("groups:", len({s["group"] for s in snapshot}))
