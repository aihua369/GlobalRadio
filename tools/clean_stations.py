#!/usr/bin/env python3
"""Build radio_clean.json from reliable public sources.

Sources (in priority order):
  1. tools/my_own_station.json   - our curated stations (highest priority)
  2. tools/user_stations.m3u     - user supplied M3U list
  3. Radio Browser API           - public directory with DIRECT stream URLs
  4. cooltv feed                 - only direct links, never /api/stream/s/

The old cooltv relay (/api/stream/s/...) now returns "Access Denied", so it is
dropped everywhere. Every station keeps up to 6 fallback lines; a cheap
parallel liveness probe removes dead stations. No third-party packages needed,
so this runs directly in GitHub Actions.
"""
import concurrent.futures
import datetime
import json
import os
import urllib.parse
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
TOOLS = os.path.join(ROOT, "tools")
OWN = os.path.join(TOOLS, "my_own_station.json")
USER_M3U = os.path.join(TOOLS, "user_stations.m3u")
OUT = os.path.join(ROOT, "radio_clean.json")
LOG = os.path.join(TOOLS, "clean_log.txt")
BLACKLIST = os.path.join(TOOLS, "blacklist.json")

RB_HOSTS = ["de1", "de2", "fi1"]
RB_SEARCH = "https://{}.api.radio-browser.info/json/stations/search"
COOLTV = "https://cooltv.top/radio_public.json"

# National / central stations. Only HLS feeds that passed a live probe on
# 2026-12-04. Tokenised satellitepull URLs are deliberately excluded (IP-bound).
# The app only plays HLS/DASH now, so every entry here is an .m3u8 stream.
# CRI 的 5 条 sk.cri.cn 源（905/am846/hyhq/nhzs/hxfh）均已实测可播。
NATIONAL = [
    ("中国之声", "http://ngcdn001.cnr.cn/live/zgzs/index.m3u8"),
    ("经济之声", "https://ngcdn001.cnr.cn/live/jjzs/index.m3u8"),
    ("音乐之声", "https://ngcdn001.cnr.cn/live/yyzs/index.m3u8"),
    ("文艺之声", "https://ngcdn001.cnr.cn/live/wyzs/index.m3u8"),
    ("乡村之声", "https://ngcdn001.cnr.cn/live/xczs/index.m3u8"),
    ("老年之声", "https://ngcdn001.cnr.cn/live/lnzs/index.m3u8"),
    ("环球资讯广播", "https://sk.cri.cn/905.m3u8"),
    ("CRI 英语资讯广播", "https://sk.cri.cn/am846.m3u8"),
    ("CRI 中文环球广播", "https://sk.cri.cn/hyhq.m3u8"),
    ("CRI 南海之声", "https://sk.cri.cn/nhzs.m3u8"),
    ("CRI 世界华声", "https://sk.cri.cn/hxfh.m3u8"),
    ("CCTV-1 伴音", "https://piccpndali.v.myalicdn.com/audio/cctv1_2.m3u8"),
    ("CCTV-4 伴音", "https://piccpndali.v.myalicdn.com/audio/cctv4_2.m3u8"),
    ("CCTV-9 伴音", "https://piccpndali.v.myalicdn.com/audio/cctv9_2.m3u8"),
    ("CCTV-13 伴音", "https://piccpndali.v.myalicdn.com/audio/cctv13_2.m3u8"),
    ("CCTV-15 音乐伴音", "https://piccpndali.v.myalicdn.com/audio/cctv15_2.m3u8"),
    ("KBS 韩国国际广播", "https://api.xmgspace.me/api/kbs-stream/"),
]

MAX_LINES = 6
TIMEOUT = 7
WORKERS = 48
MIN_STATIONS = 200

UA = "Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 Chrome/120 Mobile Safari/537.36"

# Radio Browser stores Chinese provinces in Wade-Giles / pinyin. Map them back
# to the Chinese labels the app uses for grouping.
STATE_CN = {
    "Shensi": "陕西", "shensi": "陕西", "Shanxi": "山西", "Shansi": "山西", "shansi": "山西",
    "Kiangsu": "江苏", "Jiangsu": "江苏", "Jiangsu Sheng": "江苏", "Kiangsu Sheng": "江苏",
    "Shantung": "山东", "Hopei": "河北", "hopei": "河北", "Hebei": "河北",
    "Honan": "河南", "honan": "河南", "Henan Sheng": "河南",
    "Chekiang": "浙江", "chekiang": "浙江", "Zhejiang": "浙江", "Zhejiang Sheng": "浙江",
    "Szechuan": "四川", "Sichuan": "四川", "Kwangtung": "广东", "Guangdong": "广东",
    "Guangzhou": "广东", "Liaoning": "辽宁", "Anhwei": "安徽", "Anhui": "安徽",
    "Sinkiang": "新疆", "Kansu": "甘肃", "kansu": "甘肃", "Gansu": "甘肃",
    "Hunan": "湖南", "hunan": "湖南", "Hupei": "湖北", "hupei": "湖北", "Hubei": "湖北",
    "Kiangsi": "江西", "Jiangxi": "江西", "Fukien": "福建", "Fujian": "福建",
    "Kirin": "吉林", "jilin": "吉林", "Kwangsi": "广西", "kwangsi": "广西",
    "Guangxi Zhuangzu Zizhiqu": "广西", "Heilungkiang": "黑龙江", "Heilongjiang": "黑龙江",
    "Yunnan": "云南", "yunnan": "云南", "Kweichow": "贵州", "Guizhou": "贵州",
    "Ningsia": "宁夏", "Ningxia": "宁夏", "Qinghai": "青海", "Tsinghai": "青海",
    "Tibet": "西藏", "xizang": "西藏", "Xizang": "西藏", "Inner Mongolia": "内蒙古",
    "Beijing": "北京", "Shanghai": "上海", "Tientsin": "天津", "Tianjin": "天津",
    "Chungking": "重庆", "chongqing": "重庆", "Chongqing": "重庆", "Hainan": "海南",
    "Hong Kong": "香港", "Taiwan": "台湾", "Taiwan Hongkong": "台湾",
}

# City -> province, used to group user-supplied stations that have no metadata.
CITY_CN = {
    "西安": "陕西", "榆林": "陕西", "渭南": "陕西", "宝鸡": "陕西", "安康": "陕西",
    "延安": "陕西", "咸阳": "陕西", "铜川": "陕西", "商洛": "陕西", "汉中": "陕西",
    "南京": "江苏", "苏州": "江苏", "无锡": "江苏", "常州": "江苏", "徐州": "江苏",
    "南通": "江苏", "盐城": "江苏", "淮安": "江苏", "连云港": "江苏", "泰州": "江苏",
    "杭州": "浙江", "宁波": "浙江", "温州": "浙江", "嘉兴": "浙江", "金华": "浙江",
    "台州": "浙江", "丽水": "浙江", "绍兴": "浙江", "湖州": "浙江", "舟山": "浙江",
    "青岛": "山东", "济南": "山东", "烟台": "山东", "潍坊": "山东", "淄博": "山东",
    "枣庄": "山东", "临沂": "山东", "滨州": "山东", "东营": "山东", "威海": "山东",
    "郑州": "河南", "洛阳": "河南", "开封": "河南", "南阳": "河南", "安阳": "河南",
    "新乡": "河南", "许昌": "河南", "商丘": "河南", "信阳": "河南", "焦作": "河南",
    "广州": "广东", "深圳": "广东", "佛山": "广东", "顺德": "广东", "韶关": "广东",
    "珠海": "广东", "东莞": "广东", "中山": "广东", "惠州": "广东", "汕头": "广东",
    "武汉": "湖北", "宜昌": "湖北", "襄阳": "湖北", "咸宁": "湖北", "十堰": "湖北",
    "长沙": "湖南", "衡阳": "湖南", "常德": "湖南", "岳阳": "湖南", "郴州": "湖南",
    "成都": "四川", "绵阳": "四川", "乐山": "四川", "泸州": "四川", "眉山": "四川",
    "攀枝花": "四川", "德阳": "四川", "宜宾": "四川",
    "合肥": "安徽", "芜湖": "安徽", "马鞍山": "安徽", "亳州": "安徽", "蚌埠": "安徽",
    "石家庄": "河北", "唐山": "河北", "邯郸": "河北", "邢台": "河北", "保定": "河北",
    "沧州": "河北", "张家口": "河北", "承德": "河北", "廊坊": "河北", "衡水": "河北",
    "太原": "山西", "大同": "山西", "临汾": "山西", "运城": "山西", "长治": "山西",
    "南昌": "江西", "九江": "江西", "赣州": "江西", "鹰潭": "江西", "宜春": "江西",
    "福州": "福建", "厦门": "福建", "泉州": "福建", "平潭": "福建", "莆田": "福建",
    "昆明": "云南", "大理": "云南", "曲靖": "云南",
    "贵阳": "贵州", "遵义": "贵州", "毕节": "贵州",
    "沈阳": "辽宁", "大连": "辽宁", "抚顺": "辽宁", "营口": "辽宁", "锦州": "辽宁",
    "长春": "吉林", "吉林市": "吉林", "延边": "吉林",
    "哈尔滨": "黑龙江", "大庆": "黑龙江", "牡丹江": "黑龙江",
    "南宁": "广西", "桂林": "广西", "北海": "广西", "钦州": "广西", "贵港": "广西",
    "海口": "海南", "三亚": "海南", "兰州": "甘肃", "银川": "宁夏", "西宁": "青海",
    "乌鲁木齐": "新疆", "克拉玛依": "新疆", "喀什": "新疆", "和田": "新疆", "沙湾": "新疆",
    "呼和浩特": "内蒙古", "包头": "内蒙古", "乌海": "内蒙古", "赤峰": "内蒙古",
    "拉萨": "西藏", "重庆": "重庆", "北京": "北京", "上海": "上海", "天津": "天津",
}

PROVINCES = ["陕西", "山西", "江苏", "山东", "河北", "河南", "浙江", "四川", "广东",
             "辽宁", "安徽", "新疆", "甘肃", "湖南", "湖北", "江西", "福建", "吉林",
             "广西", "黑龙江", "云南", "贵州", "宁夏", "青海", "西藏", "内蒙古",
             "北京", "上海", "天津", "重庆", "海南", "香港", "台湾"]


def fetch_json(url, referer=None, timeout=25):
    headers = {"User-Agent": UA, "Accept": "application/json"}
    if referer:
        headers["Referer"] = referer
    req = urllib.request.Request(url, headers=headers)
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8", "replace"))


def normalise(raw):
    u = str(raw or "").strip()
    if not u:
        return ""
    if u.startswith("/"):
        u = "https://cooltv.top" + u
    return u if u.lower().startswith(("http://", "https://")) else ""


def is_dead_relay(url):
    """cooltv's relay and satellitepull token URLs are all dead / IP-bound."""
    u = url.lower()
    return "/api/stream/s/" in u or "satellitepull.cnr.cn" in u


def is_playable_line(url, allow_direct=False):
    """HLS/DASH is always kept. Direct MP3/AAC live feeds are kept only for
    curated sources (allow_direct=True): the app plays them through a native
    <audio> element and the APK proxy streams them without a read timeout.
    Radio Browser entries stay HLS-only so unvetted MP3s do not flood in."""
    u = url.split("?", 1)[0].split("#", 1)[0].lower()
    if is_dead_relay(url):
        return False
    if u.endswith((".m3u8", ".mpd", ".m3u", ".pls", ".asx")):
        return True
    if allow_direct and u.endswith((".mp3", ".aac", ".m4a", ".ogg", ".flac")):
        return True
    # A few providers serve HLS from an extension-less endpoint.
    return "kbs-stream" in u


def clean_lines(lines, allow_direct=False):
    result = []
    for line in lines:
        u = normalise(line)
        if u and is_playable_line(u, allow_direct) and u not in result and len(result) < MAX_LINES:
            result.append(u)
    return result


def group_of_name(name):
    for province in PROVINCES:
        if province in name:
            return province
    for city, province in CITY_CN.items():
        if city in name:
            return province
    return "其它"


def key_of(name):
    return "".join(str(name).lower().split()).replace("（", "(").replace("）", ")")


def add_station(stations, name, group, urls, priority):
    name = str(name or "").strip()
    if not name or not urls:
        return
    key = key_of(name)
    entry = stations.get(key)
    if entry is None:
        stations[key] = {"name": name, "group": group or "其它",
                         "urls": list(urls), "priority": priority}
        return
    # Merge fallback lines. Own/user lists win on group and are placed first.
    if priority < entry["priority"]:
        entry["priority"] = priority
        if group and group != "其它":
            entry["group"] = group
        entry["name"] = name
    elif entry["group"] == "其它" and group and group != "其它":
        entry["group"] = group
    for u in urls:
        if u not in entry["urls"] and len(entry["urls"]) < MAX_LINES:
            entry["urls"].append(u)


def load_national(stations):
    """Curated national stations, highest priority so they win any merge."""
    count = 0
    for name, url in NATIONAL:
        if is_playable_line(url):
            add_station(stations, name, "国家台", [url], 0)
            count += 1
    return count


def load_own(stations):
    if not os.path.exists(OWN):
        return 0
    count = 0
    with open(OWN, encoding="utf-8") as f:
        for item in json.load(f):
            name = str((item or {}).get("name") or "").strip()
            urls = clean_lines((item or {}).get("urls") or [], allow_direct=True)
            if name and urls:
                add_station(stations, name, item.get("group") or group_of_name(name), urls, 0)
                count += 1
    return count


def load_user_m3u(stations):
    if not os.path.exists(USER_M3U):
        return 0
    count = 0
    with open(USER_M3U, encoding="utf-8-sig", errors="replace") as f:
        lines = [line.strip() for line in f]
    for i, line in enumerate(lines):
        if not line.startswith("#EXTINF:"):
            continue
        name = line.split(",", 1)[-1].strip()
        url = lines[i + 1] if i + 1 < len(lines) else ""
        urls = clean_lines([url])
        if name and urls:
            add_station(stations, name, group_of_name(name), urls, 1)
            count += 1
    return count


def load_radio_browser(stations):
    """Radio Browser already checks streams; use its direct url_resolved field."""
    items = []
    for host in RB_HOSTS:
        try:
            params = urllib.parse.urlencode({
                "countrycode": "CN", "hidebroken": "true",
                "limit": "5000", "order": "clickcount", "reverse": "true"
            })
            items = fetch_json(RB_SEARCH.format(host) + "?" + params)
            if isinstance(items, list) and items:
                break
        except Exception:
            continue
    count = 0
    for item in items:
        try:
            name = str(item.get("name") or "").strip()
            url = normalise(item.get("url_resolved") or item.get("url"))
            if not name or not url or not is_playable_line(url):
                continue
            state = str(item.get("state") or "").strip()
            group = STATE_CN.get(state, "") or group_of_name(name)
            add_station(stations, name, group, [url], 2)
            count += 1
        except Exception:
            continue
    return count


def load_cooltv(stations):
    """Only direct links from cooltv; the /api/stream/s/ relay is dead."""
    try:
        data = fetch_json(COOLTV + "?_net=" + str(int(datetime.datetime.now().timestamp())),
                          referer="https://cooltv.top/")
        rows = data.get("data") if isinstance(data, dict) else None
    except Exception:
        return 0
    count = 0
    for item in rows or []:
        try:
            name = str((item or {}).get("name") or "").strip()
            urls = clean_lines(str(item.get("stream_url") or "").split(";"))
            if name and urls:
                group = str(item.get("location") or "").strip() or group_of_name(name)
                add_station(stations, name, group, urls, 3)
                count += 1
        except Exception:
            continue
    return count


def check_url(url):
    """Cheap liveness probe: read at most 4 KB, no full stream download."""
    try:
        host = urllib.parse.urlparse(url).netloc
        req = urllib.request.Request(url, headers={
            "User-Agent": UA,
            "Referer": "https://" + host + "/",
            "Range": "bytes=0-2047",
        })
        with urllib.request.urlopen(req, timeout=TIMEOUT) as resp:
            code = getattr(resp, "status", resp.getcode())
            ctype = (resp.headers.get("Content-Type") or "").lower()
            head = resp.read(4096)
        if code not in (200, 206):
            return False
        if "text/html" in ctype and not head.lstrip().startswith(b"#EXTM3U"):
            return False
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
    stations = {}

    counts = {
        "国家台": load_national(stations),
        "自有电台": load_own(stations),
        "用户列表": load_user_m3u(stations),
        "Radio Browser": load_radio_browser(stations),
        "cooltv直链": load_cooltv(stations),
    }
    log.append("源计数: " + ", ".join("%s %d" % kv for kv in counts.items()))
    log.append("合并后电台数: %d" % len(stations))

    # Drop stations whose primary stream is the same as another (host+path,
    # ignoring http/https and query). Highest priority (national/own) wins,
    # so curated CRI/CNR entries stay instead of Radio Browser duplicates.
    def stream_key(url):
        try:
            from urllib.parse import urlparse
            p = urlparse(url)
            return (p.hostname or "").lower() + p.path.rstrip("/")
        except Exception:
            return str(url).lower()

    seen_streams = {}
    for key in sorted(stations, key=lambda k: (stations[k]["priority"], k)):
        primary = stations[key]["urls"][0] if stations[key].get("urls") else ""
        sk = stream_key(primary)
        if sk and sk in seen_streams:
            del stations[key]
        elif sk:
            seen_streams[sk] = key
    log.append("按播放源去重后电台数: %d" % len(stations))

    # Permanent blacklist: URLs confirmed unplayable by the deep probe are
    # stored (as host+path keys) so daily auto-clean never re-adds them.
    blocked = set()
    if os.path.exists(BLACKLIST):
        try:
            with open(BLACKLIST, encoding="utf-8") as f:
                blocked = set(json.load(f).get("urls", []))
        except Exception:
            blocked = set()
    if blocked:
        for key in list(stations):
            lines = [u for u in stations[key]["urls"] if stream_key(u) not in blocked]
            if lines:
                stations[key]["urls"] = lines
            else:
                del stations[key]
        log.append("黑名单过滤后电台数: %d" % len(stations))

    if not stations:
        log.append("没有任何数据源，保留上一轮文件")
        write_log(log)
        print(log[-1])
        return 0

    # Probe the primary line of every station in parallel. Remaining lines are
    # kept as fallbacks; the app switches automatically if one fails.
    names = list(stations.keys())
    with concurrent.futures.ThreadPoolExecutor(max_workers=WORKERS) as pool:
        futures = {pool.submit(check_url, stations[n]["urls"][0]): n for n in names}
        alive = {}
        for future in concurrent.futures.as_completed(futures):
            n = futures[future]
            try:
                alive[n] = future.result()
            except Exception:
                alive[n] = False

    cleaned = []
    removed = []
    for n in names:
        station = stations[n]
        if not alive.get(n):
            removed.append(station["name"] + " [" + station["urls"][0] + "]")
            continue
        station.pop("priority", None)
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

    payload = {"update_time": stamp, "count": len(cleaned), "stations": cleaned}
    tmp = OUT + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False, separators=(",", ":"))
    os.replace(tmp, OUT)
    write_log(log)
    print("radio_clean.json: %d stations (from %d); log: %s" %
          (len(cleaned), len(stations), LOG))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
