#!/usr/bin/env python3
"""Build radio_clean.json from the cooltv feed plus our own curated stations.

Design (per the 豆包 plan):
  * fetch cooltv once, normalise every station to {name, group, urls:[...]}
  * merge tools/my_own_station.json (own entries win on the same name)
  * validate a few URLs in parallel and drop entries with no working line
  * never overwrite the last good file when the source or validation fails

No third-party packages are required, so this runs in GitHub Actions directly.
"""
import concurrent.futures
import datetime
import json
import os
import shutil
import urllib.error
import urllib.parse
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
TOOLS = os.path.join(ROOT, "tools")
COOLTV = "https://cooltv.top/radio_public.json"
SOURCE = os.path.join(TOOLS, "my_own_station.json")
OUT = os.path.join(ROOT, "radio_clean.json")
LOG = os.path.join(TOOLS, "clean_log.txt")

MAX_LINES = 6
VALIDATE_MAX = 3
TIMEOUT = 6
WORKERS = 28
MIN_STATIONS = 200

# Stable official lines for stations whose cooltv feed is IP-bound.
OFFICIAL_LINE = {
    "陕西音乐广播": "http://radio.snrtv.com/audio/music/index.m3u8",
    "陕西经济广播": "http://radio.snrtv.com/audio/encnomy/index.m3u8",
    "陕西交通广播": "http://radio.snrtv.com/audio/traffic/index.m3u8",
    "陕西农村广播": "http://radio.snrtv.com/audio/country/index.m3u8",
    "陕西新闻广播": "http://radio.snrtv.com/audio/news/index.m3u8",
}

UA = "Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 Chrome/120 Mobile Safari/537.36"


def fetch_json(url, referer="https://cooltv.top/"):
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Referer": referer})
    with urllib.request.urlopen(req, timeout=20) as resp:
        return json.loads(resp.read().decode("utf-8", "replace"))


def normalise(raw):
    u = str(raw or "").strip()
    if not u:
        return ""
    if u.startswith("/"):
        u = "https://cooltv.top" + u
    return u if u.lower().startswith(("http://", "https://")) else ""


def collect_lines(raw, name):
    parts = str(raw or "").split(";")
    lines = []

    def push(value):
        u = normalise(value)
        if u and u not in lines and len(lines) < MAX_LINES:
            lines.append(u)

    if OFFICIAL_LINE.get(name):
        push(OFFICIAL_LINE[name])
    for part in parts:
        u = normalise(part)
        if u and "satellitepull.cnr.cn" not in u and "/api/stream/s/" not in u:
            push(u)
    for part in parts:
        if "/api/stream/s/" in normalise(part):
            push(part)
    for part in parts:
        if "satellitepull.cnr.cn" in normalise(part):
            push(part)
    return lines


def clean_lines(lines):
    result = []
    for line in lines:
        u = normalise(line)
        if u and u not in result and len(result) < MAX_LINES:
            result.append(u)
    return result


def check_url(url):
    """Cheap liveness probe: 2 KB range request, no full stream download."""
    try:
        host = urllib.parse.urlparse(url).netloc
        req = urllib.request.Request(url, headers={
            "User-Agent": UA,
            "Referer": "https://" + host + "/",
            "Range": "bytes=0-2047",
        })
        with urllib.request.urlopen(req, timeout=TIMEOUT) as resp:
            code = getattr(resp, "status", resp.getcode())
            ctype = resp.headers.get("Content-Type", "") or ""
            head = resp.read(4096)
        if code not in (200, 206):
            return False
        if "text/html" in ctype.lower() and not head.lstrip().startswith(b"#EXTM3U"):
            return False
        if url.lower().split("?")[0].endswith(".m3u8"):
            if head.lstrip().startswith(b"#EXTM3U"):
                return True
            return "mpegurl" in ctype.lower() or "octet-stream" in ctype.lower()
        return True
    except Exception:
        return False


def write_log(lines):
    try:
        with open(LOG, "w", encoding="utf-8") as f:
            f.write("\n".join(lines) + "\n")
    except OSError:
        pass


def main():
    stamp = datetime.datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    log = ["radio_clean 生成时间: " + stamp]

    # 1) always try the remote feed
    try:
        feed = fetch_json(COOLTV + "?_net=" + str(int(datetime.datetime.now().timestamp())))
        if not isinstance(feed, dict) or not isinstance(feed.get("data"), list):
            raise ValueError("cooltv 数据格式不对")
    except Exception as exc:
        log.append("拉取 cooltv 失败: %r; 保留上一轮文件" % (exc,))
        write_log(log)
        print(log[-1])
        return 0

    stations = {}
    for item in feed["data"]:
        try:
            if not isinstance(item, dict):
                continue
            name = str(item.get("name") or "").strip()
            if not name:
                continue
            group = str(item.get("location") or "").strip() or "其它"
            urls = collect_lines(item.get("stream_url") or "", name)
            if urls:
                stations[name] = {"name": name, "group": group, "urls": urls}
        except Exception:
            continue

    # 2) own stations override and extend the list
    if os.path.exists(SOURCE):
        try:
            with open(SOURCE, encoding="utf-8") as f:
                own = json.load(f)
            for item in own:
                name = str(item.get("name") or "").strip()
                if not name:
                    continue
                urls = clean_lines(item.get("urls") or [])
                if not urls:
                    continue
                stations[name] = {
                    "name": name,
                    "group": str(item.get("group") or "其它").strip(),
                    "urls": urls,
                }
        except Exception as exc:
            log.append("读取自有电台失败: %r" % (exc,))

    log.append("合并后电台数: %d" % len(stations))

    # 3) parallel liveness probe (first few lines only)
    candidates = []
    for station in stations.values():
        for index, url in enumerate(station["urls"][:VALIDATE_MAX]):
            candidates.append((station["name"], index, url))

    results = {}
    with concurrent.futures.ThreadPoolExecutor(max_workers=WORKERS) as pool:
        future_map = {pool.submit(check_url, url): (name, index)
                      for name, index, url in candidates}
        for future in concurrent.futures.as_completed(future_map):
            name, index = future_map[future]
            try:
                results[(name, index)] = future.result()
            except Exception:
                results[(name, index)] = False

    cleaned = []
    removed = []
    for station in stations.values():
        name = station["name"]
        working = [url for index, url in enumerate(station["urls"])
                   if index >= VALIDATE_MAX or results.get((name, index))]
        if not working:
            removed.append(name + " [" + station["urls"][0] + "]")
            continue
        station["urls"] = working[:MAX_LINES]
        cleaned.append(station)

    log.append("剔除无可用线路电台数: %d" % len(removed))
    if removed:
        log.append("--- 被剔除的电台 ---")
        log.extend(removed)

    if len(cleaned) < MIN_STATIONS:
        log.append("可用电台不足 %d，保留上一轮文件" % MIN_STATIONS)
        write_log(log)
        print(log[-1])
        return 0

    payload = {
        "update_time": stamp,
        "count": len(cleaned),
        "stations": cleaned,
    }
    tmp = OUT + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False, separators=(",", ":"))
    os.replace(tmp, OUT)
    write_log(log)
    print("radio_clean.json: %d stations, log: %s" % (len(cleaned), LOG))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
