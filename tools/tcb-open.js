// 在调试 Edge(9222) 里开一个页面并读文字（默认开 tcb 云托管控制台）
//   node tools/tcb-open.js [url] [--text]
const http = require('http');

const PORT = 9222;
const req = (method, p) =>
  new Promise((res, rej) => {
    const r = http.request({ host: '127.0.0.1', port: PORT, path: p, method }, (s) => {
      let b = '';
      s.on('data', (c) => (b += c));
      s.on('end', () => res(b));
    });
    r.on('error', rej);
    r.end();
  });

(async () => {
  const url = process.argv[2] || 'https://tcb.cloud.tencent.com/dev?envId=eval-lifecycle-d7gf433u22f6c2405';
  const raw = await req('PUT', '/json/new?' + encodeURIComponent(url));
  let page;
  try { page = JSON.parse(raw); } catch (e) { console.log('开页失败: ' + raw.slice(0, 200)); process.exit(1); }
  console.log('opened ' + page.id + ' ' + page.url);
  await new Promise((r) => setTimeout(r, 6000));
  const list = JSON.parse(await req('GET', '/json/list'));
  const t = list.find((x) => x.id === page.id) || list.find((x) => (x.url || '').startsWith('https://tcb.cloud.tencent.com'));
  if (!t) { console.log('没找到目标页'); process.exit(1); }
  const ws = new WebSocket(t.webSocketDebuggerUrl);
  await new Promise((r) => (ws.onopen = r));
  let id = 0;
  const send = (method, params = {}) =>
    new Promise((res) => {
      const i = ++id;
      const onMsg = (e) => {
        const m = JSON.parse(e.data);
        if (m.id === i) { ws.removeEventListener('message', onMsg); res(m.result); }
      };
      ws.addEventListener('message', onMsg);
      ws.send(JSON.stringify({ id: i, method, params }));
    });
  const r = await send('Runtime.evaluate', { expression: '(document.body.innerText||"").replace(/\\n{2,}/g,"\\n").slice(0,1200)', returnByValue: true });
  console.log(r.result.value);
  console.log('--- url: ' + t.url);
  ws.close();
  process.exit(0);
})().catch((e) => { console.log('ERR ' + e.message); process.exit(2); });
