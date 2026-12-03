# 爱华电台 · 全球网络收音机

一个**手机优先**的网络收音机 App。打开就是全屏应用界面，可以装到手机主屏幕，也可以打包成 Android APK。无需后端、无需构建、无需申请 API Key。

> **v1.1.0 更新**：App 更名为「爱华电台」并换用新图标；新增 Android 前台服务，最小化 / 锁屏后播放不再中断，通知栏与锁屏可切台暂停；设置页新增「我的直播源」，可添加自己的 MP3 / AAC / HLS 流地址。

电台数据来自 [Radio Browser](https://www.radio-browser.info/) 社区数据库，收录全球数万个公开网络电台。

---

## 下载 Android APK

**推荐：GitHub Releases（已发布，点开即下载）**

打开 <https://github.com/aihua369/GlobalRadio/releases/tag/v1.1.0>，在 **Assets** 区点 `GlobalRadio-v1.1.0.apk` 即可。直链：

<https://github.com/aihua369/GlobalRadio/releases/download/v1.1.0/GlobalRadio-v1.1.0.apk>

旧版 v1.0.0 仍保留在 <https://github.com/aihua369/GlobalRadio/releases/tag/v1.0.0>。

**备用：GitHub Pages 下载页**

GitHub Pages 已开启（`main` / `/`），手机浏览器打开 <https://aihua369.github.io/GlobalRadio/download.html> 点按钮下载；也可以直接访问 <https://aihua369.github.io/GlobalRadio/apk/GlobalRadio-v1.1.0.apk>。

Pages 把仓库文件原样托管在 `github.io` 域名下，完全不经过 `raw.githubusercontent.com` —— 部分地区该域名被拦截，会导致 GitHub 文件页的下载按钮点了没反应。

**其他方式**

| 方式 | 地址 |
| --- | --- |
| 仓库文件页 | <https://github.com/aihua369/GlobalRadio/blob/main/apk/GlobalRadio-v1.1.0.apk> → 点右上角 **Download raw file** |
| raw 直链 | <https://github.com/aihua369/GlobalRadio/raw/main/apk/GlobalRadio-v1.1.0.apk> |

> 注意 URL 里的 `blob/` 不能省略：`github.com/aihua369/GlobalRadio/main/apk/...` 会返回 **Not Found**。

- 已通过 v2/v3 签名校验，Android 7.0（API 24）及以上可直接安装，无需 Root
- 首次安装时，在系统提示里允许「安装未知来源应用」
- 这是自签名包（非应用商店分发），系统可能提示「未知开发者」，选继续即可
- 打开就是完整收音机界面；电台列表需要联网
- 从 v1.0.0 覆盖安装即可升级，包名 `com.aihua369.globalradio` 未变，收藏和音量设置会保留
- Android 13+ 首次播放时会请求通知权限，允许后锁屏才有媒体控制卡片
- 重新出包后执行 `python tools/make_download_page.py` 可重建下载页

---

## 功能

- **发现**：按 30+ 个国家/地区、30+ 种音乐风格浏览，热门电台一键换一批、加载更多
- **搜索**：按名称、风格、国家、语言搜索，带热门关键词推荐
- **收藏**：本地保存喜欢的电台，不依赖账号
- **播放器**：迷你播放条 + 全屏播放器、上/下一台、音量、收藏、分享、睡眠定时（15/30/60/90 分钟）
- **后台播放**：Android 版使用前台服务 + 唤醒锁 + 音频焦点，最小化或锁屏后声音持续播放；通知栏和锁屏卡片可播放/暂停/切台，耳机线控与蓝牙媒体键也可用
- **自定义直播源**：设置页填入「电台名称 + 直播地址」即可添加自己的 MP3 / AAC / HLS 流，出现在收藏列表可直接播放，数据只存本机
- **锁屏控制**：网页版通过 Media Session API 在锁屏和通知栏显示台名、封面并控制播放
- **App 体验**：底部 Tab 导航、沉浸式配色、深浅主题、安全区适配、触感反馈、下拉关闭播放器
- **离线外壳**：Service Worker 缓存应用界面，弱网时仍能打开 App（电台列表需联网）
- **桌面预览**：在电脑上打开会自动收成手机外框，方便调试和演示

---

## 直接在手机上用（推荐，最快）

### 1. 打开在线版

GitHub Pages 已开启（Settings → Pages → `main` / `root`），无需再配置。

在线地址：<https://aihua369.github.io/GlobalRadio/>

### 2. 装到手机主屏幕

| 平台 | 操作 |
| --- | --- |
| Android（Chrome） | 打开网址 → 右上角菜单 → **安装应用** / **添加到主屏幕** |
| iPhone（Safari） | 打开网址 → 底部分享按钮 → **添加到主屏幕** |

装好后从桌面图标启动，没有浏览器地址栏，和普通 App 一样全屏运行。

> 网址必须是 `https://`（GitHub Pages 自带），PWA 安装和锁屏控制才可用。

---

## 本地运行

```bash
cd GlobalRadio
python -m http.server 8080
# 或 npm run dev   (需要 Node，使用 npx http-server)
```

浏览器打开 <http://localhost:8080>。也可以直接双击 `index.html` 看界面，但 Service Worker 和部分 API 行为需要 HTTP 环境。

---

## 自行重新构建 APK

仓库里已经包含构建好的 APK 和全部原生壳源码（`android-shell/`）。要自己重建，只需 Git Bash + curl + Python，**不需要 Android Studio、Gradle 或 Maven**：

```bash
bash tools/build-apk.sh
```

脚本首次运行会自动下载 JDK 17、Android build-tools 34 和 android.jar 到 `../.build`，之后依次完成：

1. `aapt2` 编译图标与 Manifest
2. `javac` + `d8` 把 `MainActivity.java` 编成 `classes.dex`
3. 把 PWA 全部文件塞进 `assets/`
4. `zipalign` 对齐 + 自签名（v2/v3），输出 `apk/GlobalRadio-v1.0.0.apk`

原生壳是一个极简 WebView：把 `assets/` 映射到虚拟 `https://` 源，因此网页里的跨域请求、音频播放和 localStorage 与网页版行为一致；`app.js` 检测到原生环境时会跳过 Service Worker（资源本来就在包里）。

> 签名密钥保存在 `../.build/globalradio.keystore`，同一台机器重复构建可直接覆盖安装；换机器重建会生成新签名，需先卸载旧版。
> `package.json` 里也保留了 Capacitor 的 `cap:add:android` / `cap:sync` 脚本，作为另一种打包选择。

---

## 关于数据源与播放限制

- 请求会带上 `hidebroken=true`，并在默认情况下带 `is_https=true`，只取可用的 HTTPS 直播流。
- **为什么默认过滤 HTTPS**：页面部署在 `https://` 上，浏览器会拦截 `http://` 音频（混合内容），手机上表现为点开没声音。设置里可以打开「显示非 HTTPS 电台」，这些台会标上黄色 `HTTP 可能受限` 标记，但不保证能播。
- 多个 Radio Browser 镜像自动故障转移，设置页有「检测」按钮可查看当前连接状态。
- 点击播放时会向社区数据库上报一次点击计数，用于电台热度排序。
- 部分电台流有地域限制或临时下线，属于电台自身可用性问题，换个台即可。
- iOS 对网页音频的后台/锁屏播放有系统限制，行为可能和 Android 不同。

---

## 项目结构

```
GlobalRadio/
├── index.html            # App 结构 + SVG 图标 sprite
├── download.html         # 内嵌 APK 的自包含下载页（GitHub Pages）
├── style.css             # 移动优先样式、深浅主题、手机外框
├── app.js                # 数据源、渲染、播放器、设置（原生 JS，零依赖）
├── manifest.json         # PWA 安装配置（standalone / 图标 / 快捷方式）
├── sw.js                 # Service Worker，离线应用外壳
├── apk/
│   └── GlobalRadio-v1.0.0.apk  # 已签名的可安装包
├── android-shell/
│   ├── AndroidManifest.xml
│   ├── res/mipmap-xxxhdpi/ic_launcher.png
│   └── src/com/aihua369/globalradio/MainActivity.java
├── icons/                # 192 / 512 / maskable / Apple Touch 图标
├── tools/
│   ├── make_icons.py     # 纯标准库生成 PNG 图标
│   ├── make_download_page.py # 生成 APK 下载页 download.html
│   ├── prepare-www.js    # Capacitor 打包前准备 www/
│   └── build-apk.sh      # 一键构建并签名 APK
├── capacitor.config.json # 可选的 Capacitor 配置
├── package.json
├── .gitignore
└── LICENSE               # MIT
```

所有资源路径都写成相对路径，因此同一份代码既能跑在域名根目录，也能跑在 GitHub Pages 的 `/GlobalRadio/` 子路径下。

---

## 致谢与许可

电台数据由 [Radio Browser](https://www.radio-browser.info/) 社区维护；HLS 流播放使用 [hls.js](https://github.com/video-dev/hls.js/)（仅在遇到 m3u8 流时按需加载）。

本项目代码采用 **MIT License**，详见 [LICENSE](./LICENSE)。各电台节目的版权归原广播方所有。
