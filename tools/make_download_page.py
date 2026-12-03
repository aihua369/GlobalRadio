#!/usr/bin/env python3
"""Generate the APK landing page.

GitHub Pages serves every file in the repository from the github.io domain,
so the page simply links to the APK sitting next to it. That avoids
raw.githubusercontent.com, which is blocked on some networks.

Re-run after rebuilding the APK:

    python tools/make_download_page.py
"""
import hashlib
import os

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
APK_DIR = os.path.join(ROOT, "apk")
# Pick the newest signed APK so the page always points at the current release.
versions = []
for name in os.listdir(APK_DIR):
    if name.startswith("GlobalRadio-v") and name.endswith(".apk"):
        versions.append(name)
APK_NAME = sorted(versions)[-1]
APK = os.path.join(APK_DIR, APK_NAME)
OUT = os.path.join(ROOT, "download.html")

with open(APK, "rb") as f:
    data = f.read()

sha = hashlib.sha256(data).hexdigest()
size_kb = len(data) / 1024

TEMPLATE = """<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="theme-color" content="#0b1017">
<title>爱华电台 - 下载 Android 安装包</title>
<style>
  * { box-sizing: border-box; }
  body {
    margin: 0; min-height: 100dvh; padding: 32px 20px calc(32px + env(safe-area-inset-bottom));
    display: flex; align-items: center; justify-content: center;
    background: radial-gradient(120% 80% at 50% 0%, #16283d 0%, #0b1017 60%, #070a0f 100%);
    color: #eaf1fb; font: 16px/1.6 -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
  }
  .card {
    width: 100%; max-width: 420px; padding: 30px 26px;
    background: rgba(255,255,255,.045); border: 1px solid rgba(255,255,255,.10);
    border-radius: 22px; box-shadow: 0 24px 60px rgba(0,0,0,.45);
  }
  .logo {
    width: 62px; height: 62px; margin: 0 auto 18px; border-radius: 18px;
    display: grid; place-items: center; font-size: 30px;
    background: linear-gradient(145deg, #ff5b6e, #ff9a4d);
  }
  h1 { margin: 0; text-align: center; font-size: 24px; letter-spacing: .3px; }
  .sub { margin: 6px 0 24px; text-align: center; color: #93a5bd; font-size: 14px; }
  .meta { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; margin-bottom: 24px; }
  .meta div {
    padding: 12px 6px; text-align: center; border-radius: 12px;
    background: rgba(255,255,255,.05); border: 1px solid rgba(255,255,255,.07);
  }
  .meta b { display: block; font-size: 15px; }
  .meta span { font-size: 11px; color: #8fa2bb; }
  .btn {
    display: block; width: 100%; padding: 16px; border: 0; border-radius: 14px;
    text-align: center; text-decoration: none; font: 600 17px/1 inherit; color: #fff;
    background: linear-gradient(135deg, #ff4d63, #ff8a3d);
    box-shadow: 0 10px 26px rgba(255,77,99,.30);
  }
  .btn:active { transform: translateY(1px); }
  .alt { display: block; margin-top: 14px; text-align: center; font-size: 13px; color: #8fa2bb; }
  .alt a { color: #7fb2ff; }
  .hint { margin-top: 22px; font-size: 13px; color: #93a5bd; }
  .hint ol { margin: 8px 0 0; padding-left: 20px; }
  .hint li { margin: 5px 0; }
  .hash { margin-top: 18px; font: 11px/1.5 ui-monospace, Consolas, monospace; color: #63758e; word-break: break-all; }
  .note { margin-top: 14px; font-size: 12px; color: #6f829c; text-align: center; }
  .author { margin-top: 16px; padding-top: 14px; border-top: 1px solid rgba(255,255,255,.08); text-align: center; font-size: 13px; color: #7fb2ff; font-weight: 600; }
</style>
</head>
<body>
<div class="card">
  <div class="logo">&#9835;</div>
  <h1>爱华电台</h1>
  <p class="sub">全球网络收音机 &middot; Android 安装包</p>
  <div class="meta">
    <div><b>__VERSION__</b><span>版本</span></div>
    <div><b>__SIZE__ KB</b><span>文件大小</span></div>
    <div><b>7.0+</b><span>Android</span></div>
  </div>
  <a class="btn" href="apk/__APK__" download="__APK__">下载 APK 安装包</a>
  <span class="alt">没反应？试试 <a href="https://github.com/aihua369/GlobalRadio/blob/main/apk/__APK__">仓库文件页</a> 的 Download raw file</span>
  <div class="hint">
    <strong style="color:#eaf1fb">安装提示</strong>
    <ol>
      <li>点上方按钮下载 <code>__APK__</code></li>
      <li>打开安装包，按提示允许「安装未知来源应用」</li>
      <li>安装完成后打开即用，电台列表需要联网</li>
      <li>后台播放会常驻通知；首次播放请允许通知权限</li>
    </ol>
  </div>
  <div class="hash">SHA-256: __SHA__</div>
  <div class="note">本页与安装包同域托管，下载不经过 raw 域名。</div>
  <div class="author">作者：爱华 QQ 498825173</div>
</div>
</body>
</html>
"""

version = APK_NAME[len("GlobalRadio-"):-len(".apk")]
html = (TEMPLATE
        .replace("__APK__", APK_NAME)
        .replace("__VERSION__", version)
        .replace("__SIZE__", "%.0f" % size_kb)
        .replace("__SHA__", sha))

with open(OUT, "w", encoding="utf-8", newline="\n") as f:
    f.write(html)

print("wrote %s (%d bytes)" % (OUT, os.path.getsize(OUT)))
print("apk %d bytes, sha256 %s" % (len(data), sha))
