// 检查所有 /editor/ 标签页的加载状态，挑出可用的那个
const http = require('http');

function getJson(p) {
  return new Promise((res, rej) => {
    http.get({ host: '127.0.0.1', port: 9222, path: p }, r => {
      let b = ''; r.on('data', c => b += c);
      r.on('end', () => { try { res(JSON.parse(b)); } catch (e) { rej(e); } });
    }).on('error', rej);
  });
}

async function check(t) {
  const ws = new WebSocket(t.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; setTimeout(() => rej(new Error('ws 超时')), 6000); });
  let id = 0; const pend = new Map();
  ws.onmessage = ev => { const m = JSON.parse(ev.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } };
  const send = (method, params = {}) => new Promise((res, rej) => {
    const i = ++id;
    const timer = setTimeout(() => { pend.delete(i); rej(new Error('timeout')); }, 12000);
    pend.set(i, m => { clearTimeout(timer); res(m); });
    ws.send(JSON.stringify({ id: i, method, params }));
  });
  let out;
  try {
    const r = await send('Runtime.evaluate', {
      expression: 'JSON.stringify((function(){var t=document.body.innerText||"";var rows=[].slice.call(document.querySelectorAll(".file-tree-container *")).filter(function(x){var s=(x.innerText||"").trim();return s==="pages"||s==="index"||s==="index.wxss"}).length;return {f:/加载失败/.test(t),l:/加载中/.test(t),rows:rows}})())',
      returnByValue: true
    });
    out = JSON.parse(r.result.result.value);
  } catch (e) { out = { err: e.message }; }
  ws.close();
  return out;
}

(async () => {
  const list = await getJson('/json/list');
  const eds = list.filter(t => t.type === 'page' && t.url.includes('/editor/'));
  console.log('编辑器标签数: ' + eds.length);
  for (const t of eds) {
    const s = await check(t);
    console.log('  ' + t.id.substring(0, 8) + '  ' + JSON.stringify(s));
  }
  process.exit(0);
})().catch(e => { console.log('ERR ' + e.message); process.exit(1); });
