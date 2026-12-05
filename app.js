/* 爱华电台 v2.0 - 动态数据源: cooltv远程 + 缓存 + 兜底 + 置灰 + 刷新 */
(function () {
  'use strict';

  // Player libs are bundled locally: jsdelivr is unreliable on CN mobile
  // networks, and a missing hls.js makes every m3u8 station fail to play.
  const HLS_CDN = './vendor/hls.min.js';
  const DASH_CDN = './vendor/dash.all.min.js';
  const CLEAN_DIRECT = './radio_clean.json';
  const CLEAN_PROXY = './api/radio_clean.json';  // native APK 同源代理, 绕过 CORS
  // cooltv feed removed: it returns 403 and its cached data is stale.
  const FETCH_TIMEOUT = 6000;
  // v3: bumped so every phone drops the stale cache built from the dead
  // cooltv relay list (which showed old Shaanxi entries that no longer play).
  const CACHE_KEY = 'gr_station_cache_v3';
  const INVALID_KEY = 'gr_invalid_urls_v3';

  const KIND_LABEL = {
    hls: 'HLS', dash: 'DASH', playlist: '播放列表', direct: '音频流'
  };

  const $ = (sel, root) => (root || document).querySelector(sel);
  const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));

  const state = {
    tab: 'stations',
    group: '全部',
    source: 'snapshot',           // remote | cache | snapshot | fallback
    sourceTime: '',
    customs: [],
    favorites: [],
    settings: { theme: 'dark' },
    query: '',
    current: null,
    queue: [],
    queueIndex: -1,
    lineIndex: 0,                 // active fallback line for current station
    playToken: 0,                 // ignore stale error callbacks
    failing: false,
    isPlaying: false,
    hls: null,
    dash: null,
    sleepTimer: null,
    sleepTick: null,
    sleepEnd: 0,
    volume: 80,
    invalid: {},                  // url -> true
    loading: false,
    region: ''                    // detected province, shown first in groups
  };

  /* ── Small helpers ────────────────────────────────────── */

  function esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, function (ch) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
    });
  }

  function load(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw == null ? fallback : JSON.parse(raw);
    } catch (e) { return fallback; }
  }

  function save(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) { /* storage may be blocked */ }
  }

  let toastTimer = null;
  function toast(message) {
    const el = $('#toast');
    el.textContent = message;
    el.classList.add('is-visible');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.classList.remove('is-visible'); }, 2600);
  }

  function haptic() {
    try { if (navigator.vibrate) navigator.vibrate(8); } catch (e) { /* ignore */ }
  }

  function hashHue(text) {
    let h = 0;
    for (let i = 0; i < text.length; i++) h = (h * 31 + text.charCodeAt(i)) >>> 0;
    return h % 360;
  }

  function setUse(svg, id, solid) {
    if (!svg) return;
    const use = svg.querySelector('use');
    if (use) use.setAttribute('href', '#' + id);
    svg.classList.toggle('is-solid', !!solid);
  }

  function loadScript(src) {
    return new Promise(function (resolve, reject) {
      const el = document.createElement('script');
      el.src = src;
      el.onload = resolve;
      el.onerror = reject;
      document.head.appendChild(el);
    });
  }

  /* ── Native bridge (Android foreground service) ─────── */

  const nativeBridge = window.GlobalRadioNative || null;

  function reportNativeState() {
    if (!nativeBridge || typeof nativeBridge.onState !== 'function') return;
    try {
      const s = state.current;
      nativeBridge.onState(s ? s.name : '爱华电台', s ? subOf(s) : '网络电台', !!state.isPlaying);
    } catch (e) { /* bridge may be unavailable during teardown */ }
  }

  window.GlobalRadioControl = {
    play: function () { resume(); },
    pause: function () { pause(); },
    next: function () { step(1); },
    prev: function () { step(-1); },
    stop: function () { pause(); }
  };

  /* ── In-app update (APK only) ───────────────────────────
   * The native shell fetches version.json from GitHub Pages, downloads the new
   * APK, verifies its signature and hands it to the system installer. The web
   * page only drives the UI; every step reports back through
   * window.GlobalRadioUpdate(). The PWA itself updates through the service
   * worker, so this block stays dormant in a browser. */

  const APP_VERSION = '3.1.0';
  const SKIP_UPDATE_KEY = 'gr_skip_update';
  const nativeUpdate = !!(nativeBridge && typeof nativeBridge.checkUpdate === 'function');
  const updateState = { info: null, phase: 'idle', busy: false, auto: false };

  function fmtSize(bytes) {
    const n = Number(bytes) || 0;
    if (n <= 0) return '';
    if (n >= 1048576) return (n / 1048576).toFixed(1) + ' MB';
    return Math.max(1, Math.round(n / 1024)) + ' KB';
  }

  function setUpdateHint(text, isNew) {
    const el = $('#update-hint');
    if (!el) return;
    el.textContent = text;
    el.classList.toggle('is-new', !!isNew);
  }

  function showUpdateSheet(info) {
    updateState.info = info;
    updateState.phase = 'idle';
    $('#update-version').textContent = 'v' + (info.localVersionName || APP_VERSION) + '  →  v' + info.versionName;
    $('#update-notes').textContent = String(info.notes || '').trim();
    $('#update-progress').hidden = true;
    $('#update-bar').style.width = '0%';
    $('#update-percent').textContent = '0%';
    const size = fmtSize(info.size);
    $('#update-tip').textContent = size
      ? '安装包 ' + size + '，下载完成后会自动打开系统安装界面'
      : '下载完成后会自动打开系统安装界面';
    const btn = $('#btn-update-now');
    btn.disabled = false;
    btn.textContent = '立即更新';
    const sheet = $('#update-sheet');
    sheet.classList.add('is-open');
    sheet.setAttribute('aria-hidden', 'false');
  }

  function closeUpdateSheet() {
    const sheet = $('#update-sheet');
    sheet.classList.remove('is-open');
    sheet.setAttribute('aria-hidden', 'true');
  }

  function checkUpdate(quiet) {
    if (!nativeUpdate) {
      toast('网页版无需更新，App 内可一键升级');
      return;
    }
    if (updateState.busy || updateState.phase === 'downloading') return;
    updateState.busy = true;
    updateState.auto = !!quiet;
    if (!quiet) setUpdateHint('正在检查…', false);
    // Never leave the button stuck on "checking" if the native side stays silent.
    clearTimeout(updateState.timer);
    updateState.timer = setTimeout(function () { updateState.busy = false; }, 15000);
    try { nativeBridge.checkUpdate(); }
    catch (e) {
      updateState.busy = false;
      toast('检查更新失败，请稍后再试');
    }
  }

  function startDownload() {
    const info = updateState.info;
    if (!info || !info.apkUrl) { toast('更新信息不完整，请稍后再试'); return; }
    updateState.phase = 'downloading';
    const btn = $('#btn-update-now');
    btn.disabled = true;
    btn.textContent = '下载中…';
    $('#update-progress').hidden = false;
    $('#update-bar').style.width = '0%';
    $('#update-percent').textContent = '0%';
    $('#update-tip').textContent = '正在下载安装包，请保持网络连接';
    try { nativeBridge.downloadUpdate(info.apkUrl, info.versionName); }
    catch (e) {
      updateState.phase = 'idle';
      btn.disabled = false;
      btn.textContent = '重试';
      toast('下载失败，请稍后再试');
    }
  }

  window.GlobalRadioUpdate = function (payload) {
    if (!payload || !payload.event) return;
    switch (payload.event) {
      case 'check': {
        updateState.busy = false;
        clearTimeout(updateState.timer);
        if (!payload.ok) {
          setUpdateHint('检查失败，点此重试', false);
          if (!updateState.auto) toast('检查更新失败，请检查网络');
          return;
        }
        if (!payload.hasUpdate) {
          setUpdateHint('已是最新版本 v' + (payload.localVersionName || APP_VERSION), false);
          if (!updateState.auto) toast('已是最新版本');
          return;
        }
        setUpdateHint('有新版本 v' + payload.versionName + ' 可升级', true);
        // A version the user already postponed stays quiet on launch so the
        // sheet does not pop up on every single start.
        if (updateState.auto && load(SKIP_UPDATE_KEY, '') === payload.versionName) return;
        showUpdateSheet(payload);
        break;
      }
      case 'progress': {
        $('#update-progress').hidden = false;
        const pct = Number(payload.percent);
        if (payload.total > 0 && pct >= 0) {
          $('#update-bar').style.width = pct + '%';
          $('#update-percent').textContent = pct + '%';
        } else {
          $('#update-percent').textContent = fmtSize(payload.received);
        }
        break;
      }
      case 'done': {
        const btn = $('#btn-update-now');
        if (!payload.ok) {
          updateState.phase = 'idle';
          btn.disabled = false;
          btn.textContent = '重试';
          const err = String(payload.error || '');
          let reason = '下载失败，请稍后再试';
          if (err === 'cancelled') reason = '已取消下载';
          else if (/[签名来损坏读取版本]/.test(err)) reason = err;
          $('#update-tip').textContent = reason === '下载失败，请稍后再试'
            ? '更新失败，请检查网络后重试' : reason;
          toast(reason);
          return;
        }
        updateState.phase = 'downloaded';
        $('#update-bar').style.width = '100%';
        $('#update-percent').textContent = '100%';
        $('#update-tip').textContent = '下载完成，正在打开系统安装界面…';
        btn.disabled = true;
        btn.textContent = '安装中…';
        try { nativeBridge.installUpdate(); }
        catch (e) { toast('无法调起安装程序，请到下载页手动安装'); }
        break;
      }
      case 'needPermission': {
        updateState.phase = 'needPermission';
        const btn = $('#btn-update-now');
        btn.disabled = false;
        btn.textContent = '继续安装';
        $('#update-tip').textContent = '已打开系统设置，请开启「允许安装未知应用」，然后返回本页继续安装';
        toast('请允许安装未知应用');
        break;
      }
      case 'installing': {
        // The installer is up; keep a way back in case the user cancels it.
        const btn = $('#btn-update-now');
        btn.disabled = false;
        btn.textContent = '重新安装';
        $('#update-tip').textContent = '已打开系统安装界面，点击「安装」即可完成升级';
        toast('已打开安装界面，请点击「安装」');
        break;
      }
      case 'error': {
        toast(payload.error || '更新失败，请稍后再试');
        break;
      }
    }
  };

  /* ── Stations & data source ───────────────────────────── */

  function detectKind(url) {
    const u = String(url || '').split(/[?#]/)[0];
    if (/\.m3u8$/i.test(u)) return 'hls';
    if (/\.mpd$/i.test(u)) return 'dash';
    if (/\.(m3u|pls|asx|wax|wvx)$/i.test(u)) return 'playlist';
    return 'direct';
  }

  function makeStation(name, url, custom, group, valid, extraLines) {
    const clean = String(url).trim();
    const lines = [];
    if (clean) lines.push(clean);
    (extraLines || []).forEach(function (u) {
      const v = String(u || '').trim();
      if (v && lines.indexOf(v) < 0) lines.push(v);
    });
    return {
      uuid: (custom ? 'c:' : 'b:') + clean,
      name: String(name || '未命名电台').trim().slice(0, 60),
      url: clean,
      lines: lines.slice(0, 6),
      kind: detectKind(clean),
      hls: detectKind(clean) === 'hls' ? 1 : 0,
      custom: !!custom,
      group: group || '其它',
      valid: valid !== false,
      favicon: '', tags: [], codec: '', homepage: '', bitrate: 0, votes: 0
    };
  }

  // Known stations whose primary feed is tokenised / IP-bound: put an official
  // dependency-free stream first, then keep every other feed line as fallback.
  const OFFICIAL_LINE = {
    '陕西音乐广播': 'http://radio.snrtv.com/audio/music/index.m3u8',
    '陕西经济广播': 'http://radio.snrtv.com/audio/encnomy/index.m3u8',
    '陕西交通广播': 'http://radio.snrtv.com/audio/traffic/index.m3u8',
    '陕西农村广播': 'http://radio.snrtv.com/audio/country/index.m3u8',
    '陕西新闻广播': 'http://radio.snrtv.com/audio/news/index.m3u8'
  };

  function normaliseLine(raw) {
    let u = String(raw || '').trim();
    if (!u) return '';
    if (u.charAt(0) === '/') u = 'https://cooltv.top' + u;
    if (!/^https?:\/\//i.test(u)) return '';
    // Direct MP3/AAC live feeds are played through <audio src> natively, and
    // the APK proxy streams them with no read timeout. Keep them so stations
    // that only exist as a direct stream still work.
    const base = u.split(/[?#]/)[0].toLowerCase();
    if (!/\.(m3u8|mpd|m3u|pls|asx|mp3|aac|m4a|ogg|flac)$/.test(base) && !/kbs-stream/i.test(base)) return '';
    return u;
  }

  // Turn one cooltv `stream_url` field into up to six ordered fallback lines.
  // Official lines first, then plain absolute URLs, then the cooltv relay, and
  // finally the tokenised satellitepull URLs that often break on mobile data.
  function collectLines(raw, name) {
    const parts = String(raw || '').split(';');
    const lines = [];
    const push = function (u) {
      const v = normaliseLine(u);
      if (v && lines.indexOf(v) < 0 && lines.length < 6) lines.push(v);
    };
    if (OFFICIAL_LINE[name]) push(OFFICIAL_LINE[name]);
    parts.forEach(function (p) {
      const u = normaliseLine(p);
      if (u && !/satellitepull\.cnr\.cn/i.test(u) && !/\/api\/stream\/s\//i.test(u)) push(u);
    });
    parts.forEach(function (p) { if (/\/api\/stream\/s\//i.test(normaliseLine(p))) push(p); });
    parts.forEach(function (p) { if (/satellitepull\.cnr\.cn/i.test(normaliseLine(p))) push(p); });
    return lines;
  }

  function stationFromItem(item) {
    const lines = collectLines(item.url || '', item.name);
    if (!lines.length) return makeStation(item.name, item.url, false, item.group, item.valid);
    return makeStation(item.name, lines[0], false, item.group, item.valid, lines.slice(1));
  }

  // Direct MP3/AAC feeds ("音频流") fail to play on phones and are no longer
  // shipped in any data source. Drop them from cached/legacy lists too so the
  // app only ever shows HLS/DASH/playlist stations.
  function playableLines(s) {
    if (!s) return s;
    const lines = (s.lines || [s.url]).filter(function (u) {
      const base = String(u || '').split(/[?#]/)[0].toLowerCase();
      return /\.(m3u8|mpd|m3u|pls|asx)$/.test(base) || /kbs-stream/i.test(base);
    });
    if (!lines.length) return null;
    s.lines = lines;
    s.url = lines[0];
    s.kind = detectKind(s.url);
    s.hls = s.kind === 'hls' ? 1 : 0;
    return s;
  }

  const FALLBACK = (window.AIHUA_FALLBACK || []).map(stationFromItem).map(playableLines).filter(Boolean);
  const SNAPSHOT = (window.AIHUA_STATIONS || []).map(stationFromItem).map(playableLines).filter(Boolean);

  let BUILTIN = SNAPSHOT.slice();

  function allStations() {
    return BUILTIN.filter(function (s) { return state.group === '全部' || s.group === state.group; })
      .concat(state.customs);
  }

  function subOf(s) {
    if (s.custom) return '我的订阅';
    if (!s.valid) return '暂时无法播放';
    if (state.group === '全部' && s.group) return s.group;
    return KIND_LABEL[s.kind] || '网络电台';
  }

  /* Parse cooltv JSON. Keep up to six ordered fallback lines per station. */
  function parseCooltv(json) {
    if (!json || typeof json !== 'object' || !Array.isArray(json.data)) {
      throw new Error('数据格式不对');
    }
    const out = [];
    const seen = {};
    json.data.forEach(function (item) {
      try {
        if (!item || typeof item !== 'object') return;
        const name = String(item.name || '').trim();
        const raw = String(item.stream_url || '');
        if (!name || !raw) return;
        const lines = collectLines(raw, name);
        if (!lines.length || seen[lines[0]]) return;
        seen[lines[0]] = true;
        const group = String(item.location || '').trim() || '其它';
        out.push(makeStation(name, lines[0], false, group, true, lines.slice(1)));
      } catch (e) { /* skip single bad entry */ }
    });
    if (!out.length) throw new Error('没有可用电台');
    return out;
  }

  /* Parse the cleaned list produced by tools/clean_stations.py. */
  function parseClean(json) {
    const arr = Array.isArray(json) ? json
      : (json && Array.isArray(json.stations) ? json.stations : null);
    if (!arr) throw new Error('数据格式不对');
    const out = [];
    const seen = {};
    arr.forEach(function (item) {
      try {
        if (!item || typeof item !== 'object') return;
        const name = String(item.name || '').trim();
        if (!name) return;
        const raw = Array.isArray(item.urls) ? item.urls : [item.url];
        const lines = [];
        raw.forEach(function (u) {
          const v = normaliseLine(u);
          if (v && lines.indexOf(v) < 0 && lines.length < 6) lines.push(v);
        });
        if (!lines.length || seen[lines[0]]) return;
        seen[lines[0]] = true;
        out.push(makeStation(name, lines[0], false,
          String(item.group || '').trim() || '其它', item.valid !== false, lines.slice(1)));
      } catch (e) { /* skip single bad entry */ }
    });
    if (!out.length) throw new Error('没有可用电台');
    return out;
  }

  function applyInvalid(list) {
    list.forEach(function (s) { if (state.invalid[s.url]) s.valid = false; });
    return list;
  }

  function sourceLabel() {
    const names = { clean: '清洗列表', remote: '在线列表', cache: '本地缓存', snapshot: '预置列表', fallback: '应急列表' };
    const time = state.sourceTime ? ' · ' + state.sourceTime : '';
    return '来源：' + (names[state.source] || '列表') + time + ' · 每站最多 6 条线路自动切换 · 第三方聚合，不保证所有电台稳定可用';
  }

  function renderGroups() {
    const el = $('#group-tabs');
    if (!el) return;
    const groups = ['全部'];
    // National stations always sit second; the listener's own province third.
    const preferred = ['国家台'];
    if (state.region && state.region !== '国家台') preferred.push(state.region);
    preferred.forEach(function (g) {
      const exists = BUILTIN.concat(state.customs).some(function (s) { return s.group === g; });
      if (exists && groups.indexOf(g) < 0) groups.push(g);
    });
    BUILTIN.concat(state.customs).forEach(function (s) {
      if (s.group && groups.indexOf(s.group) < 0) groups.push(s.group);
    });
    if (groups.indexOf(state.group) < 0) state.group = '全部';
    el.innerHTML = groups.map(function (g) {
      const mine = (g === state.region && g !== '国家台') ? ' is-mine' : '';
      return '<button class="group-tab' + (g === state.group ? ' is-active' : '') + mine +
        '" data-group="' + esc(g) + '" type="button">' + esc(g) + '</button>';
    }).join('');
  }

  function setLoading(on) {
    state.loading = on;
    const btn = $('#btn-refresh');
    if (btn) {
      btn.disabled = on;
      btn.classList.toggle('is-loading', on);
    }
    const note = $('#source-note');
    if (note) note.textContent = on ? '正在获取最新列表…' : sourceLabel();
  }

  async function fetchWithTimeout(url) {
    const ctrl = new AbortController();
    const timer = setTimeout(function () { ctrl.abort(); }, FETCH_TIMEOUT);
    try {
      const resp = await fetch(url, { cache: 'no-store', signal: ctrl.signal });
      if (!resp.ok) throw new Error('HTTP ' + resp.status);
      return await resp.json();
    } finally {
      clearTimeout(timer);
    }
  }

  // Detect the listener's province by IP so their local stations can be
  // surfaced near the top. Never blocks startup and never fails the app.
  const REGION_KEY = 'gr_region';
  const REGION_APIS = [
    'https://myip.ipip.net/json',
    'http://ip-api.com/json/?lang=zh-CN'
  ];

  function pickProvince(text) {
    if (!text) return '';
    const provinces = ['北京','天津','上海','重庆','河北','山西','辽宁','吉林','黑龙江','江苏','浙江','安徽',
      '福建','江西','山东','河南','湖北','湖南','广东','海南','四川','贵州','云南','陕西','甘肃','青海',
      '内蒙古','广西','西藏','宁夏','新疆','香港','澳门','台湾'];
    for (let i = 0; i < provinces.length; i++) {
      if (text.indexOf(provinces[i]) >= 0) return provinces[i];
    }
    return '';
  }

  async function detectRegion() {
    // Cached province from a previous run: use it immediately, refresh quietly.
    const cached = load(REGION_KEY, '');
    if (cached && typeof cached === 'string' && cached.length <= 12) {
      state.region = cached;
      renderGroups();
    }
    for (let i = 0; i < REGION_APIS.length; i++) {
      try {
        const ctrl = new AbortController();
        const timer = setTimeout(function () { ctrl.abort(); }, 5000);
        const resp = await fetch(REGION_APIS[i], { cache: 'no-store', signal: ctrl.signal });
        clearTimeout(timer);
        if (!resp.ok) continue;
        const data = await resp.json();
        let province = '';
        // ipip.net: { data: { location: ["中国","陕西","商洛","","移动"] } }
        if (data && data.data && Array.isArray(data.data.location)) {
          province = pickProvince(data.data.location.join(' '));
        }
        // ip-api.com: { regionName: "陕西", country: "中国" }
        if (!province && data && data.country === '中国') {
          province = pickProvince(data.regionName || '');
        }
        if (province) {
          state.region = province;
          save(REGION_KEY, province);
          renderGroups();
          return;
        }
      } catch (e) { /* offline / blocked: keep default ordering */ }
    }
  }

  /* Priority: remote -> localStorage cache -> snapshot -> 5 CNR fallback */
  async function loadStations(manual) {
    if (state.loading) return;
    if (manual) { state.invalid = {}; save(INVALID_KEY, state.invalid); }
    setLoading(true);
    let loaded = false;

    // 1) cleaned list produced by the daily GitHub Actions job
    const cleanUrls = nativeBridge ? [CLEAN_PROXY, CLEAN_DIRECT] : [CLEAN_DIRECT];
    for (let i = 0; i < cleanUrls.length; i++) {
      try {
        const json = await fetchWithTimeout(cleanUrls[i]);
        const list = parseClean(json);
        BUILTIN = applyInvalid(list);
        state.source = 'clean';
        state.sourceTime = json.update_time ? String(json.update_time).slice(5, 16) : '';
        save(CACHE_KEY, { time: state.sourceTime, stations: list.map(function (s) {
          return { name: s.name, url: s.url, group: s.group, lines: s.lines };
        }) });
        loaded = true;
        if (manual) toast('列表已更新 · ' + list.length + ' 个电台');
        break;
      } catch (e) { /* try next / fall through */ }
    }

    // 2) The old cooltv feed is gone (HTTP 403) and its cached copy carries
    // stale stations that no longer play, so it is no longer used as a source.

    // 3) cached list
    if (!loaded) {
      const cached = load(CACHE_KEY, null);
      if (cached && Array.isArray(cached.stations) && cached.stations.length) {
        BUILTIN = applyInvalid(cached.stations.map(function (x) {
          const lines = Array.isArray(x.lines) && x.lines.length
            ? x.lines : collectLines(x.url || '', x.name);
          if (!lines.length) lines.push(x.url);
          return makeStation(x.name, lines[0], false, x.group, true, lines.slice(1));
        }));
        state.source = 'cache';
        state.sourceTime = cached.time || '';
        loaded = true;
        if (manual) toast('网络不可用，已显示本地缓存');
      }
    }

    // 4) preloaded snapshot
    if (!loaded && SNAPSHOT.length) {
      BUILTIN = applyInvalid(SNAPSHOT.slice());
      state.source = 'snapshot';
      state.sourceTime = '';
      loaded = true;
    }

    // 5) minimal CNR fallback
    if (!loaded) {
      BUILTIN = FALLBACK.slice();
      state.source = 'fallback';
      state.sourceTime = '';
    }

    setLoading(false);
    renderGroups();
    refreshLists();
  }

  function markInvalid(s) {
    if (!s || s.custom) return;
    if (!s.valid) return;
    s.valid = false;
    state.invalid[s.url] = true;
    save(INVALID_KEY, state.invalid);
    refreshLists();
    toast('该电台暂时无法播放');
  }

  function isFav(uuid) {
    return state.favorites.some(function (f) { return f.uuid === uuid; });
  }

  function toggleFav(s) {
    const idx = state.favorites.findIndex(function (f) { return f.uuid === s.uuid; });
    if (idx >= 0) {
      state.favorites.splice(idx, 1);
      toast('已取消收藏');
    } else {
      state.favorites.unshift(s);
      toast('已加入收藏');
    }
    save('gr_favorites', state.favorites);
    haptic();
    refreshLists();
  }

  /* ── Rendering ────────────────────────────────────────── */

  function artInner(s) {
    const hue = hashHue(s.name || 'radio');
    const bg = 'linear-gradient(140deg, hsl(' + hue + ' 42% 46%), hsl(' + ((hue + 42) % 360) + ' 40% 24%))';
    const letter = esc((s.name || '?').trim().charAt(0).toUpperCase() || '?');
    return '<span style="position:absolute;inset:0;background:' + bg + '"></span>' +
      '<span style="position:relative">' + letter + '</span>';
  }

  function stationCard(s, index, source) {
    const playing = state.current && state.current.uuid === s.uuid;
    const fav = isFav(s.uuid);
    const bad = !s.valid;
    return '<div class="station' + (playing ? ' is-playing' : '') + (bad ? ' is-invalid' : '') +
      '" data-index="' + index + '" data-source="' + source + '">' +
      '<div class="art art-sm">' + artInner(s) + '</div>' +
      '<div class="station-body">' +
        '<span class="station-name">' + esc(s.name) + '</span>' +
        '<span class="station-sub">' + esc(subOf(s)) + '</span>' +
      '</div>' +
      '<div class="station-actions">' +
        '<button class="icon-btn' + (fav ? ' is-fav' : '') + '" data-action="fav" aria-label="收藏">' +
          '<svg class="' + (fav ? 'is-solid' : '') + '"><use href="#i-heart"/></svg></button>' +
        '<button class="icon-btn" data-action="play" aria-label="播放">' +
          '<svg class="is-solid"><use href="#i-' + (bad ? 'x' : 'play') + '"/></svg></button>' +
      '</div>' +
    '</div>';
  }

  function emptyHtml(title, text) {
    return '<div class="empty"><svg><use href="#i-broadcast"/></svg><strong>' + esc(title) + '</strong><p>' + esc(text) + '</p></div>';
  }

  function renderList(el, list, source, emptyTitle, emptyText) {
    if (!list.length) { el.innerHTML = emptyHtml(emptyTitle, emptyText); return; }
    el.innerHTML = list.map(function (s, i) { return stationCard(s, i, source); }).join('');
  }

  function filteredStations() {
    const q = state.query.trim().toLowerCase();
    const list = allStations();
    return q ? list.filter(function (s) { return s.name.toLowerCase().indexOf(q) >= 0; }) : list;
  }

  function renderStations() {
    const list = filteredStations();
    $('#station-title').textContent = state.group === '全部' ? '全部电台' : state.group;
    $('#station-count').textContent = list.length + ' 个电台';
    const note = $('#source-note');
    if (note && !state.loading) note.textContent = sourceLabel();
    renderList($('#station-list'), list, 'stations', '没有找到电台', '换个关键词试试');
  }

  function renderFavorites() {
    $('#fav-count').textContent = state.favorites.length + ' 个电台';
    renderList($('#fav-list'), state.favorites, 'favorites', '还没有收藏', '点电台右边的爱心就能收藏');
  }

  function refreshLists() {
    renderStations();
    renderFavorites();
    renderCurrent();
  }

  function listFor(source) {
    if (source === 'stations') return filteredStations();
    if (source === 'favorites') return state.favorites;
    return [];
  }

  /* ── TXT subscription import ─────────────────────────── */

  function customValid(url) {
    return /^(https?:\/\/)/i.test(url) && !/[\s<>"']/.test(url);
  }

  function hostOf(url) {
    try {
      return new URL(url).hostname.replace(/^www\./, '').slice(0, 40) || '导入电台';
    } catch (e) { return '导入电台'; }
  }

  function parseSubscriptionText(text) {
    const lines = String(text || '').split(/\r?\n/);
    const out = [];
    let pendingName = '';
    const commit = function (name, url) {
      url = String(url || '').trim();
      if (!customValid(url)) return;
      out.push({ name: String(name || '').trim() || hostOf(url), url: url });
    };
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i].trim();
      if (!line) continue;
      if (/^#EXTINF:/i.test(line)) {
        pendingName = line.replace(/^#EXTINF:[^,]*,?/i, '').trim();
        continue;
      }
      if (line.charAt(0) === '#') continue;
      let m = line.match(/^(.+?)\s*[,;|]\s*(https?:\/\/\S+)$/i);
      if (m) { commit(m[1], m[2]); pendingName = ''; continue; }
      m = line.match(/^(.+?)\s+(https?:\/\/\S+)$/i);
      if (m) { commit(m[1], m[2]); pendingName = ''; continue; }
      if (/^https?:\/\//i.test(line)) { commit(pendingName || '', line); pendingName = ''; continue; }
      pendingName = '';
    }
    return out;
  }

  function importText(text) {
    const entries = parseSubscriptionText(text);
    if (!entries.length) { toast('文件里没有找到有效的直播地址'); return; }
    let added = 0, skipped = 0;
    const existing = {};
    allStations().forEach(function (s) { existing[s.url] = true; });
    entries.forEach(function (entry) {
      if (existing[entry.url]) { skipped++; return; }
      existing[entry.url] = true;
      state.customs.unshift(makeStation(entry.name, entry.url, true, '我的订阅'));
      added++;
    });
    if (added) {
      save('gr_customs', state.customs);
      renderCustoms();
      renderGroups();
      refreshLists();
      haptic();
    }
    toast('导入完成：新增 ' + added + ' 个' + (skipped ? '，跳过重复 ' + skipped + ' 个' : ''));
  }

  async function importSubscriptions(file) {
    if (!file) return;
    let text;
    try { text = await file.text(); }
    catch (e) { toast('读取文件失败，请重试'); return; }
    importText(text);
  }

  async function importFromClipboard() {
    try {
      const text = await navigator.clipboard.readText();
      if (!text || !text.trim()) { toast('剪贴板是空的'); return; }
      importText(text);
    } catch (e) {
      toast('无法读取剪贴板，请用 TXT 文件导入');
    }
  }

  function removeCustom(uuid) {
    state.customs = state.customs.filter(function (c) { return c.uuid !== uuid; });
    state.favorites = state.favorites.filter(function (f) { return f.uuid !== uuid; });
    save('gr_customs', state.customs);
    save('gr_favorites', state.favorites);
    renderCustoms();
    renderGroups();
    refreshLists();
    toast('已删除该直播源');
  }

  function renderCustoms() {
    const el = $('#custom-list');
    if (!el) return;
    if (!state.customs.length) {
      el.innerHTML = '<p class="setting-hint">还没有导入。点上面的按钮选择一个 TXT 文件即可。</p>';
      return;
    }
    el.innerHTML = state.customs.map(function (c) {
      return '<div class="custom-item">' +
        '<div class="custom-info"><strong>' + esc(c.name) +
          ' <span class="kind-tag">' + esc(KIND_LABEL[c.kind] || '音频流') + '</span></strong><small>' + esc(c.url) + '</small></div>' +
        '<button class="icon-btn" data-remove="' + esc(c.uuid) + '" type="button" aria-label="删除">' +
          '<svg><use href="#i-x"/></svg></button>' +
      '</div>';
    }).join('');
  }

  /* ── Player ───────────────────────────────────────────── */

  function stopHls() {
    if (state.hls) {
      try { state.hls.destroy(); } catch (e) { /* ignore */ }
      state.hls = null;
    }
    if (state.dash) {
      try { state.dash.reset(); } catch (e) { /* ignore */ }
      state.dash = null;
    }
  }

  async function attachHls(url, audio, onFatal) {
    if (audio.canPlayType('application/vnd.apple.mpegurl')) {
      audio.src = url;
      return;
    }
    if (!window.Hls) await loadScript(HLS_CDN);
    if (window.Hls && window.Hls.isSupported()) {
      state.hls = new window.Hls({ enableWorker: true });
      state.hls.loadSource(url);
      state.hls.attachMedia(audio);
      state.hls.on(window.Hls.Events.ERROR, function (_evt, data) {
        if (data && data.fatal) {
          setBuffer('这个直播流暂时无法播放', true);
          if (typeof onFatal === 'function') onFatal(new Error('HLS 直播流中断'));
        }
      });
    } else {
      audio.src = url;
    }
  }

  async function attachDash(url, audio) {
    if (!window.dashjs) await loadScript(DASH_CDN);
    if (window.dashjs && window.dashjs.MediaPlayer) {
      state.dash = window.dashjs.MediaPlayer().create();
      state.dash.updateSettings({ streaming: { abr: { autoSwitchBitrate: { audio: false } } } });
      state.dash.initialize(audio, url, false);
    } else {
      audio.src = url;
    }
  }

  function setBuffer(text, isError) {
    const el = $('#buffer-state');
    if (!el) return;
    el.textContent = text;
    el.classList.toggle('is-error', !!isError);
  }

  function renderCurrent() {
    const s = state.current;
    const mini = $('#mini-player');
    if (!s) { mini.hidden = true; return; }
    mini.hidden = false;
    $('#mini-art').innerHTML = artInner(s);
    $('#sheet-art').innerHTML = artInner(s);
    $('#mini-title').textContent = s.name;
    $('#mini-sub').textContent = subOf(s);
    $('#sheet-title').textContent = s.name;
    $('#sheet-sub').textContent = subOf(s);
    const fav = isFav(s.uuid);
    $('#mini-fav').classList.toggle('is-fav', fav);
    $('#mini-fav svg').classList.toggle('is-solid', fav);
    $('#sheet-fav').classList.toggle('is-on', fav);
    $('#sheet-fav svg').classList.toggle('is-solid', fav);
  }

  function renderPlayState() {
    const playing = state.isPlaying;
    setUse($('#btn-play svg'), playing ? 'i-pause' : 'i-play', !playing);
    setUse($('#mini-toggle svg'), playing ? 'i-pause' : 'i-play', !playing);
    $('#player-sheet').classList.toggle('is-playing', playing);
    if (navigator.mediaSession) {
      try { navigator.mediaSession.playbackState = playing ? 'playing' : 'paused'; } catch (e) { /* ignore */ }
    }
    reportNativeState();
  }

  function updateMediaSession(s) {
    if (!('mediaSession' in navigator) || typeof MediaMetadata === 'undefined') return;
    try {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: s.name,
        artist: subOf(s),
        album: '爱华电台',
        artwork: [{
          src: new URL('./icons/icon-512.png', location.href).href,
          sizes: '512x512',
          type: 'image/png'
        }]
      });
    } catch (e) { /* ignore */ }
  }

  function setupMediaSessionHandlers() {
    if (!('mediaSession' in navigator)) return;
    const actions = {
      play: function () { resume(); },
      pause: function () { pause(); },
      previoustrack: function () { step(-1); },
      nexttrack: function () { step(1); }
    };
    Object.keys(actions).forEach(function (name) {
      try { navigator.mediaSession.setActionHandler(name, actions[name]); } catch (e) { /* unsupported */ }
    });
  }

  async function resolvePlaylist(playlistUrl) {
    let resp;
    try { resp = await fetch(playlistUrl, { cache: 'no-store' }); }
    catch (e) { throw new Error('无法读取播放列表（网络或跨域限制）'); }
    if (!resp.ok) throw new Error('播放列表读取失败（HTTP ' + resp.status + '）');
    const text = await resp.text();
    let found = '';
    if (/\.pls(\?|$)/i.test(playlistUrl) || /^\[playlist\]/im.test(text)) {
      const m = text.match(/^\s*File\s*\d*\s*=\s*(.+)$/im);
      if (m) found = m[1].trim();
    } else if (/\.(asx|wax|wvx)(\?|$)/i.test(playlistUrl) || /<asx/i.test(text)) {
      const m = text.match(/<location>\s*([^<\s]+)\s*<\/location>/i) ||
                text.match(/<ref[^>]*\bhref\s*=\s*["']([^"']+)["']/i);
      if (m) found = m[1].trim();
    } else {
      const lines = text.split(/\r?\n/);
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i].trim();
        if (line && line.charAt(0) !== '#') { found = line; break; }
      }
    }
    if (!found) throw new Error('播放列表里没有可用的流地址');
    try { found = new URL(found, playlistUrl).href; } catch (e) { /* keep as-is */ }
    return found;
  }

  function linesOf(s) {
    if (!s) return [];
    if (Array.isArray(s.lines) && s.lines.length) return s.lines;
    return s.url ? [s.url] : [];
  }

  // A line may fail through the HLS callback, the audio error event or a
  // rejected play() promise. The token makes sure only the active attempt wins.
  function failCurrentLine(token) {
    if (token !== state.playToken || state.failing) return;
    const s = state.current;
    if (!s) return;
    state.failing = true;
    state.isPlaying = false;
    renderPlayState();
    const lines = linesOf(s);
    const next = state.lineIndex + 1;
    if (next < lines.length) {
      setBuffer('线路 ' + (state.lineIndex + 1) + '/' + lines.length + ' 失败，正在切换…', true);
      setTimeout(function () {
        state.failing = false;
        if (state.current === s && token === state.playToken) {
          playStation(s, state.queue, state.queueIndex, next);
        }
      }, 400);
    } else {
      setBuffer(lines.length > 1
        ? ('全部 ' + lines.length + ' 条线路都无法播放') : '这个直播流打不开', true);
      toast('这个电台暂时播不了，换个台试试');
      markInvalid(s);
      state.failing = false;
    }
  }

  async function playStation(s, list, index, lineIndex) {
    const lines = linesOf(s);
    if (!lines.length) { toast('这个电台没有可用的直播地址'); return; }
    if (!s.valid) { toast('该电台暂时无法播放，换个台试试'); return; }
    state.queue = (list && list.length) ? list : [s];
    state.queueIndex = index >= 0 ? index : 0;
    state.current = s;
    state.lineIndex = typeof lineIndex === 'number' ? lineIndex : 0;
    if (state.lineIndex >= lines.length) state.lineIndex = 0;
    state.playToken += 1;
    state.failing = false;
    const token = state.playToken;
    renderCurrent();
    updateMediaSession(s);
    refreshLists();
    reportNativeState();
    haptic();

    const audio = $('#audio');
    stopHls();
    audio.pause();
    audio.removeAttribute('src');
    try { audio.load(); } catch (e) { /* ignore */ }
    setBuffer(lines.length > 1
      ? ('正在连接直播流 · 线路 ' + (state.lineIndex + 1) + '/' + lines.length)
      : '正在连接直播流…');

    try {
      let streamUrl = lines[state.lineIndex];
      let kind = detectKind(streamUrl);
      if (kind === 'playlist') {
        setBuffer('正在解析播放列表…');
        streamUrl = await resolvePlaylist(streamUrl);
        kind = detectKind(streamUrl);
      }
      if (kind === 'hls') await attachHls(streamUrl, audio, function () { failCurrentLine(token); });
      else if (kind === 'dash') await attachDash(streamUrl, audio);
      else audio.src = streamUrl;
      audio.volume = state.volume / 100;
      await audio.play();
    } catch (e) {
      if (token !== state.playToken) return;
      if (e && (e.name === 'NotAllowedError' || e.name === 'SecurityError')) {
        setBuffer('点一下播放按钮再试', true);
        return;
      }
      const msg = (e && e.message) ? e.message : '';
      setBuffer(msg ? ('无法播放：' + msg) : '无法播放：流地址失效或被浏览器拦截', true);
      failCurrentLine(token);
    }
  }

  function pause() { $('#audio').pause(); }

  function resume() {
    const audio = $('#audio');
    if (!state.current) { toast('先选一个电台吧'); return; }
    if (!audio.src && !state.hls) { playStation(state.current, state.queue, state.queueIndex); return; }
    audio.play().catch(function () { toast('播放被拦截，再点一次试试'); });
  }

  function togglePlay() { state.isPlaying ? pause() : resume(); }

  function step(delta) {
    const q = state.queue;
    if (!q.length) { toast('当前没有播放列表'); return; }
    const i = (state.queueIndex + delta + q.length) % q.length;
    playStation(q[i], q, i);
  }

  function openSheet(open) {
    $('#player-sheet').classList.toggle('is-open', open);
    $('#player-sheet').setAttribute('aria-hidden', open ? 'false' : 'true');
  }

  /* ── Sleep timer ──────────────────────────────────────── */

  function updateTimerLabel() {
    const label = $('#timer-label');
    if (!state.sleepEnd) { label.textContent = '定时'; return; }
    label.textContent = Math.max(0, Math.ceil((state.sleepEnd - Date.now()) / 60000)) + ' 分钟';
  }

  function setSleep(minutes) {
    clearTimeout(state.sleepTimer);
    clearInterval(state.sleepTick);
    state.sleepEnd = minutes ? Date.now() + minutes * 60000 : 0;
    $$('#timer-menu button').forEach(function (b) {
      b.classList.toggle('is-selected', Number(b.dataset.minutes) === minutes);
    });
    if (minutes) {
      state.sleepTick = setInterval(updateTimerLabel, 15000);
      state.sleepTimer = setTimeout(function () {
        pause();
        state.sleepEnd = 0;
        clearInterval(state.sleepTick);
        updateTimerLabel();
        toast('睡眠时间到，已停止播放');
      }, minutes * 60000);
      toast(minutes + ' 分钟后自动停止');
    } else {
      toast('已关闭睡眠定时');
    }
    updateTimerLabel();
  }

  /* ── Views & settings ─────────────────────────────────── */

  function switchTab(tab) {
    const allowed = ['stations', 'favorites', 'settings'];
    state.tab = allowed.indexOf(tab) >= 0 ? tab : 'stations';
    $$('.view').forEach(function (v) { v.classList.toggle('is-active', v.id === 'view-' + state.tab); });
    $$('.tab').forEach(function (b) { b.classList.toggle('is-active', b.dataset.tab === state.tab); });
    $('#main-scroll').scrollTop = 0;
    if (state.tab === 'favorites') renderFavorites();
  }

  function applyTheme() {
    const light = state.settings.theme === 'light';
    document.documentElement.dataset.theme = light ? 'light' : 'dark';
    const meta = $('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', light ? '#f3f6fc' : '#0b1018');
    $$('#set-theme button').forEach(function (b) {
      b.classList.toggle('is-selected', b.dataset.theme === state.settings.theme);
    });
  }

  function bindList(el, source) {
    el.addEventListener('click', function (event) {
      const card = event.target.closest('.station');
      if (!card) return;
      const list = listFor(source);
      const s = list[Number(card.dataset.index)];
      if (!s) return;
      if (event.target.closest('[data-action="fav"]')) { event.stopPropagation(); toggleFav(s); return; }
      playStation(s, list, Number(card.dataset.index));
    });
  }

  function bindEvents() {
    $('#tab-bar').addEventListener('click', function (e) {
      const btn = e.target.closest('.tab');
      if (btn) switchTab(btn.dataset.tab);
    });
    $('#btn-settings').addEventListener('click', function () { switchTab('settings'); });

    $('#group-tabs').addEventListener('click', function (e) {
      const btn = e.target.closest('.group-tab');
      if (!btn) return;
      $$('#group-tabs .group-tab').forEach(function (b) { b.classList.toggle('is-active', b === btn); });
      state.group = btn.dataset.group;
      state.query = '';
      const search = $('#station-search');
      search.value = '';
      $('#btn-search-clear').hidden = true;
      $('#main-scroll').scrollTop = 0;
      renderStations();
    });

    $('#btn-refresh').addEventListener('click', function () { loadStations(true); });

    const search = $('#station-search');
    search.addEventListener('input', function () {
      state.query = this.value;
      $('#btn-search-clear').hidden = !this.value;
      renderStations();
    });
    $('#btn-search-clear').addEventListener('click', function () {
      search.value = '';
      state.query = '';
      this.hidden = true;
      renderStations();
    });

    bindList($('#station-list'), 'stations');
    bindList($('#fav-list'), 'favorites');

    $('#mini-open').addEventListener('click', function () { openSheet(true); });
    $('#sheet-close').addEventListener('click', function () { openSheet(false); });
    $('#mini-toggle').addEventListener('click', togglePlay);
    $('#btn-play').addEventListener('click', togglePlay);
    $('#btn-prev').addEventListener('click', function () { step(-1); });
    $('#btn-next').addEventListener('click', function () { step(1); });
    $('#mini-fav').addEventListener('click', function () { if (state.current) toggleFav(state.current); });
    $('#sheet-fav').addEventListener('click', function () { if (state.current) toggleFav(state.current); });

    $('#volume').addEventListener('input', function () {
      state.volume = Number(this.value);
      $('#audio').volume = state.volume / 100;
      save('gr_volume', state.volume);
    });

    $('#sheet-timer').addEventListener('click', function () {
      $('#timer-menu').hidden = !$('#timer-menu').hidden;
    });
    $('#timer-menu').addEventListener('click', function (e) {
      const btn = e.target.closest('[data-minutes]');
      if (!btn) return;
      setSleep(Number(btn.dataset.minutes));
      $('#timer-menu').hidden = true;
    });

    $('#set-theme').addEventListener('click', function (e) {
      const btn = e.target.closest('[data-theme]');
      if (!btn) return;
      state.settings.theme = btn.dataset.theme;
      save('gr_settings', state.settings);
      applyTheme();
    });

    const fileInput = $('#custom-file');
    const importSheet = $('#import-sheet');
    $('#btn-import').addEventListener('click', function () { importSheet.classList.add('is-open'); });
    $('#btn-import-close').addEventListener('click', function () { importSheet.classList.remove('is-open'); });
    importSheet.addEventListener('click', function (e) {
      if (e.target === importSheet) { importSheet.classList.remove('is-open'); return; }
      if (e.target.closest('#btn-import-clipboard')) {
        importSheet.classList.remove('is-open');
        importFromClipboard();
      }
      if (e.target.closest('#btn-import-file')) {
        importSheet.classList.remove('is-open');
        fileInput.click();
      }
    });
    fileInput.addEventListener('change', function () {
      const f = fileInput.files && fileInput.files[0];
      if (f) importSubscriptions(f);
      fileInput.value = '';
    });

    // Feedback: WeChat QR is the primary channel, email is the fallback.
    const FEEDBACK_EMAIL = 'manbig1981@foxmail.com';
    const messageSheet = $('#message-sheet');
    const openMessage = function () { messageSheet.classList.add('is-open'); };
    const closeMessage = function () { messageSheet.classList.remove('is-open'); };
    $('#btn-message').addEventListener('click', openMessage);
    $('#btn-message-close').addEventListener('click', closeMessage);
    $('#btn-message-close-bottom').addEventListener('click', closeMessage);
    messageSheet.addEventListener('click', function (e) {
      if (e.target === messageSheet) closeMessage();
    });
    $('#btn-copy-email').addEventListener('click', function () {
      if (nativeBridge && typeof nativeBridge.copyText === 'function') {
        try { nativeBridge.copyText(FEEDBACK_EMAIL); toast('邮箱已复制'); return; }
        catch (e) { /* fall through to web clipboard */ }
      }
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(FEEDBACK_EMAIL)
          .then(function () { toast('邮箱已复制'); })
          .catch(function () { toast('请长按邮箱地址复制'); });
      } else {
        toast('请长按邮箱地址复制');
      }
    });
    $('#custom-list').addEventListener('click', function (e) {
      const btn = e.target.closest('[data-remove]');
      if (btn) removeCustom(btn.dataset.remove);
    });

    // In-app update: check -> download -> system installer.
    $('#btn-check-update').addEventListener('click', function () { checkUpdate(false); });
    $('#btn-update-now').addEventListener('click', function () {
      if (!nativeUpdate) return;
      if (updateState.phase === 'downloaded' || updateState.phase === 'needPermission') {
        try { nativeBridge.installUpdate(); } catch (e) { toast('无法调起安装程序'); }
        return;
      }
      if (updateState.phase === 'downloading') return;
      if (!updateState.info) { checkUpdate(false); return; }
      startDownload();
    });
    $('#btn-update-later').addEventListener('click', function () {
      if (updateState.info) save(SKIP_UPDATE_KEY, updateState.info.versionName);
      closeUpdateSheet();
    });
    $('#btn-update-close').addEventListener('click', closeUpdateSheet);
    $('#update-sheet').addEventListener('click', function (e) {
      if (e.target === $('#update-sheet')) closeUpdateSheet();
    });

    const audio = $('#audio');
    audio.addEventListener('playing', function () {
      state.isPlaying = true;
      renderPlayState();
      setBuffer('正在直播 · LIVE');
    });
    audio.addEventListener('waiting', function () { setBuffer('缓冲中…'); });
    audio.addEventListener('stalled', function () { setBuffer('网络有点慢，正在重连…'); });
    audio.addEventListener('pause', function () {
      state.isPlaying = false;
      renderPlayState();
      setBuffer('已暂停');
    });
    audio.addEventListener('error', function () {
      if (!audio.src && !state.hls) return;
      failCurrentLine(state.playToken);
    });

    let touchY = null;
    const sheet = $('#player-sheet');
    sheet.addEventListener('touchstart', function (e) { touchY = e.touches[0].clientY; }, { passive: true });
    sheet.addEventListener('touchend', function (e) {
      if (touchY == null) return;
      const delta = e.changedTouches[0].clientY - touchY;
      if (delta > 90 && sheet.scrollTop <= 0) openSheet(false);
      touchY = null;
    }, { passive: true });

    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') openSheet(false);
      if (e.code === 'Space' && e.target === document.body) { e.preventDefault(); togglePlay(); }
    });
  }

  function registerServiceWorker() {
    if (window.GlobalRadioNative) return;
    if ('serviceWorker' in navigator && location.protocol !== 'file:') {
      window.addEventListener('load', function () {
        navigator.serviceWorker.register('./sw.js').catch(function () { /* offline shell is optional */ });
      });
    }
  }

  function initUpdate() {
    let installed = APP_VERSION;
    if (nativeBridge && typeof nativeBridge.getVersion === 'function') {
      try {
        const v = String(nativeBridge.getVersion() || '').split('|')[0];
        if (v && v !== '0') installed = v;
      } catch (e) { /* fall back to the bundled version */ }
    }
    $('#app-version').textContent = 'v' + installed;
    const about = $('#about-version');
    if (about && nativeUpdate) about.textContent = 'v' + installed + ' · 在线列表版';
    if (!nativeUpdate) return;
    // Quiet check a few seconds after start so it never delays playback.
    setTimeout(function () { checkUpdate(true); }, 4000);
  }

  function init() {
    state.customs = load('gr_customs', []);
    if (!Array.isArray(state.customs)) state.customs = [];
    state.customs = state.customs.filter(function (c) { return c && c.url; }).map(function (c) {
      return makeStation(c.name, c.url, true, '我的订阅');
    });
    state.favorites = load('gr_favorites', []);
    if (!Array.isArray(state.favorites)) state.favorites = [];
    state.settings = Object.assign({ theme: 'dark' }, load('gr_settings', {}));
    state.invalid = load(INVALID_KEY, {});
    if (!state.invalid || typeof state.invalid !== 'object') state.invalid = {};
    const vol = Number(load('gr_volume', 80));
    state.volume = isNaN(vol) ? 80 : Math.min(100, Math.max(0, vol));

    applyTheme();
    bindEvents();
    setupMediaSessionHandlers();
    $('#volume').value = state.volume;
    $('#audio').volume = state.volume / 100;
    updateTimerLabel();
    renderCustoms();
    renderGroups();
    refreshLists();
    renderPlayState();
    reportNativeState();
    initUpdate();
    switchTab('stations');
    registerServiceWorker();
    loadStations(false);
    detectRegion();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
