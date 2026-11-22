// 诊断：点 pages 之后树里到底有没有出现子项
const http = require('http');
const get = p => new Promise((res, rej) => {
  http.get({ host: '127.0.0.1', port: 9222, path: p }, r => {
    let b = ''; r.on('data', c => b += c); r.on('end', () => { try { res(JSON.parse(b)); } catch { res(b); } });
  }).on('error', rej);
});
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  const list = await get('/json/list');
  const page = list.find(t => (t.url || '').includes('/editor/'));
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; setTimeout(() => rej(new Error('ws')), 8000); });
  let id = 0; const pend = new Map();
  ws.onmessage = ev => { const m = JSON.parse(ev.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } };
  const send = (method, params = {}) => new Promise((res, rej) => {
    const i = ++id; const tm = setTimeout(() => { pend.delete(i); rej(new Error('timeout ' + method)); }, 20000);
    pend.set(i, m => { clearTimeout(tm); res(m); });
    ws.send(JSON.stringify({ id: i, method, params }));
  });
  const js = async expr => {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.result.exceptionDetails) return 'EXC ' + JSON.stringify(r.result.exceptionDetails).slice(0, 200);
    return r.result.result.value;
  };
  const click = async (x, y) => {
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
  };

  const dumpTree = () => js(`(function(){
    var c = document.querySelector('.file-tree-container');
    if (!c) return 'no tree';
    var rows = [].slice.call(c.querySelectorAll('div')).filter(function(e){
      var t = (e.innerText || '').trim().split(String.fromCharCode(10))[0].trim();
      return t && t.length < 40 && e.children.length <= 3;
    });
    return rows.slice(0, 40).map(function(e){
      var r = e.getBoundingClientRect();
      return (e.innerText || '').trim().split(String.fromCharCode(10))[0].trim() + '@' + Math.round(r.x) + ',' + Math.round(r.y) + ',' + Math.round(r.width);
    }).join(' | ');
  })()`);

  console.log('---- 点击前 ----');
  console.log(await dumpTree());

  const pos = await js(`(function(){
    var c = document.querySelector('.file-tree-container');
    var all = [].slice.call(c.querySelectorAll('div'));
    for (var i = 0; i < all.length; i++) {
      var t = (all[i].innerText || '').trim().split(String.fromCharCode(10))[0].trim();
      if (t === 'pages') { var r = all[i].getBoundingClientRect(); return JSON.stringify({x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height)}); }
    }
    return 'null';
  })()`);
  console.log('pages 行: ' + pos);
  const p = JSON.parse(pos);

  // 点箭头/缩进区：行左边缘内 10px
  const ax = p.x + 10, ay = p.y + Math.round(p.h / 2);
  console.log('点: ' + ax + ',' + ay);
  await click(ax, ay);
  await sleep(1200);
  console.log('---- 点击后 ----');
  console.log(await dumpTree());

  ws.close(); process.exit(0);
})().catch(e => { console.log('ERR ' + e.message); process.exit(1); });
