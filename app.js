/* 爱华电台 - 简单版：内置音乐台 + TXT 订阅导入 */
(function () {
  'use strict';

  const HLS_CDN = 'https://cdn.jsdelivr.net/npm/hls.js@1.5.17/dist/hls.min.js';
  const DASH_CDN = 'https://cdn.jsdelivr.net/npm/dashjs@4.7.4/dist/dash.all.min.js';

  const KIND_LABEL = {
    hls: 'HLS', dash: 'DASH', playlist: '播放列表', direct: '音频流'
  };

  const $ = (sel, root) => (root || document).querySelector(sel);
  const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));

  const state = {
    tab: 'stations',
    group: 'music',
    customs: [],
    favorites: [],
    settings: { theme: 'dark' },
    query: '',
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
      nativeBridge.onState(s ? s.name : '爱华电台', s ? subOf(s) : '音乐电台', !!state.isPlaying);
    } catch (e) { /* bridge may be unavailable during teardown */ }
  }

  window.GlobalRadioControl = {
    play: function () { resume(); },
    pause: function () { pause(); },
    next: function () { step(1); },
    prev: function () { step(-1); },
    stop: function () { pause(); }
  };

  /* ── Stations ─────────────────────────────────────────── */

  function detectKind(url) {
    const u = String(url || '').split(/[?#]/)[0];
    if (/\.m3u8$/i.test(u)) return 'hls';
    if (/\.mpd$/i.test(u)) return 'dash';
    if (/\.(m3u|pls|asx|wax|wvx)$/i.test(u)) return 'playlist';
    return 'direct';
  }

  function makeStation(name, url, custom, group) {
    const clean = String(url).trim();
    return {
      uuid: (custom ? 'c:' : 'b:') + clean,
      name: String(name || '未命名电台').trim().slice(0, 60),
      url: clean,
      kind: detectKind(clean),
      hls: detectKind(clean) === 'hls' ? 1 : 0,
      custom: !!custom,
      group: group || 'music',
      favicon: '', tags: [], codec: '', homepage: '', bitrate: 0, votes: 0
    };
  }

  const BUILTIN = (window.AIHUA_STATIONS || []).map(function (item) {
    return makeStation(item.name, item.url, false, item.group);
  });

  function allStations() {
    return BUILTIN.filter(function (s) { return s.group === state.group; }).concat(state.customs);
  }

  function subOf(s) {
    return s.custom ? '我的订阅' : (KIND_LABEL[s.kind] || '音乐电台');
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
    return '<div class="station' + (playing ? ' is-playing' : '') + '" data-index="' + index + '" data-source="' + source + '">' +
      '<div class="art art-sm">' + artInner(s) + '</div>' +
      '<div class="station-body">' +
        '<span class="station-name">' + esc(s.name) + '</span>' +
        '<span class="station-sub">' + esc(subOf(s)) + '</span>' +
      '</div>' +
      '<div class="station-actions">' +
        '<button class="icon-btn' + (fav ? ' is-fav' : '') + '" data-action="fav" aria-label="收藏">' +
          '<svg class="' + (fav ? 'is-solid' : '') + '"><use href="#i-heart"/></svg></button>' +
        '<button class="icon-btn" data-action="play" aria-label="播放">' +
          '<svg class="is-solid"><use href="#i-play"/></svg></button>' +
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

  function renderStations() {
    const q = state.query.trim().toLowerCase();
    const list = q
      ? allStations().filter(function (s) { return s.name.toLowerCase().indexOf(q) >= 0; })
      : allStations();
    $('#station-title').textContent = state.group === 'national' ? '国家台' : '音乐台';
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
    renderCurrent();
  }

  function listFor(source) {
    if (source === 'stations') {
      const q = state.query.trim().toLowerCase();
      return q ? allStations().filter(function (s) { return s.name.toLowerCase().indexOf(q) >= 0; }) : allStations();
    }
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

  // Each non-empty line: URL | 名称,URL | 名称;URL | 名称|URL | 名称 URL
  // Standard M3U: #EXTINF:-1,名称 followed by a URL line.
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
      state.customs.unshift(makeStation(entry.name, entry.url, true));
      added++;
    });
    if (added) {
      save('gr_customs', state.customs);
      renderCustoms();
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
        if (data && data.fatal) setBuffer('这个直播流暂时无法播放', true);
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
      if (kind === 'playlist') {
        setBuffer('正在解析播放列表…');
        streamUrl = await resolvePlaylist(s.url);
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

    // Import: clipboard / TXT file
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
    $('#custom-list').addEventListener('click', function (e) {
      const btn = e.target.closest('[data-remove]');
      if (btn) removeCustom(btn.dataset.remove);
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
      state.isPlaying = false;
      renderPlayState();
      setBuffer('这个流打不开，试试其它电台', true);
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

  function init() {
    state.customs = load('gr_customs', []);
    if (!Array.isArray(state.customs)) state.customs = [];
    state.customs = state.customs.filter(function (c) { return c && c.url; }).map(function (c) {
      return makeStation(c.name, c.url, true);
    });
    state.favorites = load('gr_favorites', []);
    if (!Array.isArray(state.favorites)) state.favorites = [];
    state.settings = Object.assign({ theme: 'dark' }, load('gr_settings', {}));
    const vol = Number(load('gr_volume', 80));
    state.volume = isNaN(vol) ? 80 : Math.min(100, Math.max(0, vol));

    applyTheme();
    bindEvents();
    setupMediaSessionHandlers();
    $('#volume').value = state.volume;
    $('#audio').volume = state.volume / 100;
    updateTimerLabel();
    renderCustoms();
    refreshLists();
    renderPlayState();
    reportNativeState();
    switchTab('stations');
    registerServiceWorker();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
