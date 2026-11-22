// 清浏览器缓存 + service worker 后重载编辑器页，再看是否还「加载失败」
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
  const t = list.find(x => x.type === 'page' && x.url.includes('/editor/'));
  if (!t) { console.log('没有编辑器标签'); process.exit(1); }

  const ws = new WebSocket(t.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; setTimeout(() => rej(new Error('ws 超时')), 8000); });
  let id = 0; const pend = new Map();
  ws.onmessage = ev => { const m = JSON.parse(ev.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } };
  const send = (method, params = {}) => new Promise((res, rej) => {
    const i = ++id;
    const timer = setTimeout(() => { pend.delete(i); rej(new Error(method + ' timeout')); }, 25000);
    pend.set(i, m => { clearTimeout(timer); res(m); });
    ws.send(JSON.stringify({ id: i, method, params }));
  });
  const js = async expr => {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true });
    if (r.result.exceptionDetails) return 'EXC';
    return r.result.result.value;
  };

  await send('Page.enable');
  await send('Network.enable');
  console.log('清缓存…');
  try { await send('Network.clearBrowserCache'); } catch (e) { console.log('  清缓存失败: ' + e.message); }
  try { await send('Network.clearBrowserCookies'); console.log('  注意：连 cookie 也清了'); } catch (e) {}

  // 清 service worker
  const cleared = await js(`(async function(){
    if (!navigator.serviceWorker) return 'no-sw';
    var rs = await navigator.serviceWorker.getRegistrations();
    for (var i=0;i<rs.length;i++) await rs[i].unregister();
    return 'unregistered ' + rs.length;
  })()`);
  console.log('service worker: ' + cleared);

  console.log('重载…');
  await send('Page.reload', { ignoreCache: true });

  for (let i = 0; i < 20; i++) {
    await sleep(2500);
    const st = await js('JSON.stringify((function(){var t=document.body.innerText||"";return {f:/加载失败/.test(t),l:/加载中/.test(t),n:t.length}})())');
    console.log('  ' + st);
    const o = JSON.parse(st);
    if (!o.f && !o.l && o.n > 200) { console.log('✓ 看起来加载成功了'); break; }
    if (o.f) { console.log('✗ 又失败了'); break; }
  }

  ws.close();
  process.exit(0);
})().catch(e => { console.log('ERR ' + e.message); process.exit(1); });
