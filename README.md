# 爱华电台 · 简单版

一个**手机优先**的极简网络收音机 App。内置 259 个音乐台 + 46 个国家台，打开即听；可以装到手机主屏幕，也可以直接安装 Android APK。无需后端、无需构建、无需申请 API Key。

> **v1.3.1 更新**：设置页「关于」区新增作者署名「作者：爱华 QQ 498825173」。
>
> **v1.3.0 更新**：电台页顶部新增「音乐台 / 国家台」分类切换；国家台来自 cooltv.top，含音乐之声、经典音乐广播、中国之声、经济之声、环球资讯、华语环球、中国交通及各 CCTV 伴音；批量探测后删除 7 个失效音乐台。
>
> **v1.2.0 更新**：改为简单版 —— 去掉在线电台库、国家/省份分类和搜索，首页只保留内置音乐台；设置里只有「从剪贴板导入」和「从 .txt 文件导入」两种方式；底部导航精简为「电台 / 收藏 / 设置」三页。

## 下载 Android APK

**推荐：GitHub Releases**

打开 <https://github.com/aihua369/GlobalRadio/releases/tag/v1.3.1>，在 **Assets** 区点 `GlobalRadio-v1.3.1.apk`。直链：

<https://github.com/aihua369/GlobalRadio/releases/download/v1.3.1/GlobalRadio-v1.3.1.apk>

**备用：GitHub Pages 下载页**

手机浏览器打开 <https://aihua369.github.io/GlobalRadio/download.html> 点按钮下载；也可以直接访问 <https://aihua369.github.io/GlobalRadio/apk/GlobalRadio-v1.3.1.apk>。

- 已通过 v2/v3 签名校验，Android 7.0（API 24）及以上可直接安装
- 首次安装请在系统提示里允许「安装未知来源应用」
- 自签名包（非应用商店分发），系统提示「未知开发者」选继续即可
- 从旧版覆盖安装即可升级，包名 `com.aihua369.globalradio` 未变

## 导入订阅源

设置页点「导入」，两种方式：

- **从剪贴板导入**：复制 `#EXTM3U` 列表或每行一个链接，直接粘贴导入
- **从 .txt 文件导入**：选择手机里的 TXT 文件

支持 `#EXTINF:-1,电台名` + 地址的标准 M3U 格式，也支持「名称,地址」和纯链接每行一条。重复地址自动跳过，仅保存在本机。

## 内置电台数据

内置列表来自 `tools/stations-source.m3u`。修改后运行：

```bash
python tools/make_stations.py
```

重新生成 `stations.js` 即可。

## 开发

纯静态文件，无构建步骤。本地预览：

```bash
python -m http.server 8765
```

重新打包 APK：

```bash
bash tools/build-apk.sh
```
