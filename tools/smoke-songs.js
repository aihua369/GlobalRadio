/* Headless-Chrome smoke test for the playlist UI (v3.5).
 * Serves nothing itself: expects http://127.0.0.1:8777 and Chrome on :9222.
 */
const base = 'http://127.0.0.1:9222';

async function getJSON(url) {
  const r = await fetch(url);
  return r.json();
}

class CDP {
  constructor(ws) { this.ws = ws; this.id = 0; this.pending = new Map(); this.errors = []; }
  static async attach() {
    const list = await getJSON(base + '/json/list');
    const page = list.find((t) => t.type === 'page');
    if (!page) throw new Error('no page target');
    const ws = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
    const cdp = new CDP(ws);
    ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && cdp.pending.has(msg.id)) {
        const { res, rej } = cdp.pending.get(msg.id);
        cdp.pending.delete(msg.id);
        msg.error ? rej(new Error(JSON.stringify(msg.error))) : res(msg.result);
        return;
      }
      if (msg.method === 'Runtime.exceptionThrown') {
        const d = msg.params.exceptionDetails;
        cdp.errors.push('EXCEPTION ' + (d.exception && d.exception.description || d.text));
      }
      if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
        cdp.errors.push('CONSOLE ' + msg.params.args.map((a) => a.value || a.description || '').join(' '));
      }
    };
    return cdp;
  }
  send(method, params) {
    const id = ++this.id;
    this.ws.send(JSON.stringify({ id, method, params: params || {} }));
    return new Promise((res, rej) => this.pending.set(id, { res, rej }));
  }
  async eval(expr) {
    const r = await this.send('Runtime.evaluate', {
      expression: '(function(){' + expr + '})()',
      returnByValue: true,
      awaitPromise: true
    });
    if (r.exceptionDetails) {
      throw new Error(r.exceptionDetails.exception && r.exceptionDetails.exception.description || 'eval failed');
    }
    return r.result.value;
  }
  async click(sel) {
    const box = await this.eval(
      "var el=document.querySelector('" + sel + "');if(!el)return null;el.scrollIntoView({block:'center'});" +
      "var r=el.getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2};"
    );
    if (!box) throw new Error('element not found: ' + sel);
    for (const type of ['mousePressed', 'mouseReleased']) {
      await this.send('Input.dispatchMouseEvent', { type, x: box.x, y: box.y, button: 'left', clickCount: 1 });
    }
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const cdp = await CDP.attach();
  await cdp.send('Runtime.enable');
  await cdp.send('Page.enable');
  const fails = [];
  const ok = (name, cond, extra) => { if (!cond) fails.push(name + (extra === undefined ? '' : ' -> ' + JSON.stringify(extra))); };

  await cdp.send('Page.navigate', { url: 'http://127.0.0.1:8777/index.html' });
  await sleep(2500);

  // bottom nav
  const tabs = await cdp.eval("return Array.from(document.querySelectorAll('.tab span')).map(function(s){return s.textContent;})");
  ok('tabs are 电台/收藏/歌单', JSON.stringify(tabs) === JSON.stringify(['电台', '收藏', '歌单']), tabs);

  await cdp.click('.tab[data-tab="playlists"]');
  await sleep(400);
  ok('playlist view active', await cdp.eval("return document.getElementById('view-playlists').classList.contains('is-active')"));

  const builtinCount = await cdp.eval("return document.querySelectorAll('#builtin-list .song').length");
  ok('builtin renders 5 songs', builtinCount === 5, builtinCount);
  const bname = await cdp.eval("return document.getElementById('builtin-name').textContent");
  ok('builtin name from json', bname === '长途自驾车载电子', bname);
  const firstSub = await cdp.eval("return document.querySelector('#builtin-list .song-sub').textContent");
  ok('artist shown', firstSub === 'HoliznaCC0', firstSub);

  // search filters
  await cdp.eval("var i=document.getElementById('song-search');i.value='wave';i.dispatchEvent(new Event('input'));return 1");
  await sleep(200);
  const filtered = await cdp.eval("return document.querySelectorAll('#builtin-list .song').length");
  ok('search narrows builtin to 1', filtered === 1, filtered);
  await cdp.click('#btn-song-clear');
  await sleep(200);
  ok('clear restores 5', (await cdp.eval("return document.querySelectorAll('#builtin-list .song').length")) === 5);

  // play a song
  await cdp.click('#builtin-list .song .song-actions [data-song-action="play"]');
  await sleep(1200);
  ok('mini player visible', await cdp.eval("return !document.getElementById('mini-player').hidden"));
  ok('mode-song on body', await cdp.eval("return document.body.classList.contains('mode-song')"));
  const miniTitle = await cdp.eval("return document.getElementById('mini-title').textContent");
  ok('mini shows song title', miniTitle === 'Tokyo Sunset', miniTitle);
  ok('progress bar shown', await cdp.eval("return !document.getElementById('song-progress').hidden"));
  ok('fav hidden in song mode', await cdp.eval("return getComputedStyle(document.getElementById('mini-fav')).display === 'none'"));
  ok('kicker says 正在播放', (await cdp.eval("return document.getElementById('sheet-kicker').textContent")) === '正在播放');
  ok('row highlighted', (await cdp.eval("return document.querySelectorAll('#builtin-list .song.is-playing').length")) === 1);

  // open sheet, screenshot-worthy structures exist
  await cdp.click('#mini-open');
  await sleep(400);
  ok('player sheet open', await cdp.eval("return document.getElementById('player-sheet').classList.contains('is-open')"));
  await cdp.click('#sheet-close');
  await sleep(300);

  // add a song
  await cdp.click('#btn-add-song');
  await sleep(300);
  await cdp.eval(
    "document.getElementById('song-title').value='测试曲';" +
    "document.getElementById('song-artist').value='测试歌手';" +
    "document.getElementById('song-url').value='https://example.com/a.mp3';return 1"
  );
  await cdp.click('#btn-song-save');
  await sleep(300);
  ok('my list has 1 song', (await cdp.eval("return document.querySelectorAll('#mine-list .song').length")) === 1);
  ok('saved to localStorage', (await cdp.eval("return JSON.parse(localStorage.getItem('gr_songs_v1')||'[]').length")) === 1);
  ok('mine count label', (await cdp.eval("return document.getElementById('mine-count').textContent")) === '1 首');

  // invalid url rejected
  await cdp.click('#btn-add-song');
  await sleep(250);
  await cdp.eval("document.getElementById('song-title').value='bad';document.getElementById('song-url').value='ftp://x';return 1");
  await cdp.click('#btn-song-save');
  await sleep(250);
  ok('invalid url kept sheet open', await cdp.eval("return document.getElementById('song-sheet').classList.contains('is-open')"));
  ok('still 1 song', (await cdp.eval("return JSON.parse(localStorage.getItem('gr_songs_v1')||'[]').length")) === 1);
  await cdp.click('#btn-song-cancel');
  await sleep(200);

  // delete needs two taps
  await cdp.click('#mine-list .song [data-song-action="remove"]');
  await sleep(200);
  ok('first tap keeps song', (await cdp.eval("return document.querySelectorAll('#mine-list .song').length")) === 1);
  await cdp.click('#mine-list .song [data-song-action="remove"]');
  await sleep(300);
  ok('second tap removes song', (await cdp.eval("return document.querySelectorAll('#mine-list .song').length")) === 0);
  ok('localStorage cleared', (await cdp.eval("return JSON.parse(localStorage.getItem('gr_songs_v1')||'[]').length")) === 0);
  ok('empty state shown', (await cdp.eval("return !!document.querySelector('#mine-list .empty')")));

  // switching back to radio keeps station UI working
  await cdp.click('.tab[data-tab="stations"]');
  await sleep(300);
  ok('stations view active', await cdp.eval("return document.getElementById('view-stations').classList.contains('is-active')"));

  // settings still reachable from the header gear
  await cdp.click('#btn-settings');
  await sleep(300);
  ok('settings opens from header', await cdp.eval("return document.getElementById('view-settings').classList.contains('is-active')"));

  ok('no console errors', cdp.errors.length === 0, cdp.errors.slice(0, 5));

  if (fails.length) {
    console.log('FAILED ' + fails.length);
    fails.forEach((f) => console.log('  x ' + f));
    process.exit(1);
  }
  console.log('PASS smoke (playlist UI)');
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
