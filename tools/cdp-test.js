// 最小 CDP 连通性测试：连上、发一条 Runtime.evaluate、打印结果
const http = require('http');

function getJson(p) {
  return new Promise((res, rej) => {
    http.get({ host: '127.0.0.1', port: 9222, path: p }, r => {
      let b = '';
      r.on('data', c => b += c);
      r.on('end', () => { try { res(JSON.parse(b)); } catch (e) { rej(e); } });
    }).on('error', rej);
  });
}

(async () => {
  const list = await getJson('/json/list');
  console.log('页面数 ' + list.length);
  for (const t of list) {
    if (t.type !== 'page') continue;
    console.log('  ' + t.id + '  ' + t.url);
    console.log('     ws: ' + t.webSocketDebuggerUrl);
  }
  const page = list.find(t => t.type === 'page' && t.url.includes('edu.weixin.qq.com'));
  if (!page) { console.log('找不到教育平台页面'); process.exit(1); }

  const ws = new WebSocket(page.webSocketDebuggerUrl);
  const t0 = Date.now();
  ws.onopen = () => console.log('ws open (' + (Date.now() - t0) + 'ms)');
  ws.onerror = e => console.log('ws error: ' + (e.message || e));
  ws.onclose = () => console.log('ws closed');

  let id = 0;
  const pend = new Map();
  ws.onmessage = ev => {
    const m = JSON.parse(ev.data);
    if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); }
  };
  const send = (method, params = {}, ms = 8000) => new Promise((res, rej) => {
    const i = ++id;
    const timer = setTimeout(() => { pend.delete(i); rej(new Error(method + ' 超时')); }, ms);
    pend.set(i, m => { clearTimeout(timer); res(m); });
    ws.send(JSON.stringify({ id: i, method, params }));
  });

  await new Promise(r => setTimeout(r, 300));
  try {
    const r1 = await send('Runtime.evaluate', { expression: 'document.title', returnByValue: true });
    console.log('直接 evaluate 结果: ' + JSON.stringify(r1.result && r1.result.result));
  } catch (e) {
    console.log('evaluate 失败: ' + e.message);
  }
  ws.close();
  process.exit(0);
})().catch(e => { console.log('ERR ' + e.message); process.exit(1); });
