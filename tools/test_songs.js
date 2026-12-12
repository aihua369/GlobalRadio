/* Playlist (v3.5) checks: pull the pure helpers out of app.js, run them against
 * real LRC / playlist input, and cross-check every DOM id and icon the app
 * references. Run: node tools/test_songs.js */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.join(__dirname, '..');
const src = fs.readFileSync(path.join(root, 'app.js'), 'utf8');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');

function extract(name) {
  const start = src.indexOf('function ' + name + '(');
  if (start < 0) throw new Error('not found: ' + name);
  const i = src.indexOf('{', start);
  let depth = 0;
  let quote = null;
  const prevCode = function (idx) {
    for (let k = idx - 1; k >= 0; k--) {
      if (!/\s/.test(src[k])) return src[k];
    }
    return '';
  };
  const regexStarts = /^[=(,:;[!&|?{};+\-*%<>~^]$/;
  const isRegexHere = function (idx) {
    const before = src.slice(Math.max(0, idx - 12), idx);
    if (/(^|[^\w$])(return|typeof|case|in|of)\s*$/.test(before)) return true;
    return regexStarts.test(prevCode(idx));
  };
  for (let j = i; j < src.length; j++) {
    const ch = src[j];
    const next = src[j + 1];
    if (quote) {
      if (ch === '\\') { j++; continue; }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') { quote = ch; continue; }
    if (ch === '/' && next === '/') {
      const e = src.indexOf('\n', j);
      j = e < 0 ? src.length : e;
      continue;
    }
    if (ch === '/' && next === '*') {
      const e = src.indexOf('*/', j + 2);
      j = e < 0 ? src.length : e + 1;
      continue;
    }
    if (ch === '/' && isRegexHere(j)) {
      j++;
      let inClass = false;
      for (; j < src.length; j++) {
        const c = src[j];
        if (c === '\\') { j++; continue; }
        if (c === '[') inClass = true;
        else if (c === ']') inClass = false;
        else if (c === '/' && !inClass) break;
      }
      continue;
    }
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) return src.slice(start, j + 1);
    }
  }
  throw new Error('unterminated: ' + name);
}

const sandbox = { console, Number, String, Array, Math, Object, isFinite, JSON };
vm.createContext(sandbox);
let idCounter = 0;
sandbox.songId = function () { idCounter++; return 'sg_test_' + idCounter; };
['makeSong', 'parseLrc', 'fmtTime', 'songMatch'].forEach(function (name) {
  vm.runInContext(extract(name), sandbox);
});

let pass = 0;
const fails = [];
function ok(name, cond, extra) {
  if (cond) { pass++; return; }
  fails.push(name + (extra === undefined ? '' : ' -> ' + extra));
}
function eq(name, actual, expected) {
  ok(name, JSON.stringify(actual) === JSON.stringify(expected), JSON.stringify(actual));
}

/* ── makeSong ── */
const a = sandbox.makeSong({ name: '晴天', stream_url: 'https://x/y.mp3' });
eq('makeSong: name -> title', a.title, '晴天');
eq('makeSong: stream_url -> url', a.url, 'https://x/y.mp3');
ok('makeSong: id generated', /^sg_/.test(a.id));
eq('makeSong: missing artist defaults empty', a.artist, '');
eq('makeSong: missing url rejected', sandbox.makeSong({ title: 'x' }), null);
eq('makeSong: missing title rejected', sandbox.makeSong({ url: 'https://x' }), null);
eq('makeSong: null input', sandbox.makeSong(null), null);
const longTitle = sandbox.makeSong({ title: 'a'.repeat(120), url: 'https://x' });
eq('makeSong: title clamped to 60', longTitle.title.length, 60);
const withLrc = sandbox.makeSong({ title: 't', url: 'https://x', lrcUrl: 'https://x/a.lrc' });
eq('makeSong: lrcUrl -> lrc', withLrc.lrc, 'https://x/a.lrc');

/* ── parseLrc ── */
const lrc1 = sandbox.parseLrc('[00:01.00]第一行\n[00:05.50]第二行\n');
eq('parseLrc: two lines', lrc1.length, 2);
eq('parseLrc: first timestamp', lrc1[0].t, 1);
eq('parseLrc: centiseconds', lrc1[1].t, 5.5);
eq('parseLrc: text kept', lrc1[1].text, '第二行');

const lrc2 = sandbox.parseLrc('[00:03.00][00:13.00]副歌\n');
eq('parseLrc: repeated stamp expands', lrc2.length, 2);
eq('parseLrc: repeated stamp time 2', lrc2[1].t, 13);

const lrc3 = sandbox.parseLrc('[ar:歌手]\n[ti:歌名]\n[00:02.00]只有一行');
eq('parseLrc: metadata ignored', lrc3.length, 1);

const lrc4 = sandbox.parseLrc('[00:09.00]后\n[00:02.00]前');
eq('parseLrc: sorted by time', lrc4.map(function (l) { return l.text; }), ['前', '后']);

const lrc5 = sandbox.parseLrc('[01:02.345]毫秒');
ok('parseLrc: milliseconds', Math.abs(lrc5[0].t - 62.345) < 0.001, lrc5[0].t);

eq('parseLrc: empty input', sandbox.parseLrc('').length, 0);
eq('parseLrc: stamp-only line skipped', sandbox.parseLrc('[00:01.00]').length, 0);

/* ── fmtTime ── */
eq('fmtTime: zero', sandbox.fmtTime(0), '0:00');
eq('fmtTime: 65s', sandbox.fmtTime(65), '1:05');
eq('fmtTime: 185.4s rounds down', sandbox.fmtTime(185.4), '3:05');
eq('fmtTime: negative clamps', sandbox.fmtTime(-3), '0:00');
eq('fmtTime: NaN clamps', sandbox.fmtTime(NaN), '0:00');

/* ── songMatch ── */
const song = { title: 'Ocean Breeze', artist: 'HoliznaCC0' };
ok('songMatch: title hit', sandbox.songMatch(song, 'ocean'));
ok('songMatch: artist hit', sandbox.songMatch(song, 'holizna'));
ok('songMatch: case-insensitive', sandbox.songMatch(song, 'BREEZE'));
ok('songMatch: empty query keeps all', sandbox.songMatch(song, ''));
ok('songMatch: miss', !sandbox.songMatch(song, 'jazz'));

/* ── DOM id cross-check ── */
const htmlIds = new Set((html.match(/id="([^"]+)"/g) || []).map(function (m) { return m.slice(4, -1); }));
const usedIds = new Set();
let m;
const idRe = /\$\('#([a-zA-Z0-9_-]+)'\)/g;
while ((m = idRe.exec(src)) !== null) usedIds.add(m[1]);
const missing = [];
usedIds.forEach(function (id) { if (!htmlIds.has(id)) missing.push(id); });
eq('app.js ids all exist in index.html', missing, []);

/* ── icon cross-check ── */
const symbols = new Set((html.match(/<symbol id="(i-[a-z-]+)"/g) || []).map(function (s) { return s.split('"')[1]; }));
const iconUse = new Set();
const iRe = /#(i-[a-z-]+)/g;
while ((m = iRe.exec(src + html)) !== null) iconUse.add(m[1]);
const missingIcons = [];
iconUse.forEach(function (name) { if (!symbols.has(name)) missingIcons.push(name); });
eq('icon references all defined', missingIcons, []);

/* ── sponsor + feedback channel ── */
ok('sponsor button exists', /id="btn-sponsor"/.test(html));
ok('sponsor url is the afdian page', /https:\/\/ifdian\.net\/a\/aihua369/.test(src));
ok('sponsor uses native bridge', /nativeBridge\.openUrl/.test(src));
ok('WeChat QR removed from feedback', !/feedback-qr/.test(html));
ok('feedback keeps email only', /id="feedback-email">manbig1981@foxmail\.com/.test(html));

/* ── service worker shell files must exist ── */
const swSrc = fs.readFileSync(path.join(root, 'sw.js'), 'utf8');
const shellBlock = swSrc.slice(swSrc.indexOf('const SHELL = ['), swSrc.indexOf('];', swSrc.indexOf('const SHELL = [')));
const shellFiles = (shellBlock.match(/'\.\/([^']*)'/g) || []).map(function (x) { return x.slice(3, -1); });
const shellMissing = shellFiles.filter(function (rel) {
  if (!rel || rel === '') return false;              // './' is the page itself
  return !fs.existsSync(path.join(root, rel));
});
eq('sw.js shell files all exist', shellMissing, []);

/* ── built-in subscription sources (v3.7.0) ── */
const bsrcPath = path.join(root, 'builtin_sources.js');
ok('builtin_sources.js exists', fs.existsSync(bsrcPath));
const bctx = { window: {} };
vm.createContext(bctx);
vm.runInContext(fs.readFileSync(bsrcPath, 'utf8'), bctx);
const BSRC = bctx.window.AIHUA_SOURCES || [];
eq('builtin_sources: six entries', BSRC.length, 6);
const bIds = BSRC.map(function (s) { return s.id; });
eq('builtin_sources: ids unique', new Set(bIds).size, bIds.length);
eq('builtin_sources: every url is http(s)', BSRC.filter(function (s) { return !/^https?:\/\//.test(s.url || ''); }), []);
eq('builtin_sources: every entry named', BSRC.filter(function (s) { return !String(s.name || '').trim(); }), []);
const enabledNow = BSRC.filter(function (s) { return s.enabled; }).map(function (s) { return s.id; });
eq('builtin_sources: only two enabled by default', enabledNow, ['verified-global', 'radiobrowser-china']);
ok('index.html loads builtin_sources.js before app.js',
  html.indexOf('builtin_sources.js') > 0 && html.indexOf('builtin_sources.js') < html.indexOf('./app.js'));

/* ── release metadata must agree everywhere ── */

const manifestXml = fs.readFileSync(path.join(root, 'android-shell', 'AndroidManifest.xml'), 'utf8');
const vj = JSON.parse(fs.readFileSync(path.join(root, 'version.json'), 'utf8'));
const appVer = (src.match(/const APP_VERSION = '([\d.]+)'/) || [])[1];
const manVer = (manifestXml.match(/android:versionName="([\d.]+)"/) || [])[1];
const manCode = Number((manifestXml.match(/android:versionCode="(\d+)"/) || [])[1]);
eq('APP_VERSION matches version.json', appVer, vj.versionName);
eq('AndroidManifest versionName matches version.json', manVer, vj.versionName);
eq('AndroidManifest versionCode matches version.json', manCode, vj.versionCode);
ok('index.html shows the same version', html.indexOf('v' + vj.versionName) >= 0, vj.versionName);

/* ── playlist JSON sanity ── */
const pl = JSON.parse(fs.readFileSync(path.join(root, 'playlists.json'), 'utf8'));
ok('playlists.json: has lists', Array.isArray(pl.lists) && pl.lists.length > 0);
const list = pl.lists[0];
ok('playlists.json: readonly builtin', list.readonly === true);
ok('playlists.json: songs present', Array.isArray(list.songs) && list.songs.length >= 3);
const bad = list.songs.filter(function (s) { return !sandbox.makeSong(s); });
eq('playlists.json: every song valid', bad.length, 0);
const notHttp = list.songs.filter(function (s) { return !/^https?:\/\//i.test(s.url); });
eq('playlists.json: every url absolute http(s)', notHttp.length, 0);
list.songs.forEach(function (s) {
  const file = path.join(root, 'audio', path.basename(s.url));
  ok('audio exists: ' + path.basename(s.url), fs.existsSync(file));
});

/* ── report ── */
if (fails.length) {
  console.log('FAILED ' + fails.length + ' / ' + (pass + fails.length));
  fails.forEach(function (f) { console.log('  x ' + f); });
  process.exit(1);
}
console.log('PASS ' + pass + ' / ' + pass);
