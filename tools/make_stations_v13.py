# -*- coding: utf-8 -*-
"""Generate stations.js for v1.3.0.

Inputs (all produced during the v1.3.0 build):
  tools/stations-source.m3u   original M3U list from the user (music stations)
  tools/_dead_stations.json   URLs that failed repeated live probes
  tools/_national_alive.json  national stations resolved from cooltv.top

Output:
  stations.js  window.AIHUA_STATIONS = [{name, url, group}, ...]
"""
import json
import os
import re

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
TOOLS = os.path.join(ROOT, "tools")


def parse_m3u(path):
    items = []
    pending = ""
    for raw in open(path, encoding="utf-8"):
        line = raw.strip()
        if not line:
            continue
        if line.startswith("#EXTINF:"):
            pending = line.split(",", 1)[1].strip() if "," in line else ""
            continue
        if line.startswith("#"):
            continue
        if re.match(r"^https?://", line, re.I):
            url = line.rstrip("?")
            name = pending or re.sub(r"^www\.", "", re.sub(r"^https?://", "", url, flags=re.I)).split("/")[0]
            items.append({"name": name, "url": url})
            pending = ""
    return items


dead_urls = set()
dead_path = os.path.join(TOOLS, "_dead_stations.json")
if os.path.exists(dead_path):
    for row in json.load(open(dead_path, encoding="utf-8")):
        dead_urls.add(row["url"])

music = [x for x in parse_m3u(os.path.join(TOOLS, "stations-source.m3u"))
         if x["url"] not in dead_urls]

national_path = os.path.join(TOOLS, "_national_alive.json")
national = json.load(open(national_path, encoding="utf-8")) if os.path.exists(national_path) else []

seen = set()
out = []
for group, rows in (("music", music), ("national", national)):
    for row in rows:
        url = row["url"].strip()
        if not url or url in seen:
            continue
        seen.add(url)
        out.append({"name": row["name"].strip(), "url": url, "group": group})

blob = json.dumps(out, ensure_ascii=False, separators=(",", ":"))
with open(os.path.join(ROOT, "stations.js"), "w", encoding="utf-8", newline="\n") as f:
    f.write("/* 爱华电台 - 内置电台列表：音乐台 + 国家台（v1.3.0） */\n")
    f.write("window.AIHUA_STATIONS = " + blob + ";\n")

print("music:", sum(1 for x in out if x["group"] == "music"))
print("national:", sum(1 for x in out if x["group"] == "national"))
print("total:", len(out))
