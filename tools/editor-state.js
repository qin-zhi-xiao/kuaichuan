// 报告编辑器页面当前状态：是否加载失败/加载中，以及文件树可见项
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
  const page = list.find(t => t.type === 'page' && t.url.includes('/editor/'));
  if (!page) { console.log('没有编辑器标签页'); process.exit(1); }
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; setTimeout(() => rej(new Error('ws 超时')), 8000); });
  let id = 0; const pend = new Map();
  ws.onmessage = ev => { const m = JSON.parse(ev.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } };
  const send = (method, params = {}) => new Promise((res, rej) => {
    const i = ++id;
    const t = setTimeout(() => { pend.delete(i); rej(new Error(method + ' timeout')); }, 20000);
    pend.set(i, m => { clearTimeout(t); res(m); });
    ws.send(JSON.stringify({ id: i, method, params }));
  });
  const js = async expr => {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true });
    if (r.result.exceptionDetails) return 'EXC ' + JSON.stringify(r.result.exceptionDetails).slice(0, 200);
    return r.result.result.value;
  };

  const st = await js('JSON.stringify((function(){var t=document.body.innerText||"";return {failed:/加载失败/.test(t),loading:/加载中/.test(t),len:t.length}})())');
  console.log('状态: ' + st);

  const rows = await js('JSON.stringify([].slice.call(document.querySelectorAll(".file-tree-container *")).filter(function(x){var t=(x.innerText||"").trim();return t&&t.length<20}).map(function(x){var r=x.getBoundingClientRect();return {t:(x.innerText||"").trim(),y:Math.round(r.y)}}).slice(0,40))');
  console.log('树行: ' + rows);

  ws.close();
  process.exit(0);
})().catch(e => { console.log('ERR ' + e.message); process.exit(1); });
