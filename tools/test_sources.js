/* Exercise the v3.3 source loader (parallel fetch, timeout, retry, isolation)
 * by extracting the real functions out of app.js and running them against a
 * stubbed network. Run: node tools/test_sources.js */
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const nodeCrypto = require('crypto');

const src = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');

function extract(name) {
  let start = src.indexOf('function ' + name + '(');
  if (start < 0) throw new Error('not found: ' + name);
  if (src.slice(start - 6, start) === 'async ') start -= 6;
  const i = src.indexOf('{', start);
  let depth = 0;
  let quote = null;
  const prevCode = function (idx) {
    for (let k = idx - 1; k >= 0; k--) if (!/\s/.test(src[k])) return src[k];
    return '';
  };
  const regexStarts = /^[=(,:;[!&|?{};+\-*%<>~^]$/;
  const isRegexHere = function (idx) {
    const before = src.slice(Math.max(0, idx - 12), idx);
    if (/(^|[^\w$])(return|typeof|case|in|of)\s*$/.test(before)) return true;
    return regexStarts.test(prevCode(idx));
  };
  for (let j = i; j < src.length; j++) {
    const ch = src[j], next = src[j + 1];
    if (quote) {
      if (ch === '\\') { j++; continue; }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') { quote = ch; continue; }
    if (ch === '/' && next === '/') { const e = src.indexOf('\n', j); j = e < 0 ? src.length : e; continue; }
    if (ch === '/' && next === '*') { const e = src.indexOf('*/', j + 2); j = e < 0 ? src.length : e + 1; continue; }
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
    else if (ch === '}') { depth--; if (depth === 0) return src.slice(start, j + 1); }
  }
  throw new Error('unbalanced: ' + name);
}

// The real ceiling is 8s; shorten it so the test finishes quickly. The
// timeout/abort/retry mechanics under test are identical.
const REAL_TIMEOUT = Number(src.match(/const SOURCE_TIMEOUT = (\d+);/)[1]);
const TEST_TIMEOUT = Number(process.env.TEST_TIMEOUT || 900);

const constants = [
  'const SOURCE_TIMEOUT = ' + TEST_TIMEOUT + ';',
  src.match(/const ENC_FORMAT = '[^']+';/)[0],
  src.match(/const ENC_ITER = \d+;/)[0],
  src.match(/const SUB_PW_KEY = '[^']+';/)[0],
  src.match(/const SUB_PLAIN_KEY = '[^']+';/)[0]
].join('\n');

const NAMES = [
  'load', 'save',
  'normaliseLine', 'isHttpUrl', 'parseSubscriptionText', 'parseJsonStations', 'parseAnySource',
  'fetchSourceBody', 'fetchSourceWithRetry', 'loadOneSource',
  'cryptoReady', 'bytesToB64', 'b64ToBytes', 'deriveAesKey', 'encryptPayload', 'decryptPayload',
  'parseEnvelope', 'sourcePassword', 'setSourcePassword', 'cachedPlain', 'cachePlain'
];

const EXPORTS = ['loadOneSource', 'fetchSourceWithRetry', 'encryptPayload', 'setSourcePassword', 'parseAnySource'];

const code = constants + '\n\n' + NAMES.map(extract).join('\n\n') +
  '\n;__api = {' + EXPORTS.map(function (n) { return n + ': ' + n; }).join(', ') + '};';

function memoryStorage() {
  const map = new Map();
  return {
    getItem: function (k) { return map.has(k) ? map.get(k) : null; },
    setItem: function (k, v) { map.set(k, String(v)); },
    removeItem: function (k) { map.delete(k); }
  };
}

const calls = {};

function makeFetch(handlers) {
  return function (url, opts) {
    const raw = String(url);
    // Native build prefixes everything with ./api/proxy?url=…, so undo it.
    const m = raw.match(/\.\/api\/proxy\?url=(.+)$/);
    const key = m ? decodeURIComponent(m[1]) : raw;
    calls[key] = (calls[key] || 0) + 1;
    const h = handlers[key];
    return new Promise(function (resolve, reject) {
      if (!h) return reject(new Error('no handler for ' + key));
      if (opts && opts.signal) {
        opts.signal.addEventListener('abort', function () {
          const err = new Error('The user aborted a request.');
          err.name = 'AbortError';
          reject(err);
        });
      }
      h(function (status, body) {
        if (status >= 400) return reject(new Error('HTTP ' + status));
        resolve({ ok: true, status: status, text: async function () { return body; } });
      }, reject);
    });
  };
}

const sandbox = {
  console: console,
  Date: Date,
  Promise: Promise,
  Math: Math,
  Number: Number,
  String: String,
  Array: Array,
  Object: Object,
  JSON: JSON,
  RegExp: RegExp,
  TextEncoder: TextEncoder,
  TextDecoder: TextDecoder,
  Uint8Array: Uint8Array,
  btoa: btoa,
  atob: atob,
  setTimeout: setTimeout,
  clearTimeout: clearTimeout,
  AbortController: AbortController,
  localStorage: memoryStorage(),
  sessionStorage: memoryStorage(),
  window: { crypto: nodeCrypto.webcrypto }
};
sandbox.nativeBridge = { isNative: true };   // pretend to be the APK shell
sandbox.fetch = makeFetch({});

vm.createContext(sandbox);
vm.runInContext(code, sandbox);
const api = sandbox.__api;

function setHandlers(h) { sandbox.fetch = makeFetch(h); Object.keys(calls).forEach(function (k) { delete calls[k]; }); }

const JSON_OK = JSON.stringify({ radio: [
  { name: 'A 台', url: 'https://example.com/a.m3u8', region: '测试' }
] });

(async function () {
  let fail = 0;
  const check = function (label, ok, extra) {
    if (!ok) fail++;
    console.log((ok ? 'PASS ' : 'FAIL ') + label + (ok || !extra ? '' : '  -> ' + extra));
  };

  // 1) three sources, one fast / one hanging / one 404 — all resolved in parallel
  setHandlers({
    'https://fast.example/x.json': function (ok) { setTimeout(function () { ok(200, JSON_OK); }, 60); },
    'https://slow.example/x.json': function () { /* never responds */ },
    'https://dead.example/x.json': function (ok, err) { setTimeout(function () { err(new Error('HTTP 404')); }, 30); }
  });
  const t0 = Date.now();
  const results = await Promise.all([
    api.loadOneSource({ url: 'https://fast.example/x.json', name: 'fast' }),
    api.loadOneSource({ url: 'https://slow.example/x.json', name: 'slow' }),
    api.loadOneSource({ url: 'https://dead.example/x.json', name: 'dead' })
  ]);
  const elapsed = Date.now() - t0;

  check('快源解析出电台', results[0].items && results[0].items.length === 1, JSON.stringify(results[0]).slice(0, 120));
  check('慢源判定为超时', results[1].error === '超时', JSON.stringify(results[1].error));
  check('404 源保留原始错误', /HTTP 404/.test(String(results[2].error)), String(results[2].error));
  check('三源并发（总耗时≈单个超时，不叠加）', elapsed < TEST_TIMEOUT * 2 + 800, elapsed + 'ms');

  // 2) retry: first attempt throws a network error, second succeeds
  let n = 0;
  setHandlers({
    'https://flaky.example/x.json': function (ok, err) {
      n++;
      if (n === 1) return setTimeout(function () { err(new Error('socket hang up')); }, 20);
      setTimeout(function () { ok(200, JSON_OK); }, 20);
    }
  });
  const r2 = await api.loadOneSource({ url: 'https://flaky.example/x.json', name: 'flaky' });
  check('瞬时失败后会重试并成功', !!(r2.items && r2.items.length === 1) && n === 2, 'attempts=' + n);

  // 3) a 4xx must not be retried
  let m = 0;
  setHandlers({
    'https://gone.example/x.json': function (ok, err) { m++; setTimeout(function () { err(new Error('HTTP 410')); }, 10); }
  });
  const r3 = await api.loadOneSource({ url: 'https://gone.example/x.json', name: 'gone' });
  check('HTTP 4xx 不重试（只请求一次）', m === 1 && /HTTP 410/.test(String(r3.error)), 'attempts=' + m);

  // 4) encrypted source: locked without a password, readable after unlocking
  const env = await api.encryptPayload(JSON_OK, '852595');
  setHandlers({
    'https://enc.example/x.json': function (ok) { ok(200, JSON.stringify(env)); }
  });
  const locked = await api.loadOneSource({ url: 'https://enc.example/x.json', name: 'enc' });
  check('加密源无密码时标记 locked', locked.locked === true, JSON.stringify(locked).slice(0, 100));

  api.setSourcePassword('https://enc.example/x.json', '852595');
  const opened = await api.loadOneSource({ url: 'https://enc.example/x.json', name: 'enc' });
  check('输入正确密码后可解密出电台', !!(opened.items && opened.items.length === 1), JSON.stringify(opened).slice(0, 120));

  api.setSourcePassword('https://enc2.example/x.json', 'wrong');
  setHandlers({
    'https://enc2.example/x.json': function (ok) { ok(200, JSON.stringify(env)); }
  });
  const bad = await api.loadOneSource({ url: 'https://enc2.example/x.json', name: 'enc2' });
  check('错误密码不会解密出内容', !bad.items && (bad.locked === true || !!bad.error), JSON.stringify(bad).slice(0, 100));

  console.log('\n（测试用超时 ' + TEST_TIMEOUT + 'ms，线上实际值 ' + REAL_TIMEOUT + 'ms）');
  console.log(fail ? fail + ' failed' : 'all passed');
  process.exit(fail ? 1 : 0);
})().catch(function (e) {
  console.error('ERROR', e && e.stack ? e.stack : e);
  process.exit(1);
});
