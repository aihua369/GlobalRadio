#!/usr/bin/env python3
"""Apply deep-probe results: drop dead stations/lines, write permanent blacklist,
rebuild radio_clean.json and stations.js, and print a cleanup report.
"""
import collections
import datetime
import json
import os
import re
import urllib.parse

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.path.join(ROOT, "radio_clean.json")
REPORT = os.path.join(ROOT, "tools", "probe_report.json")
BLACKLIST = os.path.join(ROOT, "tools", "blacklist.json")
STATIONS_JS = os.path.join(ROOT, "stations.js")


def stream_key(url):
    try:
        p = urllib.parse.urlparse(url)
        return (p.hostname or "").lower() + p.path.rstrip("/")
    except Exception:
        return str(url).lower()


def main():
    data = json.load(open(DATA, encoding="utf-8"))
    report = json.load(open(REPORT, encoding="utf-8"))
    results = report["stations"]

    if len(results) != len(data["stations"]):
        raise SystemExit("probe report/station count mismatch: %d vs %d" %
                         (len(results), len(data["stations"])))

    # Stations the user confirmed unplayable on a real phone (screenshots).
    # Force-remove by name substring regardless of probe result.
    FORCE_DROP = [
        "格莱美音乐台", "民谣", "蓝调", "天籁之音", "舞迷心窍",
        "榆林交通文艺广播", "怀旧音乐广播", "80后音悦台",
        "心灵音乐馆", "动感音悦台", "AsiaFM",
    ]

    kept = []
    removed_stations = []
    removed_lines = []
    for st, res in zip(data["stations"], results):
        name = st["name"]
        alive = [r for r in res["lines"] if r.get("ok")]
        dead = [r for r in res["lines"] if not r.get("ok")]
        if any(k in name for k in FORCE_DROP):
            for r in res["lines"]:
                if r not in dead:
                    dead.append(r)
            alive = []
        if not alive:
            removed_stations.append((name, st.get("group", "其它"),
                                     [(r["url"], r["reason"]) for r in dead]))
            continue
        new_st = dict(st)
        new_st["urls"] = [r["url"] for r in alive]
        if len(new_st["urls"]) < len(st["urls"]):
            removed_lines.append((name, st.get("group", "其它"),
                                  [(r["url"], r["reason"]) for r in dead]))
        kept.append(new_st)

    # Permanent blacklist: every confirmed-dead line URL (host+path key).
    blocked = set()
    for name, group, lines in removed_stations + removed_lines:
        for url, reason in lines:
            blocked.add(stream_key(url))
    if os.path.exists(BLACKLIST):
        blocked.update(json.load(open(BLACKLIST, encoding="utf-8")).get("urls", []))
    bl = {
        "updated": datetime.datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
        "note": "Deep probe confirmed-dead stream URLs (host+path). Daily clean must skip these.",
        "urls": sorted(blocked),
    }
    with open(BLACKLIST, "w", encoding="utf-8") as f:
        json.dump(bl, f, ensure_ascii=False, indent=1)

    # Rewrite radio_clean.json
    data["stations"] = kept
    data["count"] = len(kept)
    data["update_time"] = datetime.datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    with open(DATA, "w", encoding="utf-8", newline="\n") as f:
        json.dump(data, f, ensure_ascii=False, separators=(",", ":"))

    # Rebuild stations.js (keep AIHUA_FALLBACK untouched)
    s = open(STATIONS_JS, encoding="utf-8").read()
    fb = re.search(r"(window\.AIHUA_FALLBACK=)(\[.*?\])(;)", s, re.S).group(2)
    snap = [{"name": st["name"], "url": st["urls"][0], "group": st.get("group", "其它")}
            for st in kept if st.get("urls")]
    out = ("/* 爱华电台 v2.7 - 深度探活后仅保留实测可播 HLS/DASH 源 */\n"
           "window.AIHUA_FALLBACK=" + fb + ";\n"
           "window.AIHUA_STATIONS=" +
           json.dumps(snap, ensure_ascii=False, separators=(",", ":")) + ";\n")
    with open(STATIONS_JS, "w", encoding="utf-8", newline="\n") as f:
        f.write(out)

    # Summary
    print("== cleanup summary ==")
    print("before: %d stations, %d lines" %
          (report["total_stations"], report["total_lines"]))
    print("after:  %d stations, %d lines" %
          (len(kept), sum(len(s["urls"]) for s in kept)))
    print("removed stations: %d | removed lines: %d | blacklist entries: %d" %
          (len(removed_stations), sum(len(x[2]) for x in removed_lines), len(blocked)))
    print("\n-- removed stations by group --")
    for g, n in collections.Counter(x[1] for x in removed_stations).most_common():
        print("  %s: %d" % (g, n))
    print("\n-- removed stations detail --")
    for name, group, lines in removed_stations:
        print("  [%s] %s <- %s" % (group, name, lines[0][1] if lines else ""))
    print("\n-- 陕西 detail --")
    for st in kept:
        if st.get("group") == "陕西":
            print("  KEEP %s (%d lines)" % (st["name"], len(st["urls"])))
    for name, group, lines in removed_stations:
        if group == "陕西":
            print("  DROP %s" % name)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
