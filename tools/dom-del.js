// 右键 app.json → 用 DOM 直接 .click()「删除文件」（绕过叠在一起的「新建文件」）
const http = require('http');

function getJson(p) {
  return new Promise((res, rej) => {
    http.get({ host: '127.0.0.1', port: 9222, path: p }, r => {
      let b = ''; r.on('data', c => b += c);
      r.on('end', () => { try { res(JSON.parse(b)); } catch (e) { rej(e); } });
    }).on('error', rej);
  });
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  const list = await getJson('/json/list');
  const t = list.find(x => x.url.includes('/editor/'));
  const ws = new WebSocket(t.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; setTimeout(() => rej(new Error('ws 超时')), 8000); });
  let id = 0; const pend = new Map();
  ws.onmessage = ev => { const m = JSON.parse(ev.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } };
  const send = (method, params = {}) => new Promise((res, rej) => {
    const i = ++id;
    const timer = setTimeout(() => { pend.delete(i); rej(new Error('timeout')); }, 20000);
    pend.set(i, m => { clearTimeout(timer); res(m); });
    ws.send(JSON.stringify({ id: i, method, params }));
  });
  const js = async expr => {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true });
    if (r.result.exceptionDetails) return 'EXC';
    return r.result.result.value;
  };
  const click = async (x, y, btn) => {
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: btn, clickCount: 1 });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: btn, clickCount: 1 });
  };

  await click(454, 300, 'right');
  await sleep(1400);

  const res = await js(`(function(){
    var all = document.querySelectorAll('body *');
    var leaf = null;
    for (var i = 0; i < all.length; i++) {
      var e = all[i];
      if (e.children.length === 0 && (e.textContent||'').trim() === '删除文件') { leaf = e; break; }
    }
    if (!leaf) return 'NO_NODE';
    var w = leaf;
    for (var k = 0; k < 3 && w.parentElement; k++) w = w.parentElement;
    var names = [];
    for (var m = 0; m < 3; m++) {
      if (!w) break;
      w.click();
      names.push(w.tagName + '.' + (w.className||'').toString().slice(0,40));
      w = w.parentElement;
    }
    return 'clicked ' + names.join(' -> ');
  })()`);
  console.log(res);
  await sleep(1800);

  console.log('---- 正文末尾 ----');
  console.log(await js('(document.body.innerText||"").slice(-350)'));

  ws.close();
  process.exit(0);
})().catch(e => { console.log('ERR ' + e.message); process.exit(1); });
