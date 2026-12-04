/* CDP smoke test for v2.0 data source. Requires chrome --remote-debugging-port. */
const http = require('http');

const PORT = 9223;
const PAGE = 'http://127.0.0.1:8765/index.html';

function getJSON(path) {
  return new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port: PORT, path }, res => {
      let b = ''; res.on('data', d => b += d); res.on('end', () => {
        try { resolve(JSON.parse(b)); } catch (e) { reject(e); }
      });
    }).on('error', reject);
  });
}

(async () => {
  const pages = await getJSON('/json');
  const target = pages.find(p => p.type === 'page' && p.url.includes('8765'))
              || pages.find(p => p.type === 'page');
  if (!target) throw new Error('no page target');
  console.log('target page:', target.url);
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise(r => ws.onopen = r);
  let id = 0;
  const pending = new Map();
  ws.onmessage = ev => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
  };
  const cmd = (method, params) => new Promise(resolve => {
    const n = ++id; pending.set(n, resolve);
    ws.send(JSON.stringify({ id: n, method, params: params || {} }));
  });
  const evalJS = async expr => {
    const r = await cmd('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.result && r.result.exceptionDetails) return { error: r.result.exceptionDetails.text };
    return r.result && r.result.result ? r.result.result.value : null;
  };

  await cmd('Runtime.enable');
  await cmd('Page.navigate', { url: PAGE });
  await new Promise(r => setTimeout(r, 9000)); // let init + fetch fallback settle

  const results = [];
  const check = (name, val, expect) => {
    const ok = typeof expect === 'function' ? expect(val) : val === expect;
    results.push({ name, val, ok });
  };

  check('初始电台数1676', await evalJS(`document.querySelectorAll('#station-list .station').length`), v => v === 1676);
  check('分组按钮≥38', await evalJS(`document.querySelectorAll('#group-tabs .group-tab').length`), v => v >= 38);
  check('来源提示存在', await evalJS(`document.querySelector('#source-note').textContent.includes('第三方聚合')`), true);
  check('作者署名', await evalJS(`document.body.textContent.includes('498825173')`), true);
  check('刷新按钮存在', await evalJS(`!!document.querySelector('#btn-refresh')`), true);

  // 切到国家台分组
  await evalJS(`[...document.querySelectorAll('#group-tabs .group-tab')].find(b=>b.dataset.group==='国家台')?.click()`);
  await new Promise(r => setTimeout(r, 200));
  const natCount = await evalJS(`document.querySelectorAll('#station-list .station').length`);
  check('国家台分组>0且<全部', natCount, v => v > 0 && v < 1676);
  check('标题切到国家台', await evalJS(`document.querySelector('#station-title').textContent`), '国家台');

  // 搜索
  await evalJS(`[...document.querySelectorAll('#group-tabs .group-tab')].find(b=>b.dataset.group==='全部').click()`);
  await evalJS(`(()=>{const i=document.querySelector('#station-search');i.value='中国之声';i.dispatchEvent(new Event('input',{bubbles:true}));})()`);
  await new Promise(r => setTimeout(r, 200));
  const searchCount = await evalJS(`document.querySelectorAll('#station-list .station').length`);
  check('搜索中国之声命中', searchCount, v => v >= 1 && v < 50);

  // 清空搜索
  await evalJS(`document.querySelector('#btn-search-clear').click()`);
  await new Promise(r => setTimeout(r, 150));
  check('清空后恢复1676', await evalJS(`document.querySelectorAll('#station-list .station').length`), 1676);

  // 导入弹层
  await evalJS(`document.querySelector('#btn-import').click()`);
  await new Promise(r => setTimeout(r, 150));
  check('导入弹层打开', await evalJS(`document.querySelector('#import-sheet').classList.contains('is-open')`), true);

  // 桥接方法
  check('桥接方法齐全', await evalJS(`['play','pause','next','prev','stop'].every(k=>typeof window.GlobalRadioControl[k]==='function')`), true);

  let pass = 0;
  results.forEach(r => { console.log((r.ok ? 'PASS' : 'FAIL') + '  ' + r.name + '  => ' + JSON.stringify(r.val)); if (r.ok) pass++; });
  console.log(`\n${pass}/${results.length} passed`);
  ws.close();
  process.exit(pass === results.length ? 0 : 1);
})().catch(e => { console.error('SMOKE ERROR', e); process.exit(1); });
