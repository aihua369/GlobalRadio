/* Extract the parsing functions straight out of app.js and exercise them with
 * the JSON layouts we intend to support. Run: node tools/test_parse.js */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const src = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');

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
  // A '/' starts a regex literal after an operator, '(' ',' ':' or a keyword
  // such as `return`; otherwise it is division (or already handled as a comment).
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
      // skip the regex literal, honouring escapes and [...] classes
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
  throw new Error('unbalanced: ' + name);
}

const names = ['normaliseLine', 'isHttpUrl', 'customValid', 'hostOf',
  'parseSubscriptionText', 'parseJsonStations', 'parseAnySource', 'detectKind'];
const code = names.map(extract).join('\n\n');
const ctx = { console, URL, AbortController, setTimeout, clearTimeout };
vm.createContext(ctx);
vm.runInContext(code, ctx);

const { parseAnySource, parseJsonStations } = ctx;

const cases = [];
function check(label, got, wantName, wantUrl) {
  const first = got[0];
  const ok = !!first && first.name === wantName && first.url === wantUrl;
  cases.push({ label, ok, got: first ? { name: first.name, url: first.url, group: first.group } : null });
}

check('FmRadio {radio:[]}',
  parseAnySource('{"radio":[{"name":"北京新闻","desc":"news","region":"北京","url":"https://x/a.mp3","radio_id":"r1"}]}'),
  '北京新闻', 'https://x/a.mp3');

check('plain array [{name,url}]',
  parseAnySource('[{"name":"中国之声","url":"https://x/zgzs/index.m3u8"}]'),
  '中国之声', 'https://x/zgzs/index.m3u8');

check('title/url variant',
  parseAnySource('[{"title":"经济之声","url":"https://x/jjzs/index.m3u8"}]'),
  '经济之声', 'https://x/jjzs/index.m3u8');

check('clean list {stations:[{name,urls:[]}]}',
  parseAnySource('{"stations":[{"name":"陕西交通","group":"陕西","urls":["https://x/t.m3u8","https://x/t2.m3u8"]}]}'),
  '陕西交通', 'https://x/t.m3u8');

check('cooltv {data:[{name,stream_url,location}]}',
  parseAnySource('{"data":[{"name":"音乐之声","stream_url":"https://x/yyzs/index.m3u8","location":"国家台"}]}'),
  '音乐之声', 'https://x/yyzs/index.m3u8');

check('m3u text',
  parseAnySource('#EXTM3U\n#EXTINF:-1,环球资讯\nhttp://x/hq.m3u8\n#EXTINF:-1,南海之声\nhttp://x/nh.m3u8'),
  '环球资讯', 'http://x/hq.m3u8');

check('plain "name,url" text',
  parseAnySource('西安交通,http://x/xa.m3u8\n西安新闻 http://x/xw.m3u8'),
  '西安交通', 'http://x/xa.m3u8');

check('url only text',
  parseAnySource('http://x/only.m3u8'),
  'x', 'http://x/only.m3u8'); // hostOf() supplies a name

// multi-line fallback lines must be preserved
const multi = parseJsonStations({ stations: [{ name: 'A', urls: ['https://x/1.m3u8', 'https://x/2.m3u8'] }] });
const multiOk = multi.length === 1 && multi[0].lines.length === 1 && multi[0].lines[0] === 'https://x/2.m3u8';
cases.push({ label: 'fallback lines kept', ok: multiOk, got: multi[0] });

// verified-radio-streams / radio-browser (built-in sources, v3.7.0)
check('verified-radio-streams {stations:[{name,stream,genre}]}',
  parseAnySource('{"stations":[{"id":"x1","name":"BBC Radio 1","stream":"https://y/b1.mp3","genre":"pop","codec":"MP3"}]}'),
  'BBC Radio 1', 'https://y/b1.mp3');
check('radio-browser [{name,url_resolved,tags:[...]}]',
  parseAnySource('[{"name":"KEXP","url":"https://y/kexp.mp3","url_resolved":"https://y/kexp-96.mp3","tags":["indie","rock"]}]'),
  'KEXP', 'https://y/kexp-96.mp3');
const rbGroup = parseJsonStations([{ name: 'RNE', url: 'https://y/rne.mp3', country: 'Spain', tags: ['news'] }]);
cases.push({ label: 'radio-browser groups by country', ok: rbGroup[0] && rbGroup[0].group === 'Spain', got: rbGroup[0] && rbGroup[0].group });
const yml = parseJsonStations({ stations: [{ name: 'A', stream: 'https://y/a.m3u8' }] });
cases.push({ label: 'stream-only entry kept', ok: yml.length === 1 && yml[0].url === 'https://y/a.m3u8', got: yml });

// junk must not throw
let junkOk = true;
try { parseAnySource('not json at all'); parseAnySource(''); parseAnySource('{}'); }
catch (e) { junkOk = false; }
cases.push({ label: 'malformed input is safe', ok: junkOk, got: null });

let bad = 0;
cases.forEach(function (c) {
  if (!c.ok) bad++;
  console.log((c.ok ? 'PASS ' : 'FAIL ') + c.label + (c.ok ? '' : '  -> ' + JSON.stringify(c.got)));
});

/* ── second group: the user layer (hide / edit / order / dedupe) ── */
const layerNames = names.concat(['normName', 'editIndexDirty', 'editFor', 'applyUserLayer']);
const layerCode = layerNames.map(extract).join('\n\n');
const lctx = { console, URL };
vm.createContext(lctx);
vm.runInContext(
  'var state = { hidden: {}, edits: {}, order: [], showDead: false };' +
  'var editByName = null;' +
  'var EDITS_KEY = "edits";' +
  'function save() {}' + layerCode, lctx);
const applyUserLayer = lctx.applyUserLayer;
const S = lctx.state;

function st(uuid, name, url, extra) {
  return Object.assign({
    uuid: uuid, name: name, url: url, lines: [url], group: 'G',
    kind: 'hls', hls: 1, valid: true
  }, extra || {});
}
function reset() {
  S.hidden = {}; S.edits = {}; S.order = []; S.showDead = false;
  // drop the name-keyed cache so the next run re-reads state.edits
  if (typeof lctx.editIndexDirty === 'function') lctx.editIndexDirty();
}
function t(label, got, want) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) bad++;
  console.log((ok ? 'PASS ' : 'FAIL ') + label + (ok ? '' : '  -> ' + JSON.stringify(got) + ' want ' + JSON.stringify(want)));
  cases.push({ label: label, ok: ok });
}

reset();
S.hidden = { 'b:u2': true };
t('hidden station removed',
  applyUserLayer([st('b:u1', 'A', 'u1'), st('b:u2', 'B', 'u2')]).map(function (s) { return s.name; }),
  ['A']);

reset();
S.edits = { 'b:u1': { name: '新名字', lines: ['http://n/1.m3u8', 'http://n/2.m3u8'] } };
const ed = applyUserLayer([st('b:u1', 'A', 'u1')])[0];
t('rename applied', ed.name, '新名字');
t('first line becomes url', ed.url, 'http://n/1.m3u8');
t('extra line kept', ed.lines, ['http://n/1.m3u8', 'http://n/2.m3u8']);
t('kind recomputed', ed.kind, 'hls');

reset();
t('dead hidden by default',
  applyUserLayer([st('b:u1', 'A', 'u1'), st('b:u2', 'B', 'u2', { valid: false })]).length, 1);
S.showDead = true;
t('dead shown when enabled',
  applyUserLayer([st('b:u1', 'A', 'u1'), st('b:u2', 'B', 'u2', { valid: false })]).length, 2);

reset();
S.order = ['b:u3', 'b:u1'];
t('manual order respected',
  applyUserLayer([st('b:u1', 'A', 'u1'), st('b:u2', 'B', 'u2'), st('b:u3', 'C', 'u3')])
    .map(function (s) { return s.name; }),
  ['C', 'A', 'B']);

reset();
t('duplicate url collapses',
  applyUserLayer([st('b:u1', 'A', 'u1'), st('s:u1', 'A-copy', 'u1')]).length, 1);

/* ── third group: user records survive a stream-URL rotation ── */
/* uuid is URL-based, so a feed swapping its URL must still find the rename
 * through the recorded source name — otherwise every update wipes user edits. */

reset();
S.edits = { 'b:http://old/1.m3u8': { name: '我的名字', orig: '陕西新闻广播' } };
t('rename survives a stream-url rotation',
  applyUserLayer([st('b:http://new/9.m3u8', '陕西新闻广播', 'http://new/9.m3u8',
    { srcName: '陕西新闻广播' })])[0].name,
  '我的名字');

reset();
S.edits = { 'b:http://old/1.m3u8': { orig: 'B台' } };
S.order = ['b:http://old/1.m3u8', 'b:x1'];
t('order survives a stream-url rotation',
  applyUserLayer([
    st('b:x1', 'A台', 'x1', { srcName: 'A台' }),
    st('b:http://new/2.m3u8', 'B台', 'http://new/2.m3u8', { srcName: 'B台' })
  ]).map(function (s) { return s.name; }),
  ['B台', 'A台']);

reset();
S.edits = { 'b:u1': { name: '老记录' } };   // written by a build without `orig`
applyUserLayer([st('b:u1', 'A', 'u1', { srcName: 'A' })]);
t('legacy record gets orig backfilled', S.edits['b:u1'].orig, 'A');

reset();
S.edits = { 'b:u9': { name: '别人', orig: 'A' } };
t('name fallback does not leak to a different station',
  applyUserLayer([st('b:u2', 'B', 'u2', { srcName: 'B' })])[0].name, 'B');

console.log('\n' + (cases.length - bad) + '/' + cases.length + ' passed');
process.exit(bad ? 1 : 0);
