#!/usr/bin/env python3
"""Turn the cleaned list into a portable radio.json.

The {\"radio\": [...]} shape is what several third-party radio apps use
(FmRadio and friends), so publishing it lets other people subscribe to this
station list — and gives us a real URL to test the subscription path against.

    python tools/make_public_radio.py
"""
import json
import os

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(ROOT, "radio_clean.json")
OUT = os.path.join(ROOT, "radio.json")


def main():
    with open(SRC, encoding="utf-8") as f:
        data = json.load(f)
    stations = data.get("stations") or []
    radio = []
    for i, st in enumerate(stations, 1):
        urls = st.get("urls") or []
        if not urls:
            continue
        radio.append({
            "name": st.get("name", "").strip(),
            "desc": "hls",
            "region": st.get("group", "") or "其它",
            "url": urls[0],
            "img_url": "",
            "radio_id": "aihua-%d" % i,
        })
    out = {
        "update_time": data.get("update_time", ""),
        "total": len(radio),
        "radio": radio,
    }
    with open(OUT, "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False, indent=1)
    print("radio.json:", len(radio), "stations,", os.path.getsize(OUT), "bytes")


if __name__ == "__main__":
    main()
