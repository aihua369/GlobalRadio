/* 爱华电台 · 内置订阅源（v3.7.0）
 *
 * 来源：worldradio.json（世界之声·全球电台订阅，schemaVersion 1，updated 2026-12-12）。
 * 原文件是"订阅源配置"而非电台清单：6 个远端目录 + 1 个种子电台（中国之声，已在
 * 内置目录中，故不重复收录）。
 *
 * 这份表随 App 一起发布（PWA 走 Service Worker 缓存，APK 打在 assets 里），
 * 首次运行时由 seedBuiltinSources() 写入 localStorage 的订阅源列表，之后与用户
 * 手动添加的源完全同等对待：可停用、可删除，也会参与并发加载与解析。
 *
 * 默认启用 2 个（verified-global、radiobrowser-china）：实测其余 4 个是同一批
 * 接口的不同国家切片，同时拉取的收益很小。全部 6 个都可在此处改 enabled。
 *
 * 注意：这些是第三方目录，是否可达取决于本地网络。2026-12-12 在本机实测
 * raw.githubusercontent.com 与 de1.api.radio-browser.info 均连接失败（超时），
 * 因此默认配置保留了它们但不会阻塞启动——单个源失败只标记自己。
 */
window.AIHUA_SOURCES = [
  {
    id: 'verified-global',
    name: '全球已验证目录',
    url: 'https://raw.githubusercontent.com/eyalev/verified-radio-streams/main/stations/all.json',
    enabled: true,
    note: 'CC0-1.0 目录；字段 stream / codec / bitrate'
  },
  {
    id: 'radiobrowser-china',
    name: 'Radio Browser 中国',
    url: 'https://de1.api.radio-browser.info/json/stations/bycountrycodeexact/CN?hidebroken=true&limit=1000&order=votes&reverse=true',
    enabled: true,
    note: '按票数排序的前 1000 个中国电台'
  },
  {
    id: 'radiobrowser-us',
    name: 'Radio Browser 美国',
    url: 'https://de1.api.radio-browser.info/json/stations/bycountrycodeexact/US?hidebroken=true&limit=1000&order=votes&reverse=true',
    enabled: false,
    note: '默认关闭，需要时在设置里启用'
  },
  {
    id: 'radiobrowser-gb',
    name: 'Radio Browser 英国',
    url: 'https://de1.api.radio-browser.info/json/stations/bycountrycodeexact/GB?hidebroken=true&limit=1000&order=votes&reverse=true',
    enabled: false,
    note: '默认关闭，需要时在设置里启用'
  },
  {
    id: 'radiobrowser-jp',
    name: 'Radio Browser 日本',
    url: 'https://de1.api.radio-browser.info/json/stations/bycountrycodeexact/JP?hidebroken=true&limit=1000&order=votes&reverse=true',
    enabled: false,
    note: '默认关闭，需要时在设置里启用'
  },
  {
    id: 'radiobrowser-news',
    name: '全球新闻电台',
    url: 'https://de1.api.radio-browser.info/json/stations/search?tag=news&hidebroken=true&limit=1000&order=votes&reverse=true',
    enabled: false,
    note: '按 news 标签检索，默认关闭'
  }
];
