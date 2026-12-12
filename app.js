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
  // v3.2: user-owned layer sitting on top of every source.
  const SOURCES_KEY = 'gr_sources_v2';   // user subscriptions (any .json / m3u / txt)
  const EDITS_KEY = 'gr_edits_v2';       // per-station local rename + line edits
  const HIDDEN_KEY = 'gr_hidden_v2';     // stations the user removed locally
  const ORDER_KEY = 'gr_order_v2';       // manual ordering (uuid list)
  const DEAD_KEY = 'gr_show_dead';       // show stations known to be dead
  // Exporting the edited list is gated behind a password so a borrowed phone
  // cannot walk away with the whole station table.
  const EXPORT_PASSWORD = '852595';
  const EXPORT_UNLOCK_KEY = 'gr_export_unlocked';
  // v3.3: third-party hosts are slow or dead at random, so every source gets a
  // hard ceiling and one retry; one bad source never blocks the others.
  const SOURCE_TIMEOUT = 8000;
  const PLAY_TIMEOUT = 12000;   // no audible data this long -> next line
  const SONG_TIMEOUT = 20000;   // a file download may legitimately be slower
  // v3.5: playlists (歌单). The built-in list ships with the app as JSON and is
  // read-only; the user's own list lives in localStorage only.
  const PLAYLISTS_URL = './playlists.json';
  const SONGS_KEY = 'gr_songs_v1';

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
    watchdog: 0,                  // timer: no sound for too long -> next line
    isPlaying: false,
    hls: null,
    dash: null,
    sleepTimer: null,
    sleepTick: null,
    sleepEnd: 0,
    volume: 80,
    invalid: {},                  // url -> true
    loading: false,
    region: '',                   // detected province, shown first in groups
    // ── user layer (v3.2) ──
    sources: [],                  // [{id,name,url,enabled,count,time,error}]
    subs: [],                     // stations contributed by enabled sources
    edits: {},                    // uuid -> {name, lines[]}
    hidden: {},                   // uuid -> true (removed by the user)
    order: [],                    // uuid order after manual moves
    showDead: false,              // show stations marked invalid
    probing: false,
    // ── playlists (v3.5) ──
    mode: 'radio',                // radio | song — which kind owns the player
    song: null,                   // current song object
    songQueue: [],
    songIndex: -1,
    lyrics: [],                   // [{t: seconds, text}]
    lyricIndex: -1,
    songs: [],                    // my playlist
    builtin: [],                  // read-only built-in list
    builtinMeta: null,            // {name, desc}
    songQuery: '',
    editingSong: null,
    pendingRemove: ''             // song id waiting for a second tap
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
      if (state.mode === 'song' && state.song) {
        nativeBridge.onState(state.song.title, state.song.artist || '我的歌单', !!state.isPlaying);
        return;
      }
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

  const APP_VERSION = '3.7.0';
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
      // name as delivered by the source; local renames never touch this, so it
      // stays a stable key even after the user renames the station.
      srcName: String(name || '未命名电台').trim().slice(0, 60),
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

  /* ── The user's own layer on top of every source ────────── */

  /* uuid is built from the stream URL, so a feed that rotates its URL would
   * orphan a rename. Everything user-owned is therefore also indexed by the
   * original source name, which survives a URL change. */
  let editByName = null;

  function editIndexDirty() { editByName = null; }

  function normName(v) {
    return String(v || '').replace(/\s+/g, '').toLowerCase();
  }

  function editFor(s) {
    const direct = state.edits[s.uuid];
    if (direct) return direct;
    if (!editByName) {
      editByName = {};
      Object.keys(state.edits).forEach(function (k) {
        const e = state.edits[k];
        if (!e) return;
        const key = normName(e.orig);
        if (key && !editByName[key]) editByName[key] = e;
      });
    }
    const key = normName(s.srcName || s.name);
    return key ? (editByName[key] || null) : null;
  }

  function applyUserLayer(list) {
    const out = [];
    const seen = {};
    let backfilled = false;
    list.forEach(function (s) {
      if (state.hidden[s.uuid]) return;
      const e = editFor(s);
      if (e) {
        // Records written by older builds carry no `orig`; fill it in now so a
        // later stream-URL rotation can still resolve them.
        if (!e.orig) { e.orig = s.srcName || s.name; backfilled = true; editIndexDirty(); }
        if (e.name) s.name = String(e.name).slice(0, 40);
        const lines = (e.lines || []).filter(Boolean);
        if (lines.length) {
          s.lines = lines.slice(0, 6);
          s.url = s.lines[0];
          s.kind = detectKind(s.url);
          s.hls = s.kind === 'hls' ? 1 : 0;
        }
      }
      // A subscription may repeat a built-in station: the first copy wins, so
      // the bundled list always takes precedence over third-party sources.
      if (seen[s.url]) return;
      seen[s.url] = true;
      if (!s.valid && !state.showDead) return;
      out.push(s);
    });
    if (backfilled) save(EDITS_KEY, state.edits);
    if (!state.order.length) return out;
    const pos = {};
    const posByName = {};
    state.order.forEach(function (u, i) {
      pos[u] = i;
      const e = state.edits[u];
      const key = e && e.orig ? normName(e.orig) : '';
      if (key && posByName[key] === undefined) posByName[key] = i;
    });
    const rank = function (s) {
      if (pos[s.uuid] !== undefined) return pos[s.uuid];
      const key = normName(s.srcName || s.name);
      if (key && posByName[key] !== undefined) return posByName[key];
      return 1e9;
    };
    return out.sort(function (a, b) { return rank(a) - rank(b); });
  }

  function poolStations() {
    const inGroup = function (s) { return state.group === '全部' || s.group === state.group; };
    return BUILTIN.filter(inGroup)
      .concat(state.subs.filter(inGroup))
      .concat(state.customs);
  }

  function allStations() {
    return applyUserLayer(poolStations());
  }

  /* Every station currently known, ignoring the active group filter — used by
   * probing and export so nothing outside the visible tab is skipped. */
  function everyStation() {
    return BUILTIN.concat(state.subs).concat(state.customs);
  }

  function subOf(s) {
    if (s.src) return s.src;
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

  /* ── User subscriptions (radio.json / m3u / txt) ───────── */

  function isHttpUrl(u) { return /^https?:\/\//i.test(String(u || '')); }

  /** Fetch a subscription body. Inside the APK it goes through the native
   *  proxy, so hosts without CORS headers (most of them) still work; in a
   *  browser we can only try directly. Hard 8s ceiling: a dead third-party
   *  host must never hold up the rest of the list. */
  async function fetchSourceBody(url, timeout) {
    const target = nativeBridge ? './api/proxy?url=' + encodeURIComponent(url) : url;
    const ctrl = new AbortController();
    const limit = timeout || SOURCE_TIMEOUT;
    const timer = setTimeout(function () { ctrl.abort(); }, limit);
    try {
      const resp = await fetch(target, { cache: 'no-store', signal: ctrl.signal });
      if (!resp.ok) throw new Error('HTTP ' + resp.status);
      return await resp.text();
    } catch (e) {
      // A browser cannot read most third-party hosts; the APK proxies them.
      if (!nativeBridge) throw new Error('网页版受跨域限制，请用 App');
      throw e;
    } finally { clearTimeout(timer); }
  }

  /** One extra attempt for transient failures. A 4xx will not get better. */
  async function fetchSourceWithRetry(url) {
    let last = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        return await fetchSourceBody(url, SOURCE_TIMEOUT);
      } catch (e) {
        last = e;
        if (e && /^HTTP 4\d\d/.test(String(e.message))) break;
        if (attempt === 0) await new Promise(function (r) { setTimeout(r, 600); });
      }
    }
    throw last || new Error('加载失败');
  }

  /** Accept every station layout seen in the wild. */
  function parseJsonStations(json) {
    let arr = null;
    if (Array.isArray(json)) arr = json;
    else if (json && Array.isArray(json.radio)) arr = json.radio;         // FmRadio style
    else if (json && Array.isArray(json.stations)) arr = json.stations;   // our clean list
    else if (json && Array.isArray(json.data)) arr = json.data;           // cooltv style
    else if (json && Array.isArray(json.countries)) {
      // verified-radio-streams: one bucket per country, stations nested inside.
      arr = [];
      json.countries.forEach(function (c) {
        const sts = (c && c.stations) || [];
        sts.forEach(function (st) {
          if (!st || typeof st !== 'object') return;
          const row = Object.assign({}, st);
          if (!row.country) row.country = (c && c.country) || '';
          arr.push(row);
        });
      });
    }
    if (!arr) return [];
    const out = [];
    arr.forEach(function (item) {
      try {
        if (!item || typeof item !== 'object') return;
        const name = String(item.name || item.title || '').trim();
        if (!name) return;
        // Directory formats separate the audio from the landing page: in
        // verified-radio-streams `url` is the homepage and `stream` is the
        // audio, radio-browser uses `url_resolved`. Explicit stream fields win.
        const raw = item.urls || item.url_resolved || item.stream || item.stream_url ||
          item.streamUrl || item.url || item.src || '';
        const parts = Array.isArray(raw) ? raw : String(raw).split(';');
        const lines = [];
        parts.forEach(function (u) {
          const v = normaliseLine(u) || (isHttpUrl(u) ? String(u).trim() : '');
          if (v && lines.indexOf(v) < 0 && lines.length < 6) lines.push(v);
        });
        if (!lines.length) return;
        // radio-browser puts the country in `country` and tags in an array;
        // verified-radio-streams uses `genre`. First non-empty one becomes the group.
        const group = [item.group, item.region, item.location, item.country,
          item.genre, item.tags, item.desc].map(function (v) {
          return Array.isArray(v) ? v.filter(Boolean).join(' / ')
            : String(v == null ? '' : v).trim();
        }).filter(Boolean)[0] || '';
        out.push({ name: name, url: lines[0], lines: lines.slice(1), group: group || '我的订阅' });
      } catch (e) { /* skip one bad entry */ }
    });
    return out;
  }

  function parseAnySource(body) {
    const text = String(body || '').trim();
    if (!text) return [];
    if (text.charAt(0) === '{' || text.charAt(0) === '[') {
      let json = null;
      try { json = JSON.parse(text); } catch (e) { return []; }
      return parseJsonStations(json);
    }
    // m3u / m3u8 / plain "name,url" text
    return parseSubscriptionText(text).map(function (x) {
      return { name: x.name, url: x.url, lines: [], group: '' };
    });
  }

  function dedupeByUrl(list) {
    const seen = {};
    return list.filter(function (s) {
      if (seen[s.url]) return false;
      seen[s.url] = true;
      return true;
    });
  }

  function sourceId() {
    return 's' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  }

  function saveSources() { save(SOURCES_KEY, state.sources); }

  /* ── built-in sources (v3.7.0) ────────────────────────────
   * builtin_sources.js ships with the app, so these catalogs are part of the
   * installation rather than something typed in by hand. The seed is
   * idempotent: it runs once per signature, never touches a source the user
   * already has (matched by url) and never resurrects one they deleted, until
   * the shipped list itself changes. */
  const BUILTIN_SOURCES = (window.AIHUA_SOURCES || []).filter(function (s) {
    return s && s.id && s.url && isHttpUrl(s.url);
  });
  const BUILTIN_SEED_KEY = 'gr_builtin_src_v1';

  function builtinSignature() {
    return BUILTIN_SOURCES.map(function (s) {
      return s.id + '|' + s.url + '|' + (s.enabled ? 1 : 0);
    }).join(';');
  }

  function seedBuiltinSources() {
    if (!BUILTIN_SOURCES.length) return 0;
    const sig = builtinSignature();
    if (load(BUILTIN_SEED_KEY, '') === sig) return 0;
    const have = {};
    state.sources.forEach(function (s) { have[s.url] = true; });
    let added = 0;
    BUILTIN_SOURCES.forEach(function (s) {
      if (have[s.url]) return;
      state.sources.push({
        id: 'blt-' + s.id,
        name: s.name || hostOf(s.url),
        url: s.url,
        enabled: !!s.enabled,
        count: 0,
        error: '',
        builtin: true
      });
      added += 1;
    });
    save(BUILTIN_SEED_KEY, sig);
    if (added) saveSources();
    return added;
  }

  /* ── AES-GCM payload encryption (v3.2.2) ──────────────────
   * The exported list is encrypted with a key derived from the export
   * password (PBKDF2-SHA256, 150k rounds, AES-256-GCM). A subscriber must
   * type the same password; without it the file is base64 noise with no
   * station names or stream URLs visible. The envelope stays valid JSON so
   * it can still be hosted as any-name.json. */
  const ENC_FORMAT = 'aihua-radio-enc';
  const ENC_ITER = 150000;
  const SUB_PW_KEY = 'gr_sub_pw';        // sessionStorage: url -> password
  const SUB_PLAIN_KEY = 'gr_sub_plain';  // localStorage: url -> decrypted body

  function cryptoReady() {
    return !!(window.crypto && window.crypto.subtle && window.crypto.subtle.deriveKey);
  }

  function bytesToB64(bytes) {
    let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) {
      s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    }
    return btoa(s);
  }

  function b64ToBytes(str) {
    const bin = atob(String(str));
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  function deriveAesKey(password, salt, iter) {
    const subtle = window.crypto.subtle;
    return subtle.importKey('raw', new TextEncoder().encode(String(password)),
      'PBKDF2', false, ['deriveKey']).then(function (base) {
      return subtle.deriveKey(
        { name: 'PBKDF2', salt: salt, iterations: iter || ENC_ITER, hash: 'SHA-256' },
        base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
    });
  }

  async function encryptPayload(text, password) {
    if (!cryptoReady()) throw new Error('当前环境不支持加密');
    const subtle = window.crypto.subtle;
    const salt = window.crypto.getRandomValues(new Uint8Array(16));
    const iv = window.crypto.getRandomValues(new Uint8Array(12));
    const key = await deriveAesKey(password, salt, ENC_ITER);
    const buf = await subtle.encrypt({ name: 'AES-GCM', iv: iv }, key,
      new TextEncoder().encode(text));
    return {
      format: ENC_FORMAT,
      v: 1,
      alg: 'AES-256-GCM',
      kdf: 'PBKDF2-SHA256',
      iter: ENC_ITER,
      salt: bytesToB64(salt),
      iv: bytesToB64(iv),
      data: bytesToB64(new Uint8Array(buf))
    };
  }

  async function decryptPayload(env, password) {
    if (!cryptoReady()) throw new Error('当前环境不支持解密');
    const key = await deriveAesKey(password, b64ToBytes(env.salt), env.iter || ENC_ITER);
    const buf = await window.crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: b64ToBytes(env.iv) }, key, b64ToBytes(env.data));
    return new TextDecoder().decode(buf);
  }

  function parseEnvelope(body) {
    const t = String(body || '').trim();
    if (t.charAt(0) !== '{') return null;
    let o = null;
    try { o = JSON.parse(t); } catch (e) { return null; }
    return (o && o.format === ENC_FORMAT && o.data && o.salt && o.iv) ? o : null;
  }

  function sourcePassword(url) {
    try {
      const m = JSON.parse(sessionStorage.getItem(SUB_PW_KEY) || '{}');
      return (m && m[url]) || '';
    } catch (e) { return ''; }
  }

  function setSourcePassword(url, pw) {
    try {
      const m = JSON.parse(sessionStorage.getItem(SUB_PW_KEY) || '{}');
      m[url] = pw;
      sessionStorage.setItem(SUB_PW_KEY, JSON.stringify(m));
    } catch (e) { /* private mode */ }
  }

  // Decrypted bodies are cached so an encrypted source still works after a
  // restart without asking for the password again. Only station metadata is
  // stored locally; the password itself is never persisted.
  function cachedPlain(url) {
    const map = load(SUB_PLAIN_KEY, {});
    const row = map && map[url];
    return (row && row.text) ? row.text : '';
  }

  function cachePlain(url, text) {
    const map = load(SUB_PLAIN_KEY, {}) || {};
    map[url] = { at: Date.now(), text: text };
    save(SUB_PLAIN_KEY, map);
  }


  /** Pull every enabled subscription and rebuild state.subs. A failing source
   *  only marks itself, it never breaks the rest of the list. */
  async function loadSubs() {
    const enabled = state.sources.filter(function (s) { return s.enabled; });
    if (!enabled.length) {
      state.subs = [];
      renderSources();
      return;
    }
    // Every source is fetched in parallel and its failure stays local to it —
    // one dead third-party host must not delay or break the other lists.
    const t0 = Date.now();
    const results = await Promise.all(enabled.map(loadOneSource));
    let subs = [];
    results.forEach(function (r) {
      const src = r.src;
      src.ms = r.ms;
      if (r.locked) {
        src.locked = true;
        src.count = 0;
        src.error = '已加密，需输入密码';
        return;
      }
      if (r.error) {
        src.locked = false;
        src.count = 0;
        src.error = r.error;
        return;
      }
      src.locked = false;
      src.error = '';
      src.count = r.items.length;
      r.items.forEach(function (it) {
        const s = makeStation(it.name, it.url, false,
          it.group || src.name, true, it.lines || []);
        s.src = src.name;
        subs.push(s);
      });
    });
    state.subs = dedupeByUrl(subs);
    state.sourceMs = Date.now() - t0;
    saveSources();
    renderSources();
  }

  /** Load exactly one subscription. Never throws: the caller merges results
   *  and a single bad source only marks itself. */
  async function loadOneSource(src) {
    const t0 = Date.now();
    try {
      const body = await fetchSourceWithRetry(src.url);
      const env = parseEnvelope(body);
      src.encrypted = !!env;
      let text = body;
      if (env) {
        const pw = sourcePassword(src.url);
        let ok = false;
        if (pw) {
          try {
            text = await decryptPayload(env, pw);
            cachePlain(src.url, text);
            ok = true;
          } catch (e) { ok = false; }
        }
        if (!ok) {
          // No password in this session (fresh start): use what was decrypted
          // earlier, otherwise the row stays locked until the user unlocks it.
          text = cachedPlain(src.url);
          if (!text) return { src: src, locked: true, ms: Date.now() - t0 };
        }
      }
      const items = parseAnySource(text);
      if (!items.length) throw new Error('没有解析到电台');
      return { src: src, items: items, ms: Date.now() - t0 };
    } catch (e) {
      const name = String((e && e.name) || '');
      const msg = String((e && e.message) || '加载失败');
      const friendly = (name === 'AbortError' || /abort/i.test(msg)) ? '超时' : msg;
      return { src: src, error: friendly.slice(0, 40), ms: Date.now() - t0 };
    }
  }

  function renderSources() {
    const el = $('#source-list');
    if (!el) return;
    const builtin = '<div class="custom-item source-item">' +
      '<div class="custom-info">' +
        '<strong>爱华官方列表</strong>' +
        '<small>' + BUILTIN.length + ' 个电台 · 每日自动清洗</small>' +
      '</div><span class="kind-tag">内置</span></div>';
    const rows = state.sources.map(function (s) {
      const status = !s.enabled ? '已停用'
        : (s.locked ? '已加密 · 需输入密码'
        : (s.error ? '加载失败：' + esc(s.error)
        : (s.count || 0) + ' 个电台' + (s.ms ? ' · ' + (s.ms / 1000).toFixed(1) + 's' : '')));
      // A locked source contributes nothing, so offer 解锁 instead of 停用.
      const action = s.locked
        ? '<button class="ghost-btn small" data-src-action="unlock" type="button">解锁</button>'
        : '<button class="ghost-btn small" data-src-action="toggle" type="button">' +
            (s.enabled ? '停用' : '启用') + '</button>';
      return '<div class="custom-item source-item" data-source="' + esc(s.id) + '">' +
        '<div class="custom-info">' +
          '<strong>' + esc(s.name) + '</strong>' +
          '<small' + (s.enabled && !s.error && !s.locked ? '' : ' class="is-off"') + '>' + status + '</small>' +
        '</div>' +
        (s.builtin ? '<span class="kind-tag">内置</span>' : '') + action +
        '<button class="ghost-btn small" data-src-action="remove" type="button">删除</button>' +
      '</div>';
    }).join('');
    const hint = !state.sources.length
      ? '<p class="setting-hint">上面是内置列表；下面是别人的源。粘任意 .json 链接就能借用别人的电台表。</p>'
      : '<p class="setting-hint">' + state.sources.length + ' 个源 · 共 ' + state.subs.length +
        ' 个电台' + (state.sourceMs ? ' · 用时 ' + (state.sourceMs / 1000).toFixed(1) + 's' : '') +
        ' · 并发加载，单个源失败不影响其它</p>';
    el.innerHTML = builtin + rows + hint;
  }

  async function addSource() {
    const url = await askText('添加订阅源', 'https://…/stations.json', '',
      '任何 .json 链接都可以：数组 / radio / stations / data 结构都能识别；加密源会自动提示输入密码；m3u/m3u8 与 TXT 列表同样支持');
    if (url == null) return;
    const u = url.trim();
    if (!isHttpUrl(u)) { toast('请填写 http(s) 开头的链接'); return; }
    if (state.sources.some(function (s) { return s.url === u; })) { toast('这个源已经添加过了'); return; }
    const src = { id: sourceId(), name: hostOf(u) || '订阅源', url: u, enabled: true, count: 0, error: '' };
    state.sources.push(src);
    saveSources();
    renderSources();
    toast('正在读取订阅源…');
    await loadSubs();
    renderGroups();
    refreshLists();
    const saved = state.sources.filter(function (s) { return s.id === src.id; })[0];
    if (saved && saved.locked) { await unlockSource(src.id); return; }
    if (saved && saved.error) toast('订阅失败：' + saved.error);
    else toast('已添加 · ' + ((saved && saved.count) || 0) + ' 个电台');
  }

  /** Ask for the shared password and decrypt an encrypted subscription. */
  async function unlockSource(id) {
    const src = state.sources.filter(function (s) { return s.id === id; })[0];
    if (!src) return;
    const pw = await askPassword('订阅源已加密', '请输入分享者提供的密码；密码错误将无法读取这个源');
    if (pw == null) return;
    const pass = String(pw).trim();
    if (!pass) { toast('密码不能为空'); return; }
    try {
      const body = await fetchSourceBody(src.url);
      const env = parseEnvelope(body);
      if (!env) throw new Error('这个源没有加密');
      const text = await decryptPayload(env, pass);
      const items = parseAnySource(text);
      if (!items.length) throw new Error('密码正确但没有解析到电台');
      setSourcePassword(src.url, pass);
      cachePlain(src.url, text);
      src.locked = false;
      src.encrypted = true;
      src.error = '';
      src.count = items.length;
      saveSources();
      await loadSubs();
      renderGroups();
      refreshLists();
      toast('已解锁 · ' + items.length + ' 个电台');
    } catch (e) {
      const name = (e && e.name) || '';
      if (name === 'OperationError' || name === 'DataError') toast('密码不正确');
      else toast('解锁失败：' + ((e && e.message) || '未知错误'));
    }
  }

  async function toggleSource(id) {
    const src = state.sources.filter(function (s) { return s.id === id; })[0];
    if (!src) return;
    src.enabled = !src.enabled;
    saveSources();
    await loadSubs();
    renderGroups();
    refreshLists();
    toast(src.enabled ? '已启用' : '已停用');
  }

  function removeSource(id) {
    state.sources = state.sources.filter(function (s) { return s.id !== id; });
    saveSources();
    loadSubs().then(function () { renderGroups(); refreshLists(); });
    toast('已删除订阅源');
  }

  function restoreHidden() {
    const n = Object.keys(state.hidden).length;
    if (!n) { toast('没有需要恢复的电台'); return; }
    state.hidden = {};
    save(HIDDEN_KEY, state.hidden);
    refreshLists();
    renderGroups();
    toast('已恢复 ' + n + ' 个电台');
  }

  /* ── Modal text input (window.prompt is disabled in the WebView) ── */

  let askResolve = null;

  function askText(title, placeholder, value, note, secret) {
    return new Promise(function (resolve) {
      askResolve = resolve;
      $('#input-title').textContent = title;
      const input = $('#input-value');
      input.type = secret ? 'password' : 'text';
      input.value = value || '';
      input.placeholder = placeholder || '';
      $('#input-note').textContent = note || '';
      const sheet = $('#input-sheet');
      sheet.classList.add('is-open');
      sheet.setAttribute('aria-hidden', 'false');
      setTimeout(function () {
        try { input.focus(); input.select(); } catch (e) { /* keyboard may be slow */ }
      }, 150);
    });
  }

  function askPassword(title, note) {
    return askText(title, '请输入密码', '', note, true);
  }

  function closeAsk(result) {
    const sheet = $('#input-sheet');
    sheet.classList.remove('is-open');
    sheet.setAttribute('aria-hidden', 'true');
    // The same sheet is reused for plain text, so never leave it masked.
    $('#input-value').type = 'text';
    const fn = askResolve;
    askResolve = null;
    if (fn) fn(result);
  }

  /* ── Station editor ───────────────────────────────────── */

  let editing = null;

  function openEdit(s) {
    if (!s) return;
    editing = s;
    $('#edit-name').value = s.name;
    const sheet = $('#edit-sheet');
    sheet.classList.add('is-open');
    sheet.setAttribute('aria-hidden', 'false');
  }

  function closeEdit() {
    const sheet = $('#edit-sheet');
    sheet.classList.remove('is-open');
    sheet.setAttribute('aria-hidden', 'true');
    editing = null;
  }

  function saveEdit() {
    const s = editing;
    if (!s) return;
    const name = $('#edit-name').value.trim().slice(0, 40);
    if (!name) { toast('名称不能为空'); return; }
    // Keep the source name alongside the override: a feed that rotates its
    // stream URL would otherwise orphan this record (uuid is URL-based).
    const prev = state.edits[s.uuid] || {};
    state.edits[s.uuid] = {
      name: name,
      orig: prev.orig || s.srcName || s.name,
      lines: (prev.lines || []).slice(0, 6)
    };
    if (!state.edits[s.uuid].lines.length) delete state.edits[s.uuid].lines;
    editIndexDirty();
    save(EDITS_KEY, state.edits);
    s.name = name;
    if (state.current && state.current.uuid === s.uuid) {
      state.current.name = name;
    }
    closeEdit();
    renderGroups();
    refreshLists();
    toast('已保存');
  }

  /** 'top' pins the station, 'up' swaps it with the previous one. */
  function moveEditing(mode) {
    const s = editing;
    if (!s) return;
    const ids = everyStation().map(function (x) { return x.uuid; });
    state.order = state.order.length
      ? state.order.filter(function (u) { return ids.indexOf(u) >= 0; })
      : ids.slice();
    ids.forEach(function (u) { if (state.order.indexOf(u) < 0) state.order.push(u); });
    const i = state.order.indexOf(s.uuid);
    if (i < 0) return;
    if (mode === 'top') {
      state.order.splice(i, 1);
      state.order.unshift(s.uuid);
    } else {
      if (i === 0) { toast('已经在最前面了'); return; }
      state.order.splice(i, 1);
      state.order.splice(i - 1, 0, s.uuid);
    }
    // Record the source name so this position can be re-found even if the
    // feed later rotates the stream URL (uuid is URL-based).
    const rec = state.edits[s.uuid] || {};
    if (!rec.orig) {
      rec.orig = s.srcName || s.name;
      state.edits[s.uuid] = rec;
      editIndexDirty();
      save(EDITS_KEY, state.edits);
    }
    save(ORDER_KEY, state.order);
    refreshLists();
    toast(mode === 'top' ? '已置顶' : '已上移');
  }

  /* ── Playback-source probe: HEAD, then a short ranged GET ── */

  async function probeOne(url) {
    try {
      const resp = await fetch('./api/probe?url=' + encodeURIComponent(url), { cache: 'no-store' });
      if (!resp.ok) return false;
      const data = await resp.json();
      return !!data.ok;
    } catch (e) { return false; }
  }

  async function probeAll() {
    if (state.probing) return;
    if (!nativeBridge) { toast('播放源检测仅在 App 内可用'); return; }
    const list = applyUserLayer(everyStation()).filter(function (s) { return !state.hidden[s.uuid]; });
    if (!list.length) { toast('没有可检测的电台'); return; }
    state.probing = true;
    const btn = $('#btn-probe');
    btn.disabled = true;
    btn.textContent = '检测中…';
    $('#probe-bar').hidden = false;
    $('#probe-fill').style.width = '0%';
    let done = 0, dead = 0;
    const queue = list.slice();
    const worker = async function () {
      while (queue.length) {
        const s = queue.shift();
        const ok = await probeOne(s.url);
        done++;
        if (!ok) {
          if (!state.invalid[s.url]) { state.invalid[s.url] = true; dead++; }
          s.valid = false;
        } else if (state.invalid[s.url]) {
          delete state.invalid[s.url];
          s.valid = true;
        }
        $('#probe-fill').style.width = Math.round(done * 100 / list.length) + '%';
        $('#probe-hint').textContent = '已检测 ' + done + '/' + list.length + ' · 失效 ' + dead;
      }
    };
    const workers = [];
    for (let i = 0; i < 3; i++) workers.push(worker());
    await Promise.all(workers);
    save(INVALID_KEY, state.invalid);
    state.probing = false;
    btn.disabled = false;
    btn.textContent = '开始检测';
    $('#probe-hint').textContent = state.showDead
      ? '上次检测 ' + list.length + ' 个，失效 ' + dead + ' 个（当前显示）'
      : '上次检测 ' + list.length + ' 个，失效 ' + dead + ' 个（已隐藏）';
    refreshLists();
    toast(dead
      ? '检测完成 · ' + dead + ' 个失效' + (state.showDead ? '' : '，已隐藏')
      : '检测完成 · 全部正常');
  }

  /* ── Export the editable list as a portable .json ── */

  function exportUnlocked() {
    try { return sessionStorage.getItem(EXPORT_UNLOCK_KEY) === '1'; }
    catch (e) { return false; }
  }

  function markExportUnlocked() {
    try { sessionStorage.setItem(EXPORT_UNLOCK_KEY, '1'); } catch (e) { /* private mode */ }
  }

  async function exportRadioJson() {
    if (!cryptoReady()) { toast('当前环境不支持加密导出'); return; }
    if (!exportUnlocked()) {
      const pw = await askPassword('导出需要密码', '请输入导出密码后继续；密码错误将无法导出');
      if (pw == null) return;
      if (String(pw).trim() !== EXPORT_PASSWORD) {
        toast('密码不正确');
        return;
      }
      markExportUnlocked();
    }
    const list = applyUserLayer(everyStation());
    const radio = list.map(function (s, i) {
      return {
        name: s.name,
        desc: KIND_LABEL[s.kind] || 'radio',
        region: s.group || '其它',
        url: s.url,
        img_url: '',
        radio_id: 'aihua-' + (i + 1)
      };
    });
    const plain = JSON.stringify({ radio: radio }, null, 2);
    let body;
    try {
      body = JSON.stringify(await encryptPayload(plain, EXPORT_PASSWORD), null, 2);
    } catch (e) {
      toast('加密失败：' + ((e && e.message) || '未知错误'));
      return;
    }
    $('#export-text').value = body;
    $('#export-count').textContent = list.length + ' 个电台 · 已加密';
    const sheet = $('#export-sheet');
    sheet.classList.add('is-open');
    sheet.setAttribute('aria-hidden', 'false');
  }

  function copyExport() {
    const text = $('#export-text').value || '';
    if (!text) { toast('还没有内容'); return; }
    if (nativeBridge && typeof nativeBridge.copyText === 'function') {
      try { nativeBridge.copyText(text); toast('已复制 ' + text.length + ' 字符'); return; }
      catch (e) { /* fall through */ }
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text)
        .then(function () { toast('已复制到剪贴板'); })
        .catch(function () {
          $('#export-text').select();
          toast('请长按文本框全选复制');
        });
    } else {
      $('#export-text').select();
      toast('请长按文本框全选复制');
    }
  }

  function renderGroups() {
    const el = $('#group-tabs');
    if (!el) return;
    const pool = BUILTIN.concat(state.subs).concat(state.customs);
    const groups = ['全部'];
    // National stations always sit second; the listener's own province third.
    const preferred = ['国家台'];
    if (state.region && state.region !== '国家台') preferred.push(state.region);
    preferred.forEach(function (g) {
      const exists = pool.some(function (s) { return s.group === g; });
      if (exists && groups.indexOf(g) < 0) groups.push(g);
    });
    pool.forEach(function (s) {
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

  /** Rows painted per batch. Subscription catalogs can hold thousands of
   *  stations; painting them all at once costs ~120k DOM nodes and makes the
   *  list scroll badly on a phone, so the list grows on demand. */
  const LIST_PAGE = 120;

  function paintList(el, list, source, upto) {
    const shown = Math.min(list.length, upto);
    const html = [];
    for (let i = 0; i < shown; i++) html.push(stationCard(list[i], i, source));
    if (shown < list.length) {
      html.push('<button class="ghost-btn list-more" type="button" data-more="1">显示更多（还有 ' +
        (list.length - shown) + ' 个）</button>');
    }
    el.innerHTML = html.join('');
  }

  function renderList(el, list, source, emptyTitle, emptyText) {
    if (!list.length) { el.innerHTML = emptyHtml(emptyTitle, emptyText); return; }
    paintList(el, list, source, LIST_PAGE);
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
    renderList($('#station-list'), list, 'stations', '没有找到电台', '换个关键词试试');
  }

  function renderFavorites() {
    $('#fav-count').textContent = state.favorites.length + ' 个电台';
    renderList($('#fav-list'), state.favorites, 'favorites', '还没有收藏', '点电台右边的爱心就能收藏');
  }

  function refreshLists() {
    renderStations();
    renderFavorites();
    renderSongs();
    renderCurrent();
  }

  function listFor(source) {
    if (source === 'stations') return filteredStations();
    if (source === 'favorites') return state.favorites;
    return [];
  }

  /* ── Playlists (v3.5) ────────────────────────────────────
   * The built-in list is read-only JSON shipped with the app; the user's own
   * list is local-only (localStorage). No audio is bundled or re-hosted — only
   * links are stored, so a dead link is a UI message, never a data loss. */

  function songId() {
    return 'sg' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
  }

  function makeSong(raw) {
    const o = (raw && typeof raw === 'object') ? raw : {};
    const title = String(o.title || o.name || '').trim();
    const url = String(o.url || o.audioUrl || o.stream_url || o.src || '').trim();
    if (!title || !url) return null;
    return {
      id: String(o.id || songId()),
      title: title.slice(0, 60),
      artist: String(o.artist || o.singer || '').trim().slice(0, 40),
      url: url,
      lrc: String(o.lrc || o.lrcUrl || '').trim()
    };
  }

  function saveSongs() { save(SONGS_KEY, state.songs); }

  async function loadPlaylists() {
    try {
      const resp = await fetch(PLAYLISTS_URL, { cache: 'no-store' });
      if (!resp.ok) throw new Error('HTTP ' + resp.status);
      const data = await resp.json();
      const lists = Array.isArray(data) ? data : (data && Array.isArray(data.lists) ? data.lists : []);
      const first = lists[0];
      if (!first) return;
      state.builtinMeta = {
        name: String(first.name || '内置歌单').trim() || '内置歌单',
        desc: String(first.desc || '').trim()
      };
      const songs = Array.isArray(first.songs) ? first.songs : [];
      state.builtin = songs.map(makeSong).filter(function (x) { return !!x; });
    } catch (e) {
      // Offline or a broken file: keep whatever is already on screen.
      state.builtin = state.builtin || [];
    }
  }

  function songMatch(s, q) {
    const needle = String(q || '').trim().toLowerCase();
    if (!needle) return true;
    return (s.title + ' ' + s.artist).toLowerCase().indexOf(needle) >= 0;
  }

  function filteredSongs(list) {
    const q = state.songQuery.trim().toLowerCase();
    return q ? list.filter(function (s) { return songMatch(s, q); }) : list;
  }

  function songRow(s, index, owner) {
    const playing = state.mode === 'song' && state.song && state.song.id === s.id;
    const mine = owner === 'mine';
    return '<div class="song' + (playing ? ' is-playing' : '') + '" data-index="' + index + '" data-owner="' + owner + '">' +
      '<div class="art art-sm">' + artInner({ name: s.title }) + '</div>' +
      '<div class="song-body">' +
        '<span class="song-title">' + esc(s.title) + '</span>' +
        '<span class="song-sub">' + esc(s.artist || '未知歌手') + '</span>' +
      '</div>' +
      '<div class="song-actions">' +
        (mine
          ? '<button class="icon-btn" data-song-action="edit" type="button" aria-label="编辑"><svg><use href="#i-edit"/></svg></button>' +
            '<button class="icon-btn" data-song-action="remove" type="button" aria-label="删除"><svg><use href="#i-trash"/></svg></button>'
          : '') +
        '<button class="icon-btn" data-song-action="play" type="button" aria-label="播放">' +
          '<svg class="is-solid"><use href="#i-' + (playing && state.isPlaying ? 'pause' : 'play') + '"/></svg></button>' +
      '</div>' +
    '</div>';
  }

  function renderSongList(el, list, owner, emptyTitle, emptyText) {
    if (!list.length) {
      el.innerHTML = '<div class="empty"><svg><use href="#i-music"/></svg><strong>' +
        esc(emptyTitle) + '</strong><p>' + esc(emptyText) + '</p></div>';
      return;
    }
    el.innerHTML = list.map(function (s, i) { return songRow(s, i, owner); }).join('');
  }

  function renderSongs() {
    const meta = state.builtinMeta;
    const bn = $('#builtin-name');
    if (bn) bn.textContent = (meta && meta.name) || '长途自驾车载电子';
    const bd = $('#builtin-desc');
    if (bd) bd.textContent = ((meta && meta.desc) || 'CC0 公共领域授权') + ' · 只读';
    $('#builtin-count').textContent = state.builtin.length + ' 首';
    $('#mine-count').textContent = state.songs.length + ' 首';
    renderSongList($('#builtin-list'), filteredSongs(state.builtin), 'builtin',
      state.songQuery ? '内置歌单里没有这首歌' : '内置歌单为空', '检查网络后重试');
    renderSongList($('#mine-list'), filteredSongs(state.songs), 'mine',
      state.songQuery ? '没有找到歌曲' : '还没有添加歌曲',
      state.songQuery ? '换个关键词试试' : '点下方「添加歌曲」填入音频链接');
  }

  /* ── Song playback ─────────────────────────────────────── */

  function setSeekFill(pct) {
    const el = $('#seek');
    if (el && el.style) el.style.setProperty('--p', Math.max(0, Math.min(100, Number(pct) || 0)) + '%');
  }

  function fmtTime(sec) {
    const n = Math.max(0, Math.floor(Number(sec) || 0));
    const m = Math.floor(n / 60);
    const s = n % 60;
    return m + ':' + (s < 10 ? '0' + s : String(s));
  }

  function parseLrc(text) {
    const out = [];
    const re = /\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g;
    const strip = /\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g;
    String(text || '').split(/\r?\n/).forEach(function (line) {
      const stamps = [];
      let m;
      re.lastIndex = 0;
      while ((m = re.exec(line)) !== null) {
        const min = Number(m[1]) || 0;
        const sec = Number(m[2]) || 0;
        // [00:12.34] -> 34 ms; [00:12.345] -> 345 ms
        const frac = m[3] ? Number('0.' + m[3]) : 0;
        stamps.push(min * 60 + sec + frac);
      }
      const body = line.replace(strip, '').trim();
      if (!stamps.length || !body) return;
      stamps.forEach(function (t) { out.push({ t: t, text: body }); });
    });
    out.sort(function (a, b) { return a.t - b.t; });
    return out;
  }

  function renderLyrics() {
    const box = $('#lyric-box');
    if (!box) return;
    if (!state.lyrics.length) {
      box.hidden = true;
      box.innerHTML = '';
      state.lyricIndex = -1;
      return;
    }
    box.hidden = false;
    box.innerHTML = state.lyrics.map(function (l) {
      return '<p>' + esc(l.text || '·') + '</p>';
    }).join('');
    state.lyricIndex = -1;
    markLyric();
  }

  function markLyric() {
    const box = $('#lyric-box');
    if (!box || box.hidden) return;
    const items = box.children;
    for (let i = 0; i < items.length; i++) {
      items[i].classList.toggle('is-active', i === state.lyricIndex);
    }
    const active = items[state.lyricIndex];
    if (active && typeof box.scrollTo === 'function') {
      const top = active.offsetTop - box.clientHeight / 2 + active.offsetHeight / 2;
      box.scrollTo({ top: Math.max(0, top), behavior: 'smooth' });
    }
  }

  function syncLyric(t) {
    if (!state.lyrics.length) return;
    let idx = -1;
    for (let i = 0; i < state.lyrics.length; i++) {
      if (state.lyrics[i].t <= t + 0.2) idx = i;
      else break;
    }
    if (idx === state.lyricIndex) return;
    state.lyricIndex = idx;
    markLyric();
  }

  async function loadLyrics(song, token) {
    state.lyrics = [];
    state.lyricIndex = -1;
    renderLyrics();
    const url = (song && song.lrc) || '';
    if (!url || !isHttpUrl(url)) return;
    try {
      const body = await fetchSourceBody(url, 8000);
      if (token !== state.playToken) return;
      const lines = parseLrc(body);
      if (!lines.length) return;
      state.lyrics = lines;
      renderLyrics();
      syncLyric($('#audio').currentTime || 0);
    } catch (e) { /* lyrics are a bonus; never interrupt playback */ }
  }

  function updateMediaSessionSong(song) {
    if (!('mediaSession' in navigator) || typeof MediaMetadata === 'undefined') return;
    try {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: song.title,
        artist: song.artist || '我的歌单',
        album: '爱华电台',
        artwork: [{
          src: new URL('./icons/icon-512.png', location.href).href,
          sizes: '512x512',
          type: 'image/png'
        }]
      });
    } catch (e) { /* ignore */ }
  }

  async function playSong(song, list, index) {
    if (!song) return;
    if (!isHttpUrl(song.url)) { toast('这个音频链接不可用'); return; }
    const q = (list && list.length) ? list : [song];
    let at = typeof index === 'number' && index >= 0 ? index : 0;
    if (q[at] !== song) {
      const found = q.map(function (x) { return x.id; }).indexOf(song.id);
      if (found >= 0) at = found;
    }
    state.mode = 'song';
    state.song = song;
    state.songQueue = q;
    state.songIndex = at;
    state.current = null;          // the radio station is no longer active
    state.failing = false;
    state.playToken += 1;
    const token = state.playToken;

    renderCurrent();
    renderSongs();
    renderPlayState();
    updateMediaSessionSong(song);
    reportNativeState();
    haptic();

    const audio = $('#audio');
    stopHls();
    clearWatchdog();
    audio.pause();
    audio.removeAttribute('src');
    try { audio.load(); } catch (e) { /* ignore */ }
    $('#seek').value = '0';
    setSeekFill(0);
    $('#time-now').textContent = '0:00';
    $('#time-total').textContent = '0:00';
    setBuffer('正在加载音频…');
    loadLyrics(song, token);
    armWatchdog(token);

    try {
      let url = song.url;
      let kind = detectKind(url);
      if (kind === 'playlist') {
        setBuffer('正在解析播放列表…');
        url = await resolvePlaylist(url);
        kind = detectKind(url);
      }
      if (kind === 'hls') await attachHls(url, audio, function () { failCurrentLine(token); });
      else if (kind === 'dash') await attachDash(url, audio);
      else audio.src = url;
      audio.volume = state.volume / 100;
      await audio.play();
    } catch (e) {
      if (token !== state.playToken) return;
      if (e && (e.name === 'NotAllowedError' || e.name === 'SecurityError')) {
        setBuffer('点一下播放按钮再试', true);
        return;
      }
      setBuffer('该音频无法播放', true);
      toast('该音频无法播放，检查链接是否有效');
      state.isPlaying = false;
      renderPlayState();
    }
  }

  function bindSongList(el, owner) {
    if (!el) return;
    el.addEventListener('click', function (e) {
      const row = e.target.closest('.song');
      if (!row) return;
      const list = filteredSongs(owner === 'mine' ? state.songs : state.builtin);
      const song = list[Number(row.dataset.index)];
      if (!song) return;
      const act = e.target.closest('[data-song-action]');
      const kind = act ? act.dataset.songAction : 'play';
      if (kind === 'edit') { openSongSheet(song); return; }
      if (kind === 'remove') { askRemoveSong(song); return; }
      if (state.mode === 'song' && state.song && state.song.id === song.id) { togglePlay(); return; }
      playSong(song, list, Number(row.dataset.index));
    });
  }

  /* Deleting is two taps, not a modal: window.confirm() is unreliable inside
   * a WebView without a WebChromeClient. */
  function askRemoveSong(song) {
    if (state.pendingRemove !== song.id) {
      state.pendingRemove = song.id;
      toast('再点一次「删除」确认移除');
      clearTimeout(state.removeTimer);
      state.removeTimer = setTimeout(function () {
        state.pendingRemove = '';
        renderSongs();
      }, 4000);
      return;
    }
    clearTimeout(state.removeTimer);
    state.pendingRemove = '';
    const i = state.songs.indexOf(song);
    if (i >= 0) state.songs.splice(i, 1);
    saveSongs();
    renderSongs();
    haptic();
    toast('已从我的歌单移除');
  }

  function openSongSheet(song) {
    state.editingSong = song || null;
    $('#song-sheet-title').textContent = song ? '编辑歌曲' : '添加歌曲';
    $('#song-title').value = song ? song.title : '';
    $('#song-artist').value = song ? song.artist : '';
    $('#song-url').value = song ? song.url : '';
    $('#song-lrc').value = song ? song.lrc : '';
    const sheet = $('#song-sheet');
    sheet.classList.add('is-open');
    sheet.setAttribute('aria-hidden', 'false');
  }

  function closeSongSheet() {
    const sheet = $('#song-sheet');
    sheet.classList.remove('is-open');
    sheet.setAttribute('aria-hidden', 'true');
    state.editingSong = null;
  }

  function saveSong() {
    const title = $('#song-title').value.trim();
    const artist = $('#song-artist').value.trim();
    const url = $('#song-url').value.trim();
    const lrc = $('#song-lrc').value.trim();
    if (!title) { toast('请填写歌名'); return; }
    if (!isHttpUrl(url)) { toast('音频链接要以 http(s):// 开头'); return; }
    if (lrc && !isHttpUrl(lrc)) { toast('歌词链接要以 http(s):// 开头'); return; }
    const editing = state.editingSong;
    if (editing) {
      editing.title = title.slice(0, 60);
      editing.artist = artist.slice(0, 40);
      editing.url = url;
      editing.lrc = lrc;
      if (state.mode === 'song' && state.song === editing) renderCurrent();
      toast('已保存');
    } else {
      const song = makeSong({ id: songId(), title: title, artist: artist, url: url, lrc: lrc });
      if (!song) { toast('歌曲信息不完整'); return; }
      state.songs.unshift(song);
      toast('已添加到我的歌单');
    }
    saveSongs();
    closeSongSheet();
    renderSongs();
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
    state.bufferError = !!isError;
    const el = $('#buffer-state');
    if (!el) return;
    el.textContent = text;
    el.classList.toggle('is-error', !!isError);
  }

  function renderCurrent() {
    const s = state.current;
    const songMode = state.mode === 'song' && !!state.song;
    const mini = $('#mini-player');
    if (!songMode && !s) { mini.hidden = true; return; }
    const title = songMode ? state.song.title : s.name;
    const sub = songMode ? (state.song.artist || '我的歌单') : subOf(s);
    mini.hidden = false;
    $('#mini-art').innerHTML = artInner({ name: title });
    $('#sheet-art').innerHTML = artInner({ name: title });
    $('#mini-title').textContent = title;
    $('#mini-sub').textContent = sub;
    $('#sheet-title').textContent = title;
    $('#sheet-sub').textContent = sub;
    document.body.classList.toggle('mode-song', songMode);
    $('#sheet-kicker').textContent = songMode ? '正在播放' : '正在收听';
    $('#song-progress').hidden = !songMode;
    if (!songMode) { state.lyrics = []; state.lyricIndex = -1; renderLyrics(); }
    const fav = !songMode && isFav(s.uuid);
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
  function failCurrentLine(token, reason) {
    if (token !== state.playToken || state.failing) return;
    clearWatchdog();
    if (state.mode === 'song') {
      // A song has exactly one URL: nothing to fall back to, and skipping
      // automatically could burn through the whole list on a bad network.
      state.isPlaying = false;
      renderPlayState();
      setBuffer('该音频无法播放', true);
      toast('该音频无法播放，检查链接是否有效');
      return;
    }
    const s = state.current;
    if (!s) return;
    state.failing = true;
    state.isPlaying = false;
    renderPlayState();
    const lines = linesOf(s);
    const next = state.lineIndex + 1;
    if (next < lines.length) {
      setBuffer(reason === 'timeout'
        ? ('线路 ' + (state.lineIndex + 1) + '/' + lines.length + ' 超时，切换中…')
        : ('线路 ' + (state.lineIndex + 1) + '/' + lines.length + ' 失败，正在切换…'), true);
      setTimeout(function () {
        state.failing = false;
        if (state.current === s && token === state.playToken) {
          playStation(s, state.queue, state.queueIndex, next);
        }
      }, 400);
    } else {
      // A timeout is not proof the station is dead — only that this network
      // was too slow. Never blacklist it, or a working station silently
      // disappears until "show dead" is turned on.
      const timedOut = reason === 'timeout';
      setBuffer(timedOut ? '连接超时，网络可能较慢'
        : (lines.length > 1 ? ('全部 ' + lines.length + ' 条线路都无法播放') : '这个直播流打不开'), true);
      toast(timedOut ? '网络较慢，这个台暂时没播出来' : '这个电台暂时播不了，换个台试试');
      if (!timedOut) markInvalid(s);
      state.failing = false;
    }
  }

  /** A stream can connect fine and still never produce sound (half-dead relay,
   *  stuck HLS manifest). If nothing playable arrives within PLAY_TIMEOUT we
   *  treat the line as failed and move on, which is what a listener expects. */
  function armWatchdog(token) {
    clearWatchdog();
    const limit = state.mode === 'song' ? SONG_TIMEOUT : PLAY_TIMEOUT;
    state.watchdog = setTimeout(function () {
      state.watchdog = 0;
      if (token !== state.playToken || state.failing) return;
      const audio = $('#audio');
      // Already playing, or buffered enough to start: leave it alone.
      if (!audio.paused && audio.currentTime > 0) return;
      if (audio.readyState >= 3) return;
      failCurrentLine(token, 'timeout');
    }, limit);
  }

  function clearWatchdog() {
    if (state.watchdog) {
      clearTimeout(state.watchdog);
      state.watchdog = 0;
    }
  }

  async function playStation(s, list, index, lineIndex) {
    const lines = linesOf(s);
    if (!lines.length) { toast('这个电台没有可用的直播地址'); return; }
    if (!s.valid) { toast('该电台暂时无法播放，换个台试试'); return; }
    // Leaving song mode: the player sheet switches back to radio layout.
    state.mode = 'radio';
    state.song = null;
    state.songQueue = [];
    state.songIndex = -1;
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
    armWatchdog(token);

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

  function pause() {
    clearWatchdog();
    $('#audio').pause();
  }

  function resume() {
    const audio = $('#audio');
    if (state.mode === 'song') {
      if (!state.song) { toast('先选一首歌吧'); return; }
      if (!audio.src && !state.hls) { playSong(state.song, state.songQueue, state.songIndex); return; }
      audio.play().then(function () {
        if (audio.readyState < 3) armWatchdog(state.playToken);
      }).catch(function () { toast('播放被拦截，再点一次试试'); });
      return;
    }
    if (!state.current) { toast('先选一个电台吧'); return; }
    if (!audio.src && !state.hls) { playStation(state.current, state.queue, state.queueIndex); return; }
    audio.play().catch(function () { toast('播放被拦截，再点一次试试'); });
  }

  function togglePlay() { state.isPlaying ? pause() : resume(); }

  function step(delta) {
    if (state.mode === 'song') {
      const sq = state.songQueue;
      if (!sq.length) { toast('当前没有播放列表'); return; }
      const i = (state.songIndex + delta + sq.length) % sq.length;
      playSong(sq[i], sq, i);
      return;
    }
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
    const allowed = ['stations', 'favorites', 'playlists', 'settings'];
    state.tab = allowed.indexOf(tab) >= 0 ? tab : 'stations';
    $$('.view').forEach(function (v) { v.classList.toggle('is-active', v.id === 'view-' + state.tab); });
    $$('.tab').forEach(function (b) { b.classList.toggle('is-active', b.dataset.tab === state.tab); });
    $('#main-scroll').scrollTop = 0;
    if (state.tab === 'favorites') renderFavorites();
    if (state.tab === 'playlists') renderSongs();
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

  let lastLongPress = 0;

  function bindList(el, source) {
    el.addEventListener('click', function (event) {
      // "Show more" grows the rendered prefix; indexes stay aligned with
      // listFor(), so playing by data-index keeps working.
      const more = event.target.closest('[data-more]');
      if (more) {
        const list = listFor(source);
        const shown = el.querySelectorAll('.station').length;
        paintList(el, list, source, shown + LIST_PAGE);
        return;
      }
      // A long press opens the editor; do not also start playback.
      if (Date.now() - lastLongPress < 700) return;
      const card = event.target.closest('.station');
      if (!card) return;
      const list = listFor(source);
      const s = list[Number(card.dataset.index)];
      if (!s) return;
      if (event.target.closest('[data-action="fav"]')) { event.stopPropagation(); toggleFav(s); return; }
      playStation(s, list, Number(card.dataset.index));
    });

    // Long press (or right-click on desktop) opens the station editor.
    let timer = null, moved = false, sx = 0, sy = 0;
    const cancel = function () { clearTimeout(timer); timer = null; };
    el.addEventListener('touchstart', function (e) {
      if (!e.touches || e.touches.length !== 1) return;
      const touch = e.touches[0];
      const startTarget = e.target;
      sx = touch.clientX;
      sy = touch.clientY;
      moved = false;
      cancel();
      timer = setTimeout(function () {
        if (moved) return;
        const card = startTarget && startTarget.closest ? startTarget.closest('.station') : null;
        if (!card) return;
        const s = listFor(source)[Number(card.dataset.index)];
        if (!s) return;
        lastLongPress = Date.now();
        haptic();
        openEdit(s);
      }, 550);
    }, { passive: true });
    el.addEventListener('touchmove', function (e) {
      const touch = e.touches[0];
      if (!touch) return;
      if (Math.abs(touch.clientX - sx) > 12 || Math.abs(touch.clientY - sy) > 12) {
        moved = true;
        cancel();
      }
    }, { passive: true });
    el.addEventListener('touchend', cancel, { passive: true });
    el.addEventListener('touchcancel', cancel, { passive: true });
    el.addEventListener('contextmenu', function (e) {
      const card = e.target.closest('.station');
      if (!card) return;
      e.preventDefault();
      const s = listFor(source)[Number(card.dataset.index)];
      if (s) {
        lastLongPress = Date.now();
        openEdit(s);
      }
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

    $('#btn-refresh').addEventListener('click', function () {
      loadStations(true).then(function () {
        return loadSubs();
      }).then(function () {
        renderGroups();
        refreshLists();
      }).catch(function () { /* keep whatever is on screen */ });
    });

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
    bindSongList($('#builtin-list'), 'builtin');
    bindSongList($('#mine-list'), 'mine');

    // ── playlists (v3.5) ──
    const songSearch = $('#song-search');
    songSearch.addEventListener('input', function () {
      state.songQuery = this.value;
      $('#btn-song-clear').hidden = !this.value;
      renderSongs();
    });
    $('#btn-song-clear').addEventListener('click', function () {
      songSearch.value = '';
      state.songQuery = '';
      this.hidden = true;
      renderSongs();
    });
    $('#btn-add-song').addEventListener('click', function () { openSongSheet(null); });
    $('#btn-song-save').addEventListener('click', saveSong);
    $('#btn-song-cancel').addEventListener('click', closeSongSheet);
    $('#btn-song-close').addEventListener('click', closeSongSheet);
    $('#song-sheet').addEventListener('click', function (e) {
      if (e.target === $('#song-sheet')) closeSongSheet();
    });
    ['#song-title', '#song-artist', '#song-url', '#song-lrc'].forEach(function (sel) {
      $(sel).addEventListener('keydown', function (e) {
        if (e.key === 'Enter') { e.preventDefault(); saveSong(); }
      });
    });

    const seek = $('#seek');
    seek.addEventListener('input', function () {
      setSeekFill(this.value / 10);
      const d = $('#audio').duration;
      if (isFinite(d) && d > 0) $('#time-now').textContent = fmtTime(this.value / 1000 * d);
    });
    seek.addEventListener('change', function () {
      const audio = $('#audio');
      const d = audio.duration;
      if (isFinite(d) && d > 0) audio.currentTime = this.value / 1000 * d;
    });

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

    // Sponsor: hand the link to the system browser. Inside the APK the WebView
    // would otherwise load afdian in-place and the user could never come back.
    const SPONSOR_URL = 'https://ifdian.net/a/aihua369';
    function openExternal(url) {
      if (nativeBridge && typeof nativeBridge.openUrl === 'function') {
        try { nativeBridge.openUrl(url); return; }
        catch (e) { /* bridge not ready: fall through to the web path */ }
      }
      try {
        const win = window.open(url, '_blank');
        if (win) return;
      } catch (e) { /* popup blocked */ }
      location.href = url;
    }
    $('#btn-sponsor').addEventListener('click', function () { openExternal(SPONSOR_URL); });

    // Feedback: email only.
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

    // ── subscriptions, editor, probe, export (v3.2) ──
    $('#btn-add-source').addEventListener('click', function () { addSource(); });
    $('#btn-restore').addEventListener('click', restoreHidden);
    $('#source-list').addEventListener('click', function (e) {
      const btn = e.target.closest('[data-src-action]');
      if (!btn) return;
      const row = e.target.closest('[data-source]');
      if (!row) return;
      if (btn.dataset.srcAction === 'toggle') toggleSource(row.dataset.source);
      else if (btn.dataset.srcAction === 'unlock') unlockSource(row.dataset.source);
      else removeSource(row.dataset.source);
    });

    $('#btn-probe').addEventListener('click', function () { probeAll(); });
    $('#set-dead').addEventListener('click', function (e) {
      const btn = e.target.closest('[data-dead]');
      if (!btn) return;
      state.showDead = btn.dataset.dead === 'show';
      save(DEAD_KEY, state.showDead);
      $$('#set-dead button').forEach(function (b) {
        b.classList.toggle('is-selected', b.dataset.dead === btn.dataset.dead);
      });
      refreshLists();
    });

    const exportSheet = $('#export-sheet');
    const closeExport = function () {
      exportSheet.classList.remove('is-open');
      exportSheet.setAttribute('aria-hidden', 'true');
    };
    $('#btn-export').addEventListener('click', exportRadioJson);
    $('#btn-export-copy').addEventListener('click', copyExport);
    $('#btn-export-close').addEventListener('click', closeExport);
    $('#btn-export-done').addEventListener('click', closeExport);
    exportSheet.addEventListener('click', function (e) {
      if (e.target === exportSheet) closeExport();
    });

    $('#btn-edit-save').addEventListener('click', saveEdit);
    $('#btn-edit-top').addEventListener('click', function () { moveEditing('top'); });
    $('#btn-edit-up').addEventListener('click', function () { moveEditing('up'); });
    $('#btn-edit-close').addEventListener('click', closeEdit);
    $('#btn-edit-cancel').addEventListener('click', closeEdit);
    $('#edit-sheet').addEventListener('click', function (e) {
      if (e.target === $('#edit-sheet')) closeEdit();
    });

    const inputSheet = $('#input-sheet');
    $('#btn-input-ok').addEventListener('click', function () { closeAsk($('#input-value').value); });
    $('#btn-input-cancel').addEventListener('click', function () { closeAsk(null); });
    $('#btn-input-close').addEventListener('click', function () { closeAsk(null); });
    inputSheet.addEventListener('click', function (e) {
      if (e.target === inputSheet) closeAsk(null);
    });
    $('#input-value').addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); closeAsk($('#input-value').value); }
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
      clearWatchdog();
      state.isPlaying = true;
      renderPlayState();
      if (state.mode === 'song') {
        setBuffer(state.song && state.song.artist ? state.song.artist : '正在播放');
        renderSongs();
      } else {
        setBuffer('正在直播 · LIVE');
      }
    });
    audio.addEventListener('loadedmetadata', function () {
      if (state.mode !== 'song') return;
      if (isFinite(audio.duration)) $('#time-total').textContent = fmtTime(audio.duration);
    });
    audio.addEventListener('timeupdate', function () {
      if (state.mode !== 'song') return;
      const d = audio.duration;
      if (!isFinite(d) || d <= 0) return;
      $('#seek').value = String(Math.round(audio.currentTime / d * 1000));
      setSeekFill(audio.currentTime / d * 100);
      $('#time-now').textContent = fmtTime(audio.currentTime);
      syncLyric(audio.currentTime);
    });
    audio.addEventListener('ended', function () {
      if (state.mode !== 'song') return;
      if (state.songQueue.length > 1) { step(1); return; }
      state.isPlaying = false;
      renderPlayState();
      setBuffer('播放完毕');
    });
    audio.addEventListener('canplay', function () {
      if (audio.readyState >= 3) clearWatchdog();
    });
    audio.addEventListener('waiting', function () { setBuffer('缓冲中…'); });
    audio.addEventListener('stalled', function () { setBuffer('网络有点慢，正在重连…'); });
    audio.addEventListener('pause', function () {
      state.isPlaying = false;
      renderPlayState();
      // Never paint over a failure message: "该音频无法播放" must stay readable.
      if (!state.bufferError) setBuffer('已暂停');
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
    // user layer (v3.2)
    state.sources = load(SOURCES_KEY, []);
    if (!Array.isArray(state.sources)) state.sources = [];
    state.sources = state.sources.filter(function (s) { return s && s.url; });
    seedBuiltinSources();
    state.edits = load(EDITS_KEY, {});
    if (!state.edits || typeof state.edits !== 'object') state.edits = {};
    state.hidden = load(HIDDEN_KEY, {});
    if (!state.hidden || typeof state.hidden !== 'object') state.hidden = {};
    state.order = load(ORDER_KEY, []);
    if (!Array.isArray(state.order)) state.order = [];
    state.showDead = !!load(DEAD_KEY, false);
    // playlists (v3.5)
    state.songs = load(SONGS_KEY, []);
    if (!Array.isArray(state.songs)) state.songs = [];
    state.songs = state.songs.map(makeSong).filter(function (x) { return !!x; });
    const vol = Number(load('gr_volume', 80));
    state.volume = isNaN(vol) ? 80 : Math.min(100, Math.max(0, vol));

    applyTheme();
    bindEvents();
    setupMediaSessionHandlers();
    $('#volume').value = state.volume;
    $('#audio').volume = state.volume / 100;
    updateTimerLabel();
    renderCustoms();
    renderSources();
    $$('#set-dead button').forEach(function (b) {
      b.classList.toggle('is-selected', (b.dataset.dead === 'show') === state.showDead);
    });
    renderGroups();
    refreshLists();
    renderPlayState();
    reportNativeState();
    initUpdate();
    switchTab('stations');
    registerServiceWorker();
    loadPlaylists().then(function () {
      renderSongs();
    }).catch(function () { /* the built-in list is optional */ });
    loadStations(false).then(function () {
      return loadSubs();
    }).then(function () {
      renderGroups();
      refreshLists();
    }).catch(function () { /* subscriptions are optional */ });
    detectRegion();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
