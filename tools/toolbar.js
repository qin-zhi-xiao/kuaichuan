// 列出编辑器顶部工具栏按钮（标题/文本/坐标），找「历史」入口
const http = require('http');

function getJson(p) {
  return new Promise((res, rej) => {
    http.get({ host: '127.0.0.1', port: 9222, path: p }, r => {
      let b = ''; r.on('data', c => b += c);
      r.on('end', () => { try { res(JSON.parse(b)); } catch (e) { rej(e); } });
    }).on('error', rej);
  });
}
(async () => {
  const list = await getJson('/json/list');
  const t = list.find(x => x.url.includes('/editor/'));
  const ws = new WebSocket(t.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; setTimeout(() => rej(new Error('ws 超时')), 8000); });
  let id = 0; const pend = new Map();
  ws.onmessage = ev => { const m = JSON.parse(ev.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } };
  const send = (method, params = {}) => new Promise((res, rej) => {
    const i = ++id;
    const timer = setTimeout(() => { pend.delete(i); rej(new Error('timeout')); }, 15000);
    pend.set(i, m => { clearTimeout(timer); res(m); });
    ws.send(JSON.stringify({ id: i, method, params }));
  });
  const js = async expr => {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true });
    if (r.result.exceptionDetails) return 'EXC';
    return r.result.result.value;
  };

  const out = await js(`JSON.stringify((function(){
    var res = [];
    var all = document.querySelectorAll('body *');
    for (var i = 0; i < all.length; i++) {
      var e = all[i];
      var r = e.getBoundingClientRect();
      if (r.top > 110 || r.top < 60) continue;
      if (r.width < 18 || r.width > 120 || r.height < 18 || r.height > 44) continue;
      var txt = (e.textContent||'').trim().slice(0, 12);
      var title = e.getAttribute('title') || '';
      var aria = e.getAttribute('aria-label') || '';
      var cls = (e.className||'').toString().slice(0, 40);
      if (!txt && !title && !aria && !cls) continue;
      res.push({t: txt, ti: title, ar: aria, c: cls, x: Math.round(r.left+r.width/2), y: Math.round(r.top+r.height/2)});
    }
    return res.slice(0, 30);
  })())`);
  console.log(out);

  ws.close();
  process.exit(0);
})().catch(e => { console.log('ERR ' + e.message); process.exit(1); });
