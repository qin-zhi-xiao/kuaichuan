// 量化屏幕并把提词器窗口摆到左下角：node tools/pos-tele.js
const http = require('http');
const getJson = p => new Promise((res, rej) => {
  http.get({ host: '127.0.0.1', port: 9223, path: p }, r => {
    let b = ''; r.on('data', c => b += c); r.on('end', () => { try { res(JSON.parse(b)); } catch (e) { rej(e); } });
  }).on('error', rej);
});
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  const list = await getJson('/json/list');
  const t = list.find(x => x.type === 'page' && /提词器|teleprompter/i.test((x.title || '') + (x.url || '')));
  if (!t) { console.log('目标列表: ' + list.map(x => x.type + ' :: ' + x.url).join(' | ')); throw new Error('没找到提词器页面'); }
  const ws = new WebSocket(t.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; setTimeout(() => rej(new Error('ws 超时')), 8000); });
  let id = 0; const pend = new Map();
  ws.onmessage = ev => { const m = JSON.parse(ev.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } };
  const send = (method, params = {}) => new Promise((res, rej) => {
    const i = ++id; const tm = setTimeout(() => { pend.delete(i); rej(new Error(method + ' timeout')); }, 15000);
    pend.set(i, m => { clearTimeout(tm); res(m); }); ws.send(JSON.stringify({ id: i, method, params }));
  });
  const js = async expr => {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true });
    if (r.result.exceptionDetails) return 'EXC:' + JSON.stringify(r.result.exceptionDetails.exception && r.result.exceptionDetails.exception.description || '').slice(0, 200);
    return r.result.result.value;
  };

  const dim = JSON.parse(await js('JSON.stringify({sw:screen.width,sh:screen.height,aw:screen.availWidth,ah:screen.availHeight,iw:innerWidth,ih:innerHeight,dpr:devicePixelRatio})'));
  console.log('屏幕: ' + dim.sw + 'x' + dim.sh + '  可用: ' + dim.aw + 'x' + dim.ah + '  dpr=' + dim.dpr);

  const W = Math.max(520, Math.min(1100, Math.round(dim.sw * 0.60)));
  const H = Math.max(560, Math.min(Math.round(dim.ah * 0.78), dim.ah - 120));
  const L = 16;
  const T = Math.max(16, dim.ah - H - 40);
  console.log('目标窗口: ' + W + 'x' + H + ' @ (' + L + ',' + T + ')');

  const win = await send('Browser.getWindowForTarget', { targetId: t.id });
  const windowId = win.result && win.result.windowId;
  if (!windowId) { console.log('拿不到 windowId: ' + JSON.stringify(win).slice(0, 300)); }
  else {
    await send('Browser.setWindowBounds', { windowId, bounds: { windowState: 'normal' } });
    await sleep(300);
    const r = await send('Browser.setWindowBounds', { windowId, bounds: { left: L, top: T, width: W, height: H } });
    console.log('setWindowBounds: ' + (r.error ? JSON.stringify(r.error) : 'ok'));
    await sleep(600);
    const after = await send('Browser.getWindowBounds', { windowId });
    console.log('实际: ' + JSON.stringify(after.result && after.result.bounds));
  }
  await sleep(300);
  console.log('阅读区检查: ' + await js('(function(){var s=document.getElementById("scroll");return "字号="+getComputedStyle(s.querySelector("p")).fontSize+" 段数="+document.querySelectorAll("#scroll p").length+" 标题="+document.getElementById("ttl").textContent})()'));
  ws.close(); process.exit(0);
})().catch(e => { console.log('ERR ' + e.message); process.exit(1); });
