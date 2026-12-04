// 在调试 Edge(9222) 的 tcb 页上执行表达式
//   node tools/tcb-eval.js "<js>"
const http = require('http');
const getJson = (p) =>
  new Promise((res, rej) => {
    http.get({ host: '127.0.0.1', port: 9222, path: p }, (r) => {
      let b = '';
      r.on('data', (c) => (b += c));
      r.on('end', () => { try { res(JSON.parse(b)); } catch (e) { rej(e); } });
    }).on('error', rej);
  });

(async () => {
  const list = await getJson('/json/list');
  const page = list.find((t) => t.type === 'page' && (t.url || '').includes('tcb.cloud.tencent.com'));
  if (!page) { console.log('没有 tcb 页面'); process.exit(1); }
  const ws = new WebSocket(page.webSocketDebuggerUrl);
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
  const expr = process.argv[2] || '(document.body.innerText||"").slice(0,1200)';
  const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true, userGesture: true });
  if (r && r.exceptionDetails) console.log('EXC ' + (r.exceptionDetails.exception && r.exceptionDetails.exception.description || '').slice(0, 300));
  else console.log(typeof r.result.value === 'string' ? r.result.value : JSON.stringify(r.result.value));
  console.log('--- url: ' + page.url);
  ws.close();
  process.exit(0);
})().catch((e) => { console.log('ERR ' + e.message); process.exit(2); });
