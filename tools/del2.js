// 右键 app.json → 点「删除文件」→ 看确认框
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
  const box = async text => {
    const s = await js(`JSON.stringify([].slice.call(document.querySelectorAll('div,span,a,button,li')).filter(function(x){return (x.innerText||'').trim()===${JSON.stringify(text)}}).map(function(x){var r=x.getBoundingClientRect();return {x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2),w:Math.round(r.width),h:Math.round(r.height)}}).filter(function(o){return o.w>0&&o.h>0}))`);
    return JSON.parse(s);
  };

  // 右键 app.json
  await click(454, 300, 'right');
  await sleep(1600);

  const dels = await box('删除文件');
  const news = await box('新建文件');
  console.log('删除文件: ' + JSON.stringify(dels));
  console.log('新建文件: ' + JSON.stringify(news));

  if (!dels.length) { console.log('菜单没出来'); ws.close(); process.exit(1); }
  const d = dels[0];
  await click(d.x, d.y, 'left');
  await sleep(1800);

  console.log('---- 点后正文 ----');
  console.log(await js('(document.body.innerText || "").slice(0, 700)'));

  ws.close();
  process.exit(0);
})().catch(e => { console.log('ERR ' + e.message); process.exit(1); });
