/* 爱华电台 - application logic (no framework, no build step) */
(function () {
  'use strict';

  // Radio Browser has several community mirrors. They are tried in order,
  // with the last working one promoted to the front for later calls.
  const API_HOSTS = [
    'https://de1.api.radio-browser.info',
    'https://de2.api.radio-browser.info',
    'https://all.api.radio-browser.info'
  ];
  const HLS_CDN = 'https://cdn.jsdelivr.net/npm/hls.js@1.5.17/dist/hls.min.js';
  const DASH_CDN = 'https://cdn.jsdelivr.net/npm/dashjs@4.7.4/dist/dash.all.min.js';

  // Known audio / stream file extensions. Anything else (in particular a
  // bare http://host:8000/live path) is treated as a direct stream and left
  // to the browser's <audio> element + HTTP Content-Type detection.
  const AUDIO_EXT = /\.(mp3|aac|m4a|m4b|ogg|oga|opus|flac|wav|wma|ts|mp2|mpga|aiff?)(?:[?#]|$)/i;
  const PLAYLIST_EXT = /\.(m3u8|m3u|pls|asx|wax|wvx|mpd|xml)(?:[?#]|$)/i;

  // Three top-level regions only: global hits, all of China (with province
  // sub-filters), and a compact "rest of world" curated list.
  const COUNTRIES = [
    { code: '', label: '全球热门', flag: '🔥' },
    { code: 'CN', label: '中国', flag: '🇨🇳' },
    { code: 'WORLD', label: '国外', flag: '🌍' }
  ];

  // Radio Browser stores Chinese province names in inconsistent forms
  // (Wade-Giles romanisation + modern pinyin + Chinese). Normalise them all
  // to a single standard label so they can be grouped into province chips.
  const PROVINCE_ALIAS = {
    'beijing': '北京', 'peking': '北京', '北京': '北京',
    'tianjin': '天津', 'tientsin': '天津', '天津': '天津',
    'hebei': '河北', 'hopei': '河北', '河北': '河北',
    'shanxi': '山西', 'shansi': '山西', '山西': '山西',
    'shaanxi': '陕西', 'shensi': '陕西', '陕西': '陕西',
    'inner mongolia': '内蒙古', 'innermongolia': '内蒙古', '内蒙古': '内蒙古',
    'liaoning': '辽宁', '辽宁': '辽宁', 'dalian': '辽宁', '大连': '辽宁',
    'jilin': '吉林', 'kirin': '吉林', '吉林': '吉林',
    'heilongjiang': '黑龙江', 'heilungkiang': '黑龙江', 'amur river': '黑龙江', '黑龙江': '黑龙江',
    'shanghai': '上海', '上海': '上海',
    'jiangsu': '江苏', 'kiangsu': '江苏', 'kiangsu': '江苏', '江苏': '江苏',
    'zhejiang': '浙江', 'chekiang': '浙江', '浙江': '浙江',
    'anhui': '安徽', 'anhwei': '安徽', '安徽': '安徽',
    'fujian': '福建', 'fukien': '福建', '福建': '福建',
    'jiangxi': '江西', 'kiangsi': '江西', '江西': '江西',
    'shandong': '山东', 'shantung': '山东', '山东': '山东',
    'henan': '河南', 'honan': '河南', '河南': '河南',
    'hubei': '湖北', 'hupei': '湖北', '湖北': '湖北',
    'hunan': '湖南', '湖南': '湖南', 'hun': '湖南',
    'guangdong': '广东', 'kwangtung': '广东', '广东': '广东', 'guangzhou': '广东', 'cantoon': '广东',
    'guangxi': '广西', 'kwangsi': '广西', '广西': '广西',
    'hainan': '海南', '海南': '海南',
    'chongqing': '重庆', 'chungking': '重庆', '重庆': '重庆',
    'sichuan': '四川', 'szechuan': '四川', '四川': '四川',
    'guizhou': '贵州', 'kweichow': '贵州', '贵州': '贵州',
    'yunnan': '云南', '云南': '云南',
    'tibet': '西藏', '西藏': '西藏', 'xizang': '西藏',
    'gansu': '甘肃', 'kansu': '甘肃', '甘肃': '甘肃',
    'qinghai': '青海', 'tsinghai': '青海', '青海': '青海',
    'ningxia': '宁夏', 'ningsia': '宁夏', '宁夏': '宁夏',
    'xinjiang': '新疆', 'sinkiang': '新疆', '新疆': '新疆',
    'hong kong': '香港', 'hongkong': '香港', '香港': '香港',
    'macau': '澳门', 'macao': '澳门', '澳门': '澳门',
    'taiwan': '台湾', '台湾': '台湾'
  };

  function provinceOf(state) {
    const key = String(state || '').trim().toLowerCase();
    return PROVINCE_ALIAS[key] || '';
  }

  // Mainland China + HK / Macao / Taiwan all belong to the "中国" region.
  const CN_CODES = { CN: 1, HK: 1, MO: 1, TW: 1 };

  const TAGS = [
    ['jazz', '爵士'], ['rock', '摇滚'], ['pop', '流行'], ['classical', '古典'],
    ['electronic', '电子'], ['dance', '舞曲'], ['techno', '科技舞曲'], ['house', '浩室'],
    ['hiphop', '嘻哈'], ['chill', '放松'], ['ambient', '氛围'], ['lofi', '低保真'],
    ['news', '新闻'], ['talk', '谈话'], ['sports', '体育'], ['blues', '蓝调'],
    ['country', '乡村'], ['folk', '民谣'], ['reggae', '雷鬼'], ['latin', '拉丁'],
    ['soul', '灵魂乐'], ['metal', '金属'], ['indie', '独立'], ['world', '世界音乐'],
    ['instrumental', '纯音乐'], ['trance', '出神'], ['salsa', '萨尔萨'], ['oldies', '老歌'],
    ['80s', '八十年代'], ['90s', '九十年代'], ['gospel', '福音'], ['comedy', '喜剧']
  ];

  const SUGGESTS = ['BBC', 'Jazz', 'Radio Paradise', 'Chill', 'Classic Vinyl', 'News', 'Lo-Fi', 'KEXP'];

  const $ = (sel, root) => (root || document).querySelector(sel);
  const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));

  const state = {
    tab: 'discover',
    activeHost: API_HOSTS[0],
    discover: { country: '', tag: '', province: '', offset: 0, stations: [], loading: false, controller: null },
    cnPool: null,        // cached mainland/HK/MO/TW stations for province filtering
    cnPoolLoading: false,
    worldPool: null,     // cached curated overseas list
    search: { mode: 'name', stations: [], loading: false, controller: null, timer: null },
    favorites: [],
    customs: [],
    settings: { theme: 'dark', unsafe: false },
    current: null,
    queue: [],
    queueIndex: -1,
    isPlaying: false,
    hls: null,
    dash: null,
    sleepTimer: null,
    sleepTick: null,
    sleepEnd: 0,
    volume: 80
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
    toastTimer = setTimeout(function () { el.classList.remove('is-visible'); }, 2400);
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

  // Called from Java via WebView.evaluateJavascript() for notification and
  // headset-button actions.
  window.GlobalRadioControl = {
    play: function () { resume(); },
    pause: function () { pause(); },
    next: function () { step(1); },
    prev: function () { step(-1); },
    stop: function () { pause(); }
  };

  /* ── Data source ──────────────────────────────────────── */

  async function api(path, params, signal) {
    const query = new URLSearchParams();
    Object.keys(params || {}).forEach(function (key) {
      const v = params[key];
      if (v !== undefined && v !== null && v !== '') query.set(key, String(v));
    });
    let lastError = new Error('数据源不可用');

    const hosts = [state.activeHost].concat(API_HOSTS.filter(function (h) { return h !== state.activeHost; }));
    for (const host of hosts) {
      try {
        const ctrl = new AbortController();
        const timer = setTimeout(function () { ctrl.abort(); }, 9000);
        if (signal) signal.addEventListener('abort', function () { ctrl.abort(); }, { once: true });
        const res = await fetch(host + '/json/' + path + '?' + query.toString(), { signal: ctrl.signal });
        clearTimeout(timer);
        if (!res.ok) throw new Error('HTTP ' + res.status);
        const data = await res.json();
        state.activeHost = host;
        return data;
      } catch (e) {
        lastError = e;
        if (signal && signal.aborted) throw e;
      }
    }
    throw lastError;
  }

  async function searchStations(extra, signal) {
    const params = Object.assign({ hidebroken: 'true', limit: 40 }, extra || {});
    // Browsers block http:// audio on https:// pages. Ask the API for
    // HTTPS-only streams unless the user explicitly opts into unsafe ones.
    if (!state.settings.unsafe) params.is_https = 'true';
    const raw = await api('stations/search', params, signal);
    return Array.isArray(raw) ? raw : [];
  }

  function registerClick(uuid) {
    if (!uuid) return;
    try {
      fetch(state.activeHost + '/json/url/' + encodeURIComponent(uuid), { method: 'POST', mode: 'cors' })
        .catch(function () { /* click counting is best-effort */ });
    } catch (e) { /* ignore */ }
  }

  function normalize(item) {
    return {
      uuid: item.stationuuid || '',
      name: String(item.name || '未知电台').trim().slice(0, 90),
      url: item.url_resolved || item.url || '',
      favicon: /^https:\/\//i.test(item.favicon || '') ? item.favicon : '',
      country: item.country || '',
      countrycode: item.countrycode || '',
      state: item.state || '',
      language: item.language || '',
      tags: String(item.tags || '').split(',').map(function (t) { return t.trim(); })
        .filter(Boolean).slice(0, 4),
      codec: item.codec || '',
      bitrate: Number(item.bitrate) || 0,
      hls: Number(item.hls) || 0,
      votes: Number(item.votes) || 0,
      homepage: /^https?:\/\//i.test(item.homepage || '') ? item.homepage : ''
    };
  }

  function isValid(s) {
    if (!s.url) return false;
    if (!state.settings.unsafe && !/^https:\/\//i.test(s.url)) return false;
    return true;
  }

  function subOf(s) {
    const parts = [];
    if (s.country) parts.push(s.country);
    if (s.state && s.state !== s.country) parts.push(s.state);
    if (s.tags.length) parts.push(s.tags.slice(0, 2).join(' · '));
    return parts.join(' · ') || s.language || '网络电台';
  }

  /* ── Rendering ────────────────────────────────────────── */

  function artInner(s) {
    const hue = hashHue(s.name || 'radio');
    const bg = 'linear-gradient(140deg, hsl(' + hue + ' 40% 42%), hsl(' + ((hue + 42) % 360) + ' 38% 22%))';
    const letter = esc((s.name || '?').trim().charAt(0).toUpperCase() || '?');
    const image = s.favicon
      ? '<img src="' + esc(s.favicon) + '" alt="" loading="lazy" referrerpolicy="no-referrer" style="z-index:2" onerror="this.remove()">'
      : '';
    return '<span style="position:absolute;inset:0;z-index:0;background:' + bg + '"></span>' +
      '<span style="position:relative;z-index:1">' + letter + '</span>' + image;
  }

  function isFav(uuid) {
    return state.favorites.some(function (f) { return f.uuid === uuid; });
  }

  function stationCard(s, index, source) {
    const playing = state.current && state.current.uuid === s.uuid;
    const fav = isFav(s.uuid);
    const unsafe = !/^https:\/\//i.test(s.url);
    return '<div class="station' + (playing ? ' is-playing' : '') + '" data-index="' + index + '" data-source="' + source + '">' +
      '<div class="art art-sm">' + artInner(s) + '</div>' +
      '<div class="station-body">' +
        '<span class="station-name">' + esc(s.name) + '</span>' +
        '<span class="station-sub">' + esc(subOf(s)) + '</span>' +
        '<div class="station-meta">' +
          (playing ? '<span class="badge is-live">播放中</span>' : '') +
          (s.countrycode ? '<span class="badge">' + esc(s.countrycode) + '</span>' : '') +
          (s.codec ? '<span class="badge">' + esc(s.codec) + '</span>' : '') +
          (s.bitrate ? '<span class="badge">' + s.bitrate + ' kbps</span>' : '') +
          (s.custom ? '<span class="badge is-live">我的源</span>' : '') +
          (unsafe ? '<span class="badge is-warn">HTTP 可能受限</span>' : '') +
        '</div>' +
      '</div>' +
      '<div class="station-actions">' +
        '<button class="icon-btn' + (fav ? ' is-fav' : '') + '" data-action="fav" aria-label="收藏">' +
          '<svg class="' + (fav ? 'is-solid' : '') + '"><use href="#i-heart"/></svg></button>' +
        '<button class="icon-btn" data-action="play" aria-label="播放">' +
          '<svg class="is-solid"><use href="#i-play"/></svg></button>' +
      '</div>' +
    '</div>';
  }

  function emptyHtml(icon, title, text) {
    return '<div class="empty"><svg><use href="#' + icon + '"/></svg><strong>' + esc(title) + '</strong>' +
      '<p>' + text + '</p></div>';
  }

  function skeletonHtml() {
    let out = '';
    for (let i = 0; i < 6; i++) {
      out += '<div class="skeleton"><div class="sk-art"></div><div style="flex:1">' +
        '<div class="sk-line w1"></div><div class="sk-line w2"></div></div></div>';
    }
    return out;
  }

  function renderStationList(el, list, source) {
    if (!list.length) {
      el.innerHTML = emptyHtml('i-broadcast', '这里还没有电台',
        source === 'favorites' ? '点击电台卡片上的爱心，就能把它收藏到这里。' : '换个筛选条件，或者稍后再试试。');
      return;
    }
    el.innerHTML = list.map(function (s, i) { return stationCard(s, i, source); }).join('');
  }

  function renderError(el, err, retry) {
    el.innerHTML = emptyHtml('i-globe', '没能连上电台数据源',
      esc((err && err.message) || '未知错误') + '<br>检查网络后重试。') +
      '<button class="load-more" type="button" data-retry>重新加载</button>';
    const btn = $('[data-retry]', el);
    if (btn) btn.addEventListener('click', retry);
  }

  function setBuffer(text, isError) {
    const el = $('#buffer-state');
    el.textContent = text;
    el.classList.toggle('is-error', !!isError);
  }

  /* ── Discover ─────────────────────────────────────────── */

  function updateDiscoverTitle() {
    const d = state.discover;
    let title = '全球热门电台';
    if (d.country === 'CN') {
      title = d.province ? (d.province + '电台') : '中国电台';
    } else if (d.country === 'WORLD') {
      title = '国外精选电台';
    } else if (d.country) {
      const c = COUNTRIES.find(function (x) { return x.code === d.country; });
      title = (c ? c.label : d.country) + '热门电台';
    }
    if (!d.country && d.tag) {
      const t = TAGS.find(function (x) { return x[0] === d.tag; });
      title = (t ? t[1] : d.tag) + '电台';
    }
    $('#discover-title').textContent = title;
  }

  // Load every mainland/HK/Macao/Taiwan station into a local pool once, then
  // let province chips filter it instantly without further network calls.
  async function loadChinaPool(signal) {
    if (state.cnPool) return state.cnPool;
    state.cnPoolLoading = true;
    const el = $('#discover-list');
    el.innerHTML = skeletonHtml();
    try {
      const codes = ['CN', 'HK', 'MO', 'TW'];
      const batches = await Promise.all(codes.map(function (code) {
        return searchStations({ countrycode: code, order: 'votes', reverse: 'true', limit: 250 }, signal)
          .catch(function () { return []; });
      }));
      const seen = {};
      const pool = [];
      batches.forEach(function (batch) {
        batch.map(normalize).filter(isValid).forEach(function (s) {
          if (!s.uuid && s.url) s.uuid = 'url:' + s.url;
          const key = s.uuid || s.url;
          if (!key || seen[key]) return;
          seen[key] = 1;
          pool.push(s);
        });
      });
      pool.sort(function (a, b) { return b.votes - a.votes; });
      state.cnPool = pool;
      renderProvinceChips();
      return pool;
    } finally {
      state.cnPoolLoading = false;
    }
  }

  // Curated overseas list: ALL Chinese-language stations outside China,
  // plus at most 10 of the most-voted English stations. Merged and deduped.
  async function loadWorldPool(signal) {
    if (state.worldPool) return state.worldPool;
    const el = $('#discover-list');
    el.innerHTML = skeletonHtml();
    const [zhRaw, enRaw] = await Promise.all([
      searchStations({ language: 'chinese', order: 'votes', reverse: 'true', limit: 200 }, signal)
        .catch(function () { return []; }),
      searchStations({ language: 'english', order: 'votes', reverse: 'true', limit: 10 }, signal)
        .catch(function () { return []; })
    ]);
    const seen = {};
    const pool = [];
    const add = function (s) {
      if (!key(s)) return;
      if (seen[s.uuid || s.url]) return;
      seen[s.uuid || s.url] = 1;
      s.overseas = true;
      pool.push(s);
    };
    const key = function (s) { return s.uuid || s.url; };
    // Chinese stations: keep all that are outside the China region.
    zhRaw.map(normalize).filter(isValid).forEach(function (s) {
      if (!CN_CODES[s.countrycode]) add(s);
    });
    // English stations: only the most popular 10.
    enRaw.map(normalize).filter(isValid).slice(0, 10).forEach(add);
    pool.sort(function (a, b) { return b.votes - a.votes; });
    state.worldPool = pool;
    return pool;
  }

  function renderProvinceChips() {
    const wrap = $('#province-chips-wrap');
    if (!wrap) return;
    if (state.discover.country !== 'CN' || !state.cnPool) { wrap.hidden = true; return; }
    const counts = {};
    state.cnPool.forEach(function (s) {
      const p = provinceOf(s.state);
      if (p) counts[p] = (counts[p] || 0) + 1;
    });
    const provinces = Object.keys(counts).sort(function (a, b) {
      return counts[b] - counts[a] || a.localeCompare(b, 'zh');
    });
    wrap.hidden = false;
    $('#province-chips').innerHTML =
      '<button class="chip' + (state.discover.province ? '' : ' is-selected') +
      '" data-province="" type="button">全部省份</button>' +
      provinces.map(function (p) {
        return '<button class="chip' + (state.discover.province === p ? ' is-selected' : '') +
          '" data-province="' + esc(p) + '" type="button">' + esc(p) + '</button>';
      }).join('');
  }

  async function loadDiscover(reset, forcedOffset) {
    const d = state.discover;
    if (d.controller) d.controller.abort();
    const ctrl = new AbortController();
    d.controller = ctrl;
    const el = $('#discover-list');
    if (reset) { d.stations = []; el.innerHTML = skeletonHtml(); }
    d.offset = forcedOffset != null ? forcedOffset : (reset ? 0 : d.offset);
    d.loading = true;
    updateDiscoverTitle();

    const moreBtn = $('#btn-load-more');
    moreBtn.hidden = true;

    try {
      if (d.country === 'CN') {
        // China: load all domestic stations once, filter locally by province.
        const pool = await loadChinaPool(ctrl.signal);
        if (ctrl.signal.aborted) return;
        d.stations = d.province
          ? pool.filter(function (s) { return provinceOf(s.state) === d.province; })
          : pool;
      } else if (d.country === 'WORLD') {
        // Overseas: curated compact list.
        const pool = await loadWorldPool(ctrl.signal);
        if (ctrl.signal.aborted) return;
        d.stations = pool;
      } else {
        // Global: paged by click count.
        const extra = {
          order: d.tag ? 'votes' : 'clickcount',
          reverse: 'true', limit: 40, offset: d.offset
        };
        if (d.tag) extra.tag = d.tag;
        const raw = await searchStations(extra, ctrl.signal);
        if (ctrl.signal.aborted) return;
        const list = raw.map(normalize).filter(isValid);
        d.stations = reset ? list : d.stations.concat(list);
        d.offset += raw.length;
        moreBtn.hidden = raw.length < 40 || d.stations.length >= 200;
      }
      renderStationList(el, d.stations, 'discover');
    } catch (e) {
      if (ctrl.signal.aborted) return;
      renderError(el, e, function () { loadDiscover(true); });
    } finally {
      if (d.controller === ctrl) { d.loading = false; d.controller = null; }
    }
  }

  /* ── Search ───────────────────────────────────────────── */

  async function runSearch() {
    const input = $('#search-input');
    const query = input.value.trim();
    const el = $('#search-list');
    const hint = $('#search-hint');

    if (state.search.controller) state.search.controller.abort();
    if (!query) {
      state.search.stations = [];
      el.innerHTML = '';
      hint.textContent = '输入关键词开始搜索，或从下方热门推荐里挑一个。';
      return;
    }

    const keyMap = { name: 'name', tag: 'tag', country: 'country', language: 'language' };
    const key = keyMap[state.search.mode] || 'name';
    const ctrl = new AbortController();
    state.search.controller = ctrl;
    el.innerHTML = skeletonHtml();
    hint.textContent = '正在搜索「' + query + '」…';

    try {
      const raw = await searchStations({ [key]: query, order: 'votes', reverse: 'true', limit: 50 }, ctrl.signal);
      if (ctrl.signal.aborted) return;
      state.search.stations = raw.map(normalize).filter(isValid);
      hint.textContent = '找到 ' + state.search.stations.length + ' 个电台';
      renderStationList(el, state.search.stations, 'search');
    } catch (e) {
      if (ctrl.signal.aborted) return;
      hint.textContent = '搜索失败';
      renderError(el, e, runSearch);
    }
  }

  /* ── Favorites ────────────────────────────────────────── */

  function renderFavorites() {
    $('#fav-count').textContent = state.favorites.length + ' 个电台';
    renderStationList($('#fav-list'), state.favorites, 'favorites');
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

  /* ── Custom live streams ─────────────────────────────── */

  // Determine how a stream URL must be handled:
  //   hls      -> .m3u8, handled by hls.js / native HLS
  //   dash     -> .mpd, handled by dash.js
  //   playlist -> .m3u / .pls / .asx, fetch + parse to a real stream URL
  //   direct   -> audio files and extension-less Icecast/Shoutcast streams
  function detectKind(url) {
    const u = String(url || '').split(/[?#]/)[0];
    if (/\.m3u8$/i.test(u)) return 'hls';
    if (/\.mpd$/i.test(u)) return 'dash';
    if (/\.(m3u|pls|asx|wax|wvx)$/i.test(u)) return 'playlist';
    return 'direct';
  }

  const KIND_LABEL = {
    hls: 'HLS .m3u8', dash: 'DASH .mpd', playlist: '播放列表', direct: '音频流'
  };

  function makeCustom(name, url) {
    const clean = String(url).trim();
    const kind = detectKind(clean);
    return {
      uuid: 'custom:' + clean,
      name: String(name).trim().slice(0, 60),
      url: clean,
      kind: kind,
      hls: kind === 'hls' ? 1 : 0,
      favicon: '', country: '', countrycode: '', state: '', language: '',
      tags: ['我的直播源'], codec: '', bitrate: 0,
      votes: 0, homepage: '', custom: true
    };
  }

  function customValid(url) {
    return /^(https?:\/\/)/i.test(url) && !/[\s<>"']/.test(url);
  }

  // Fetch a plain-text playlist and pull out the first stream URL inside it.
  // m3u: first non-comment line. pls: first File1= entry. asx: <location> url.
  // Relative URLs are resolved against the playlist's own URL.
  async function resolvePlaylist(playlistUrl, streamUrl) {
    let resp;
    try {
      resp = await fetch(playlistUrl, { cache: 'no-store' });
    } catch (e) {
      throw new Error('无法读取播放列表（可能是网络或跨域限制）');
    }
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
      // m3u / m3u8: first non-empty, non-comment line
      const lines = text.split(/\r?\n/);
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i].trim();
        if (line && line.charAt(0) !== '#') { found = line; break; }
      }
    }
    if (!found) throw new Error('播放列表里没有可用的流地址');
    // Resolve relative entries against the playlist URL.
    try { found = new URL(found, playlistUrl).href; } catch (e) { /* keep as-is */ }
    return found || streamUrl;
  }

  function addCustom() {
    const nameEl = $('#custom-name');
    const urlEl = $('#custom-url');
    const name = nameEl.value.trim();
    const url = urlEl.value.trim();
    if (!name) { toast('请填写电台名称'); nameEl.focus(); return; }
    if (!customValid(url)) { toast('请填写有效的 http(s) 直播地址'); urlEl.focus(); return; }
    if (state.customs.some(function (c) { return c.url === url; })) { toast('这个直播源已经添加过了'); return; }

    const s = makeCustom(name, url);
    state.customs.unshift(s);
    state.favorites.unshift(s);
    save('gr_customs', state.customs);
    save('gr_favorites', state.favorites);
    nameEl.value = '';
    urlEl.value = '';
    renderCustoms();
    refreshLists();
    haptic();
    toast('已添加「' + s.name + '」，可在收藏里播放');
  }

  function removeCustom(uuid) {
    state.customs = state.customs.filter(function (c) { return c.uuid !== uuid; });
    state.favorites = state.favorites.filter(function (f) { return f.uuid !== uuid; });
    save('gr_customs', state.customs);
    save('gr_favorites', state.favorites);
    renderCustoms();
    refreshLists();
    toast('已删除该直播源');
  }

  function hostOf(url) {
    try {
      const h = new URL(url).hostname.replace(/^www\./, '');
      return h.slice(0, 40) || '导入电台';
    } catch (e) { return '导入电台'; }
  }

  // Parse a plain-text subscription file. Each non-empty line is one entry:
  //   URL | 名称,URL | 名称;URL | 名称|URL | 名称 URL
  //   #EXTINF:-1,名称  followed by a URL line (standard M3U)
  // Lines starting with # (other than #EXTINF) are comments.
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

  async function importSubscriptions(file) {
    if (!file) return;
    let text;
    try { text = await file.text(); }
    catch (e) { toast('读取文件失败，请重试'); return; }
    const entries = parseSubscriptionText(text);
    if (!entries.length) { toast('文件里没有找到有效的直播地址'); return; }
    let added = 0, skipped = 0;
    const existing = {};
    state.customs.forEach(function (c) { existing[c.url] = true; });
    entries.forEach(function (entry) {
      if (existing[entry.url]) { skipped++; return; }
      existing[entry.url] = true;
      const s = makeCustom(entry.name, entry.url);
      state.customs.unshift(s);
      state.favorites.unshift(s);
      added++;
    });
    if (added) {
      save('gr_customs', state.customs);
      save('gr_favorites', state.favorites);
      renderCustoms();
      refreshLists();
      haptic();
    }
    toast('导入完成：新增 ' + added + ' 个' + (skipped ? '，跳过重复 ' + skipped + ' 个' : ''));
  }

  function renderCustoms() {
    const el = $('#custom-list');
    if (!el) return;
    if (!state.customs.length) {
      el.innerHTML = '<p class="setting-hint">还没有添加直播源。填入名称和直播地址，保存后会出现在「收藏」里。</p>';
      return;
    }
    el.innerHTML = state.customs.map(function (c) {
      const kind = c.kind || detectKind(c.url);
      return '<div class="custom-item">' +
        '<div class="custom-info"><strong>' + esc(c.name) +
          ' <span class="kind-tag">' + esc(KIND_LABEL[kind] || '音频流') + '</span></strong><small>' + esc(c.url) + '</small></div>' +
        '<button class="icon-btn" data-remove="' + esc(c.uuid) + '" type="button" aria-label="删除">' +
          '<svg><use href="#i-x"/></svg></button>' +
      '</div>';
    }).join('');
  }

  function refreshLists() {
    const scroll = $('#main-scroll').scrollTop;
    if (state.discover.stations.length) renderStationList($('#discover-list'), state.discover.stations, 'discover');
    if (state.search.stations.length) renderStationList($('#search-list'), state.search.stations, 'search');
    renderFavorites();
    renderCurrent();
    $('#main-scroll').scrollTop = scroll;
  }

  /* ── Player ───────────────────────────────────────────── */

  function isHlsStream(s) {
    return s.hls === 1 || /\.m3u8(\?|$)/i.test(s.url);
  }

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

  async function attachHls(url, audio) {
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
        if (data && data.fatal) setBuffer('该直播流暂时无法播放，换一台试试', true);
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
      // Very old browsers / blocked CDN: let the element try the URL directly.
      audio.src = url;
    }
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
    $('#sheet-tags').innerHTML = s.tags.slice(0, 4).map(function (t) {
      return '<span class="badge">' + esc(t) + '</span>';
    }).join('') + (s.homepage ? '<span class="badge">直播</span>' : '');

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

  async function playStation(s, list, index) {
    if (!s || !s.url) { toast('这个电台没有可用的直播地址'); return; }
    state.queue = (list && list.length) ? list : [s];
    state.queueIndex = index >= 0 ? index : 0;
    state.current = s;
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
    setBuffer('正在连接直播流…');

    try {
      let kind = s.kind || detectKind(s.url);
      let streamUrl = s.url;
      // Playlist files (.m3u/.pls/.asx) point at the real audio stream; fetch
      // and unwrap them first. The URL inside may itself be HLS (.m3u8).
      if (kind === 'playlist') {
        setBuffer('正在解析播放列表…');
        streamUrl = await resolvePlaylist(s.url, s.url);
        kind = detectKind(streamUrl);
      }
      if (kind === 'hls') await attachHls(streamUrl, audio);
      else if (kind === 'dash') await attachDash(streamUrl, audio);
      else audio.src = streamUrl;
      audio.volume = state.volume / 100;
      await audio.play();
    } catch (e) {
      const msg = (e && e.message) ? e.message : '';
      setBuffer(msg ? ('无法播放：' + msg) : '无法播放：流地址失效或被浏览器拦截', true);
      toast('这个电台暂时播不了，换一台试试');
    }
    registerClick(s.uuid);
  }

  function pause() { $('#audio').pause(); }

  function resume() {
    const audio = $('#audio');
    if (!state.current) { toast('先选一个电台吧'); return; }
    if (!audio.src && !state.hls) { playStation(state.current, state.queue, state.queueIndex); return; }
    audio.play().catch(function () { toast('播放被浏览器拦截，再点一次试试'); });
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
    const left = Math.max(0, Math.ceil((state.sleepEnd - Date.now()) / 60000));
    label.textContent = left + ' 分钟';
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
        $$('#timer-menu button').forEach(function (b) {
          b.classList.toggle('is-selected', Number(b.dataset.minutes) === 0);
        });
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
    const allowed = ['discover', 'search', 'favorites', 'settings'];
    state.tab = allowed.indexOf(tab) >= 0 ? tab : 'discover';
    $$('.view').forEach(function (v) { v.classList.toggle('is-active', v.id === 'view-' + state.tab); });
    $$('.tab').forEach(function (b) { b.classList.toggle('is-active', b.dataset.tab === state.tab); });
    $('#main-scroll').scrollTop = 0;
    if (state.tab === 'favorites') renderFavorites();
    if (state.tab === 'search') setTimeout(function () { $('#search-input').focus(); }, 260);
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

  function buildChips() {
    $('#country-chips').innerHTML = COUNTRIES.map(function (c, i) {
      return '<button class="chip' + (i === 0 ? ' is-selected' : '') + '" data-code="' + c.code +
        '" type="button">' + c.flag + ' ' + esc(c.label) + '</button>';
    }).join('');
    $('#tag-chips').innerHTML = TAGS.map(function (t) {
      return '<button class="chip" data-tag="' + esc(t[0]) + '" type="button">' + esc(t[1]) + '</button>';
    }).join('');
    $('#suggest-chips').innerHTML = SUGGESTS.map(function (q) {
      return '<button class="chip" data-q="' + esc(q) + '" type="button">' + esc(q) + '</button>';
    }).join('');
    $$('#wave i').forEach(function (bar, i) {
      bar.style.animationDelay = ((i % 7) * 0.09).toFixed(2) + 's';
      bar.style.animationDuration = (0.72 + (i % 5) * 0.13).toFixed(2) + 's';
    });
  }

  function listFor(source) {
    if (source === 'discover') return state.discover.stations;
    if (source === 'search') return state.search.stations;
    return state.favorites;
  }

  function bindList(el, source) {
    el.addEventListener('click', function (event) {
      const card = event.target.closest('.station');
      if (!card) return;
      const list = listFor(source);
      const index = Number(card.dataset.index);
      const s = list[index];
      if (!s) return;
      if (event.target.closest('[data-action="fav"]')) { event.stopPropagation(); toggleFav(s); return; }
      playStation(s, list, index);
    });
  }

  function bindEvents() {
    $('#tab-bar').addEventListener('click', function (e) {
      const btn = e.target.closest('.tab');
      if (btn) switchTab(btn.dataset.tab);
    });
    $('#btn-settings').addEventListener('click', function () { switchTab('settings'); });
    $('#discover-search').addEventListener('click', function () { switchTab('search'); });

    $('#country-chips').addEventListener('click', function (e) {
      const chip = e.target.closest('[data-code]');
      if (!chip) return;
      $$('#country-chips .chip').forEach(function (c) { c.classList.remove('is-selected'); });
      chip.classList.add('is-selected');
      state.discover.country = chip.dataset.code;
      state.discover.province = '';
      $$('#tag-chips .chip').forEach(function (c) { c.classList.remove('is-selected'); });
      state.discover.tag = '';
      renderProvinceChips();
      loadDiscover(true);
    });

    $('#province-chips').addEventListener('click', function (e) {
      const chip = e.target.closest('[data-province]');
      if (!chip) return;
      $$('#province-chips .chip').forEach(function (c) { c.classList.remove('is-selected'); });
      chip.classList.add('is-selected');
      state.discover.province = chip.dataset.province;
      loadDiscover(true);
    });

    $('#tag-chips').addEventListener('click', function (e) {
      const chip = e.target.closest('[data-tag]');
      if (!chip) return;
      const already = chip.classList.contains('is-selected');
      $$('#tag-chips .chip').forEach(function (c) { c.classList.remove('is-selected'); });
      if (!already) { chip.classList.add('is-selected'); state.discover.tag = chip.dataset.tag; }
      else state.discover.tag = '';
      $$('#country-chips .chip').forEach(function (c) { c.classList.remove('is-selected'); });
      if (!state.discover.tag) $('#country-chips .chip').classList.add('is-selected');
      state.discover.country = '';
      state.discover.province = '';
      renderProvinceChips();
      loadDiscover(true);
    });

    $('#btn-refresh').addEventListener('click', function () {
      if (state.discover.country === 'CN' || state.discover.country === 'WORLD') {
        toast('按地区浏览的电台列表不随机刷新');
        return;
      }
      loadDiscover(true, Math.floor(Math.random() * 8) * 40);
      toast('换了一批电台');
    });
    $('#btn-load-more').addEventListener('click', function () { loadDiscover(false); });

    $('#filter-chips').addEventListener('click', function (e) {
      const chip = e.target.closest('[data-mode]');
      if (!chip) return;
      $$('#filter-chips .chip').forEach(function (c) { c.classList.remove('is-selected'); });
      chip.classList.add('is-selected');
      state.search.mode = chip.dataset.mode;
      if ($('#search-input').value.trim()) runSearch();
    });

    $('#suggest-chips').addEventListener('click', function (e) {
      const chip = e.target.closest('[data-q]');
      if (!chip) return;
      $('#search-input').value = chip.dataset.q;
      $('#btn-search-clear').hidden = false;
      state.search.mode = 'name';
      $$('#filter-chips .chip').forEach(function (c) {
        c.classList.toggle('is-selected', c.dataset.mode === 'name');
      });
      runSearch();
    });

    $('#search-input').addEventListener('input', function () {
      $('#btn-search-clear').hidden = !this.value;
      clearTimeout(state.search.timer);
      state.search.timer = setTimeout(runSearch, 430);
    });
    $('#search-input').addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); clearTimeout(state.search.timer); runSearch(); this.blur(); }
    });
    $('#btn-search-clear').addEventListener('click', function () {
      $('#search-input').value = '';
      this.hidden = true;
      runSearch();
      $('#search-input').focus();
    });

    ['#discover-list', '#search-list', '#fav-list'].forEach(function (sel) {
      bindList($(sel), sel.replace('#', '').replace('-list', ''));
    });

    // Player controls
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
      const menu = $('#timer-menu');
      menu.hidden = !menu.hidden;
    });
    $('#btn-timer-shortcut').addEventListener('click', function () {
      switchTab('discover');
      openSheet(true);
      $('#timer-menu').hidden = false;
    });
    $('#timer-menu').addEventListener('click', function (e) {
      const btn = e.target.closest('[data-minutes]');
      if (!btn) return;
      setSleep(Number(btn.dataset.minutes));
      $('#timer-menu').hidden = true;
    });

    $('#sheet-share').addEventListener('click', async function () {
      const s = state.current;
      if (!s) { toast('还没有正在播放的电台'); return; }
      const text = '正在爱华电台收听 ' + s.name;
      if (navigator.share) {
        try { await navigator.share({ title: '爱华电台', text: text, url: location.href }); }
        catch (e) { /* user cancelled */ }
      } else {
        try { await navigator.clipboard.writeText(text + ' ' + s.url); toast('已复制电台信息'); }
        catch (e) { toast('当前浏览器不支持分享'); }
      }
    });

    // Audio element events
    const audio = $('#audio');
    audio.addEventListener('playing', function () {
      state.isPlaying = true;
      renderPlayState();
      setBuffer('正在直播 · ' + (state.current && state.current.codec ? state.current.codec : 'LIVE'));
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
      state.isPlaying = false;
      renderPlayState();
      setBuffer('这个流打不开，试试其它电台', true);
    });

    // Settings
    $('#set-theme').addEventListener('click', function (e) {
      const btn = e.target.closest('[data-theme]');
      if (!btn) return;
      state.settings.theme = btn.dataset.theme;
      save('gr_settings', state.settings);
      applyTheme();
    });
    // Custom live streams
    $('#btn-custom-add').addEventListener('click', addCustom);
    const fileInput = $('#custom-file');
    if (fileInput) {
      $('#btn-import-file').addEventListener('click', function () { fileInput.click(); });
      fileInput.addEventListener('change', function () {
        const f = fileInput.files && fileInput.files[0];
        if (f) importSubscriptions(f);
        fileInput.value = '';
      });
    }
    $('#custom-url').addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); addCustom(); }
    });
    $('#custom-list').addEventListener('click', function (e) {
      const btn = e.target.closest('[data-remove]');
      if (btn) removeCustom(btn.dataset.remove);
    });

    $('#set-unsafe').addEventListener('change', function () {
      state.settings.unsafe = this.checked;
      save('gr_settings', state.settings);
      toast(this.checked ? '已显示 HTTP 电台，部分可能无法播放' : '只显示 HTTPS 电台');
      loadDiscover(true);
      if ($('#search-input').value.trim()) runSearch();
    });
    $('#btn-test-api').addEventListener('click', async function () {
      $('#api-status').textContent = '检测中…';
      const t0 = Date.now();
      try {
        await searchStations({ limit: 1, order: 'votes', reverse: 'true' });
        $('#api-status').textContent = '正常 · ' + (Date.now() - t0) + ' ms · ' +
          state.activeHost.replace('https://', '').split('/')[0];
        toast('电台数据源连接正常');
      } catch (e) {
        $('#api-status').textContent = '连接失败：' + ((e && e.message) || '未知错误');
        toast('数据源暂时不可用');
      }
    });
    $('#btn-clear-cache').addEventListener('click', async function () {
      try {
        if (window.caches) {
          const keys = await caches.keys();
          await Promise.all(keys.map(function (k) { return caches.delete(k); }));
        }
        toast('离线缓存已清除');
      } catch (e) { toast('清除失败'); }
    });

    // Swipe the player sheet down to close it.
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
      if (e.code === 'Space' && state.tab !== 'search' && e.target === document.body) {
        e.preventDefault(); togglePlay();
      }
    });
  }

  function registerServiceWorker() {
    // The native Android shell already bundles every asset inside the APK.
    if (window.GlobalRadioNative) return;
    if ('serviceWorker' in navigator && location.protocol !== 'file:') {
      window.addEventListener('load', function () {
        navigator.serviceWorker.register('./sw.js').catch(function () { /* offline shell is optional */ });
      });
    }
  }

  function init() {
    state.favorites = load('gr_favorites', []);
    if (!Array.isArray(state.favorites)) state.favorites = [];
    state.customs = load('gr_customs', []);
    if (!Array.isArray(state.customs)) state.customs = [];
    // Merge any saved custom streams into favorites without duplicates.
    // Backfill `kind` for entries saved by older versions so they route
    // through the correct player (HLS / DASH / playlist / direct).
    state.customs.forEach(function (c) {
      if (!c.kind) c.kind = c.hls ? 'hls' : detectKind(c.url);
      if (!state.favorites.some(function (f) { return f.uuid === c.uuid; })) {
        state.favorites.unshift(c);
      }
    });
    state.settings = Object.assign({ theme: 'dark', unsafe: false }, load('gr_settings', {}));
    const vol = Number(load('gr_volume', 80));
    state.volume = isNaN(vol) ? 80 : Math.min(100, Math.max(0, vol));

    buildChips();
    applyTheme();
    bindEvents();
    setupMediaSessionHandlers();
    $('#set-unsafe').checked = !!state.settings.unsafe;
    $('#volume').value = state.volume;
    $('#audio').volume = state.volume / 100;
    updateTimerLabel();
    renderCustoms();
    renderFavorites();
    renderPlayState();
    reportNativeState();

    const requested = new URLSearchParams(location.search).get('tab');
    switchTab(requested || 'discover');
    loadDiscover(true);
    registerServiceWorker();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
