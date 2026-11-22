// 右键 app.json，一次性列出菜单里所有「叶子」文本及其坐标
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
  await sleep(1500);

  const items = await js(`JSON.stringify((function(){
    var out = [];
    var all = document.querySelectorAll('body *');
    for (var i = 0; i < all.length; i++) {
      var el = all[i];
      if (el.children.length !== 0) continue;
      var txt = (el.textContent || '').trim();
      if (!txt || txt.length > 8) continue;
      var r = el.getBoundingClientRect();
      if (r.width < 20 || r.height < 14 || r.height > 46) continue;
      if (r.left < 440 || r.left > 760) continue;
      out.push({t: txt, x: Math.round(r.left + r.width/2), y: Math.round(r.top + r.height/2)});
    }
    return out;
  })())`);
  console.log(items);

  ws.close();
  process.exit(0);
})().catch(e => { console.log('ERR ' + e.message); process.exit(1); });
