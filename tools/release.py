#!/usr/bin/env python3
"""Create (or refresh) a GitHub Release and attach the built APK.

    python tools/release.py 3.1.0

Uses the token from git's credential store, the same way push_api.py does.
Pages serves the APK too, but the release gives a stable download link and a
place to keep the changelog.
"""
import json
import os
import subprocess
import sys
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
API = "https://api.github.com/repos/aihua369/GlobalRadio"
UPLOADS = "https://uploads.github.com/repos/aihua369/GlobalRadio"


def token():
    data = "protocol=https\nhost=github.com\n\n".encode()
    out = subprocess.check_output(
        ["git", "credential", "fill"], input=data, stderr=subprocess.DEVNULL
    ).decode()
    for line in out.splitlines():
        if line.startswith("password="):
            return line.split("=", 1)[1]
    raise SystemExit("no github token in credential store")


TOK = token()


def req(method, path, payload=None, base=API):
    body = json.dumps(payload).encode() if payload is not None else None
    r = urllib.request.Request(base + path, data=body, method=method)
    r.add_header("Authorization", "Bearer " + TOK)
    r.add_header("Accept", "application/vnd.github+json")
    r.add_header("X-GitHub-Api-Version", "2022-11-28")
    if body:
        r.add_header("Content-Type", "application/json")
    with urllib.request.urlopen(r, timeout=120) as resp:
        raw = resp.read()
        return json.loads(raw) if raw else {}


def main():
    ver = sys.argv[1] if len(sys.argv) > 1 else "3.1.0"
    tag = "v" + ver
    apk = os.path.join(ROOT, "apk", "GlobalRadio-v%s.apk" % ver)
    if not os.path.isfile(apk):
        raise SystemExit("missing " + apk)
    meta_path = os.path.join(ROOT, "version.json")
    notes = ""
    if os.path.isfile(meta_path):
        with open(meta_path, encoding="utf-8") as f:
            notes = json.load(f).get("notes", "")
    body = (notes or "") + (
        "\n\n安装：下载 `GlobalRadio-%s.apk` 覆盖安装即可，包名与签名保持不变。\n"
        "v3.1.0 起也可以直接在 App 内「设置 → 检查更新」升级。" % ver
    )
    try:
        rel = req("POST", "/releases", {
            "tag_name": tag,
            "target_commitish": "main",
            "name": "爱华电台 %s" % tag,
            "body": body,
            "draft": False,
            "prerelease": False,
        })
        print("release", rel["id"], tag)
    except Exception as e:
        # Already exists (e.g. re-running): reuse it.
        print("create failed (%s), looking up existing" % e)
        rel = req("GET", "/releases/tags/" + tag)
        print("release", rel["id"], tag)

    name = os.path.basename(apk)
    for asset in rel.get("assets", []):
        if asset["name"] == name:
            req("DELETE", "/releases/assets/%d" % asset["id"])
            print("deleted old asset", asset["id"])
    with open(apk, "rb") as f:
        data = f.read()
    r = urllib.request.Request(
        UPLOADS + "/releases/%d/assets?name=%s" % (rel["id"], name),
        data=data, method="POST")
    r.add_header("Authorization", "Bearer " + TOK)
    r.add_header("Content-Type", "application/vnd.android.package-archive")
    with urllib.request.urlopen(r, timeout=300) as resp:
        asset = json.load(resp)
    print("asset", asset["name"], asset["state"], asset["size"])


if __name__ == "__main__":
    main()
