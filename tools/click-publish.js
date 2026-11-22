// 点「发布」按钮：靠文本找元素后直接 dispatch click
const http = require('http');
const get = p => new Promise((res, rej) => {
  http.get({ host: '127.0.0.1', port: 9222, path: p }, r => {
    let b = ''; r.on('data', c => b += c); r.on('end', () => { try { res(JSON.parse(b)); } catch { res(b); } });
  }).on('error', rej);
});

(async () => {
  const list = await get('/json/list');
  const page = list.find(t => (t.url || '').includes('/editor/'));
  if (!page) { console.log('没找到编辑器标签'); process.exit(1); }
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; setTimeout(() => rej(new Error('ws')), 8000); });
  let id = 0; const pend = new Map();
  ws.onmessage = ev => { const m = JSON.parse(ev.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } };
  const send = (method, params = {}) => new Promise((res, rej) => {
    const i = ++id; const tm = setTimeout(() => { pend.delete(i); rej(new Error('timeout ' + method)); }, 15000);
    pend.set(i, m => { clearTimeout(tm); res(m); });
    ws.send(JSON.stringify({ id: i, method, params }));
  });

  const expr = `(function(){
    var all = [].slice.call(document.querySelectorAll('button,div,span'));
    var hits = all.filter(function(e){
      var t = (e.innerText || '').trim();
      return t === '发布' && e.getBoundingClientRect().width > 20;
    });
    if (!hits.length) return 'no 发布 button';
    var b = hits[hits.length - 1];
    var r = b.getBoundingClientRect();
    b.dispatchEvent(new MouseEvent('mousedown', {bubbles:true}));
    b.dispatchEvent(new MouseEvent('mouseup', {bubbles:true}));
    b.dispatchEvent(new MouseEvent('click', {bubbles:true}));
    return 'clicked at ' + Math.round(r.x + r.width/2) + ',' + Math.round(r.y + r.height/2);
  })()`;
  const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true });
  console.log(r.result && r.result.result ? r.result.result.value : JSON.stringify(r));
  ws.close();
})();
