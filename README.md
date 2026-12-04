# 爱华电台 · 在线列表版 v2.0.2

一个**手机优先**的网络收音机 App。电台列表启动时从 cooltv 在线拉取（1676 个可播台 / 37 个分组），带本地缓存和 5 条央广应急兜底，断网也能开；可以装到手机主屏幕，也可以直接安装 Android APK。无需后端、无需申请 API Key。

> **v2.0.2 更新**：按使用者网络自动定位，把所在省份分组排到「全部 / 国家台」之后第三位（带绿点标识）；修复陕西 5 个电台无法播放（改用陕西广电 snrtv 官方源）。
>
> **v2.0.1 修复**：修复所有电台无法播放的问题——央广 m3u8 源的 CORS 只允许 cctv 官网，导致 hls.js 被浏览器拦截。现在 APK 内置媒体流透明代理（原生转发并补全 CORS 头），并把 hls.js / dash.js 打包到本地，不再依赖境外 CDN。
>
> **v2.0.0 更新（大改）**：数据源从内置静态列表改为**在线动态列表**。启动自动拉取 cooltv（`radio_public.json`，6 秒超时），成功则渲染并缓存，失败则用缓存 → 预置快照 → 5 条央广兜底逐级降级；新增分组切换（全部/国家台/各省/港澳台）、顶部【刷新列表】按钮；播放失败的电台自动置灰并提示。原来的 305 个内置台已全部移除。
>
> **v1.3.1 更新**：设置页「关于」区新增作者署名「作者：爱华 QQ 498825173」。
>
> **v1.3.0 更新**：新增「音乐台 / 国家台」分类切换；批量探测后删除 7 个失效音乐台。

## 下载 Android APK

**推荐：GitHub Releases**

打开 <https://github.com/aihua369/GlobalRadio/releases/tag/v2.0.2>，在 **Assets** 区点 `GlobalRadio-v2.0.2.apk`。直链：

<https://github.com/aihua369/GlobalRadio/releases/download/v2.0.2/GlobalRadio-v2.0.2.apk>

**备用：GitHub Pages 下载页**

手机浏览器打开 <https://aihua369.github.io/GlobalRadio/download.html> 点按钮下载；也可以直接访问 <https://aihua369.github.io/GlobalRadio/apk/GlobalRadio-v2.0.2.apk>。

- 已通过 v2/v3 签名校验，Android 7.0（API 24）及以上可直接安装
- 首次安装请在系统提示里允许「安装未知来源应用」
- 自签名包（非应用商店分发），系统提示「未知开发者」选继续即可
- 从旧版覆盖安装即可升级，包名 `com.aihua369.globalradio` 未变

## 数据源与启动逻辑

1. **在线**：APK 通过原生同源代理请求 `https://cooltv.top/radio_public.json`（该接口没有 CORS 头，网页直连会被浏览器拦，所以 APK 走原生层代理；纯网页版降级到快照）。6 秒超时。
2. **解析**：只取每条电台 `stream_url` 里第一个可用的直链，跳过 `/api/stream/s/` 鉴权代理；单条格式错误直接跳过，不崩溃。
3. **缓存**：成功后写入 `localStorage`，下次启动先显示缓存、后台再刷新。
4. **降级**：网络失败 / 超时 / 解析错 → 本地缓存 → 预置快照（`stations.js`）→ 5 条央广应急列表。
5. **刷新**：搜索栏右侧的刷新按钮可手动重新拉取在线列表。
6. **置灰**：播放报错的电台标记 `valid=false`，标题置灰划线，提示「该电台暂时无法播放」。

界面标注：列表来自第三方聚合，不保证所有电台稳定可用。

## 导入订阅源

设置页点「导入」，两种方式：

- **从剪贴板导入**：复制 `#EXTM3U` 列表或每行一个链接，直接粘贴导入
- **从 .txt 文件导入**：选择手机里的 TXT 文件

支持 `#EXTINF:-1,电台名` + 地址的标准 M3U 格式，也支持「名称,地址」和纯链接每行一条。重复地址自动跳过，仅保存在本机。

## 内置应急数据

预置快照来自 cooltv 数据，5 条央广兜底硬编码在 `stations.js`。重新生成：

```bash
python tools/make_stations_v20.py
```

## 开发

纯静态文件，无构建步骤。本地预览：

```bash
python -m http.server 8765
```

重新打包 APK：

```bash
bash tools/build-apk.sh
```

冒烟测试（需先启动本地服务器 + Chrome 调试端口 9223）：

```bash
node tools/smoke-v20.js
```
