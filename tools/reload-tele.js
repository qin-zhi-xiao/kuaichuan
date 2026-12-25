// 刷新提词器页面并截图：node tools/reload-tele.js
const http = require('http'), fs = require('fs'), path = require('path');
const getJson = p => new Promise((res, rej) => {
  http.get({ host: '127.0.0.1', port: 9223, path: p }, r => {
    let b = ''; r.on('data', c => b += c); r.on('end', () => { try { res(JSON.parse(b)); } catch (e) { rej(e); } });
  }).on('error', rej);
});
const sleep = ms => new Promise(r => setTimeout(r, ms));
(async () => {
  const list = await getJson('/json/list');
  const t = list.find(x => x.type === 'page' && /提词器|teleprompter/i.test((x.title || '') + (x.url || '')));
  if (!t) throw new Error('没找到提词器页面');
  const ws = new WebSocket(t.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; setTimeout(() => rej(new Error('ws 超时')), 8000); });
  let id = 0; const pend = new Map();
  ws.onmessage = ev => { const m = JSON.parse(ev.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } };
  const send = (method, params = {}) => new Promise((res, rej) => {
    const i = ++id; const tm = setTimeout(() => { pend.delete(i); rej(new Error(method + ' timeout')); }, 20000);
    pend.set(i, m => { clearTimeout(tm); res(m); }); ws.send(JSON.stringify({ id: i, method, params }));
  });
  const js = async expr => {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true });
    if (r.result.exceptionDetails) return 'EXC';
    return r.result.result.value;
  };
  await send('Page.enable');
  await send('Page.reload', { ignoreCache: true });
  await sleep(1800);
  console.log('字号: ' + await js('getComputedStyle(document.querySelector("#scroll p")).fontSize'));
  console.log('状态: ' + await js('document.getElementById("idx").textContent + " | " + document.getElementById("ttl").textContent'));
  const r = await send('Page.captureScreenshot', { format: 'png' });
  const out = path.resolve(__dirname, 'tele-shot.png');
  fs.writeFileSync(out, Buffer.from(r.result.data, 'base64'));
  console.log('截图: ' + out);
  ws.close(); process.exit(0);
})().catch(e => { console.log('ERR ' + e.message); process.exit(1); });
