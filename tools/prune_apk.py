#!/usr/bin/env python3
"""Delete every APK in the repo except the newest one.

    python tools/prune_apk.py            # dry run, just lists what would go
    python tools/prune_apk.py --apply    # actually commit the deletions

Why this exists: apk/ accumulated one file per release. Pages serves all of
them, so the broken v3.5.0 build (its manifest still said versionCode 28 /
3.4.0) stayed downloadable forever. GitHub's git/trees API deletes an entry
when it is sent with "sha": null, which is what this script uses.
"""
import json
import os
import re
import subprocess
import sys
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
API = "https://api.github.com/repos/aihua369/GlobalRadio"
APK_DIR = os.path.join(ROOT, "apk")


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


def req(method, path, payload=None):
    body = json.dumps(payload).encode() if payload is not None else None
    r = urllib.request.Request(API + path, data=body, method=method)
    r.add_header("Authorization", "Bearer " + TOK)
    r.add_header("Accept", "application/vnd.github+json")
    r.add_header("X-GitHub-Api-Version", "2022-11-28")
    if body:
        r.add_header("Content-Type", "application/json")
    with urllib.request.urlopen(r, timeout=180) as resp:
        raw = resp.read()
        return json.loads(raw) if raw else {}


def newest_local():
    """Tracked APKs on disk; the highest version is the one we keep."""
    names = [n for n in os.listdir(APK_DIR)
             if n.startswith("GlobalRadio-v") and n.endswith(".apk")]
    if not names:
        raise SystemExit("no local apk to keep")
    return "apk/" + sorted(names, key=ver_key)[-1]


def ver_key(name):
    return tuple(int(x) for x in re.findall(r"\d+", name))


def main():
    apply = "--apply" in sys.argv
    keep_name = newest_local()
    if not os.path.isfile(os.path.join(ROOT, keep_name)):
        raise SystemExit("missing " + keep_name)

    base = req("GET", "/git/ref/heads/main")["object"]["sha"]
    tree_sha = req("GET", "/git/commits/" + base)["tree"]["sha"]
    tree = req("GET", "/git/trees/%s?recursive=1" % tree_sha)

    victims = [
        n["path"] for n in tree["tree"]
        if n["path"].startswith("apk/")
        and n["path"].endswith(".apk")
        and n["path"] != keep_name
    ]
    victims.sort(key=ver_key)
    print("keep   %s" % keep_name)
    print("delete %d file(s):" % len(victims))
    for v in victims:
        print("  - %s" % v)
    if not victims:
        print("nothing to do")
        return
    if not apply:
        print("\ndry run only; add --apply to commit")
        return

    new_tree = req("POST", "/git/trees", {
        "base_tree": tree_sha,
        "tree": [{"path": v, "mode": "100644", "type": "blob", "sha": None} for v in victims],
    })
    commit = req("POST", "/git/commits", {
        "message": "chore: 仓库只保留最新安装包, 移除 %d 个历史 APK" % len(victims),
        "tree": new_tree["sha"],
        "parents": [base],
    })
    req("PATCH", "/git/refs/heads/main", {"sha": commit["sha"], "force": False})
    print("deleted %d file(s), commit %s" % (len(victims), commit["sha"]))


if __name__ == "__main__":
    main()
