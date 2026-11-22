// 报告当前 app.json 缓冲区全文 + 是否还有构建错误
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

  console.log('构建错误: ' + await js(`(()=>{var m=(document.body.innerText||"").match(/Build server request failed[^\\n]*/);return m?m[0]:"(无)"})()`));
  console.log('有 加载失败 字样: ' + await js('/加载失败/.test(document.body.innerText||"")'));
  console.log('view-line 数: ' + await js('document.querySelectorAll(".view-line").length'));

  const lines = await js(`JSON.stringify([].slice.call(document.querySelectorAll('.view-line')).map(function(x){return (x.innerText||'')}).slice(0, 40))`);
  console.log('---- 代码区行 ----');
  console.log(lines);

  ws.close();
  process.exit(0);
})().catch(e => { console.log('ERR ' + e.message); process.exit(1); });
