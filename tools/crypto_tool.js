/* Pull the AES-GCM helpers straight out of app.js and run them in Node, so the
 * tests exercise the exact code shipped in the APK — not a re-implementation.
 *
 *   node tools/crypto_tool.js selftest
 *   node tools/crypto_tool.js encrypt <in.json> <out.json> <password>
 *   node tools/crypto_tool.js decrypt <in.json> <password>
 */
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
  throw new Error('unbalanced: ' + name);
}

const NAMES = ['cryptoReady', 'bytesToB64', 'b64ToBytes', 'deriveAesKey',
  'encryptPayload', 'decryptPayload', 'parseEnvelope'];

const consts = [
  src.match(/const ENC_FORMAT = '[^']+';/)[0],
  src.match(/const ENC_ITER = \d+;/)[0]
].join('\n');

const code = consts + '\n\n' + NAMES.map(extract).join('\n\n') +
  '\n;__api = { cryptoReady: cryptoReady, encryptPayload: encryptPayload,' +
  ' decryptPayload: decryptPayload, parseEnvelope: parseEnvelope,' +
  ' bytesToB64: bytesToB64, b64ToBytes: b64ToBytes };';

const sandbox = {
  console: console,
  TextEncoder: TextEncoder,
  TextDecoder: TextDecoder,
  btoa: btoa,
  atob: atob,
  Uint8Array: Uint8Array,
  window: { crypto: nodeCrypto.webcrypto }
};
vm.createContext(sandbox);
vm.runInContext(code, sandbox);
const api = sandbox.__api;

async function selftest() {
  let fail = 0;
  const check = function (label, ok, extra) {
    if (!ok) fail++;
    console.log((ok ? 'PASS ' : 'FAIL ') + label + (ok || !extra ? '' : '  -> ' + extra));
  };

  const plain = JSON.stringify({ radio: [
    { name: '中国之声', desc: 'HLS', region: '国家台', url: 'https://ngcdn001.cnr.cn/live/zgzs/index.m3u8' },
    { name: '陕西故事广播', desc: '音频流', region: '陕西', url: 'https://lhttp.qtfm.cn/live/4915/64k.mp3' }
  ] }, null, 2);

  check('cryptoReady() 为真', api.cryptoReady() === true);

  const env = await api.encryptPayload(plain, '852595');
  check('信封字段齐全', !!(env.format === 'aihua-radio-enc' && env.salt && env.iv && env.data));
  check('算法标注 AES-256-GCM', env.alg === 'AES-256-GCM' && env.kdf === 'PBKDF2-SHA256' && env.iter === 150000);

  const wire = JSON.stringify(env, null, 2);
  check('密文不含电台名', wire.indexOf('中国之声') < 0);
  check('密文不含 m3u8 地址', wire.indexOf('m3u8') < 0);
  check('密文不含 mp3 地址', wire.indexOf('.mp3') < 0);

  const parsed = api.parseEnvelope(wire);
  check('parseEnvelope 能识别信封', !!parsed);

  const back = await api.decryptPayload(parsed, '852595');
  check('正确密码可还原原文', back === plain);

  let wrongOk = false;
  try { await api.decryptPayload(parsed, '852596'); } catch (e) { wrongOk = (e && e.name) === 'OperationError'; }
  check('错误密码抛 OperationError（GCM 校验）', wrongOk);

  const env2 = await api.encryptPayload(plain, '852595');
  check('同一明文两次加密盐不同', env2.salt !== env.salt && env2.data !== env.data);

  check('明文 JSON 不被误判为信封', api.parseEnvelope(plain) === null);

  console.log('\n' + (fail ? fail + ' failed' : 'all passed'));
  process.exit(fail ? 1 : 0);
}

async function run() {
  const [, , cmd, p1, p2, p3] = process.argv;
  if (cmd === 'selftest') return selftest();
  if (cmd === 'encrypt') {
    // node tools/crypto_tool.js encrypt <in> <out> <password>
    const text = fs.readFileSync(p1, 'utf8');
    const env = await api.encryptPayload(text, p3);
    fs.writeFileSync(p2, JSON.stringify(env, null, 2) + '\n', 'utf8');
    console.log('encrypted ->', p2, fs.statSync(p2).size, 'bytes');
    return;
  }
  if (cmd === 'decrypt') {
    const raw = fs.readFileSync(p1, 'utf8');
    const env = api.parseEnvelope(raw);
    if (!env) throw new Error('不是加密信封');
    const plain = await api.decryptPayload(env, p2);
    fs.writeFileSync(p1 + '.plain.json', plain, 'utf8');
    console.log('decrypted ->', p1 + '.plain.json', plain.length, 'chars');
    return;
  }
  console.log('usage: selftest | encrypt <in> <out> <password> | decrypt <in> <password>');
}

if (require.main === module) {
  run().catch(function (e) {
    console.error('ERROR', e && e.message ? e.message : e);
    process.exit(1);
  });
}

module.exports = api;
