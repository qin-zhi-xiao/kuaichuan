// 收拾 edu 标签页：开太多编辑器标签会把渲染进程撑爆（Out of Memory）。
// 关掉所有 edu 标签，只留一个，并把它导航到编辑器。
//   node tools/fix-tabs.js [编辑器URL]
const http = require('http');

const EDITOR = process.argv[2] || 'https://edu.weixin.qq.com/editor/4759588622381809665';

const get = (p) =>
  new Promise((res, rej) => {
    http.get({ host: '127.0.0.1', port: 9222, path: p }, (r) => {
      let b = '';
      r.on('data', (c) => (b += c));
      r.on('end', () => { try { res(JSON.parse(b)); } catch { res(b); } });
    }).on('error', rej);
  });

(async () => {
  const list = await get('/json/list');
  const pages = list.filter((t) => t.type === 'page' && (t.url || '').includes('edu.weixin.qq.com'));
  console.log('edu 标签数: ' + pages.length);
  const keep = pages[0];
  for (const p of pages.slice(1)) {
    console.log('  关掉 ' + p.id + '  ' + p.url.slice(0, 70));
    await get('/json/close/' + p.id);
  }
  if (!keep) { console.log('没有可用的 edu 标签'); process.exit(1); }

  // 用剩下的那个标签导航到编辑器
  const ws = new WebSocket(keep.webSocketDebuggerUrl);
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
  await send('Page.enable');
  await send('Page.navigate', { url: EDITOR });
  console.log('已导航到 ' + EDITOR + '，等 12 秒让编辑器起来…');
  await new Promise((r) => setTimeout(r, 12000));
  const r = await send('Runtime.evaluate', { expression: 'document.title + " | monaco=" + document.querySelectorAll(".monaco-editor").length + " | tree=" + document.querySelectorAll(".file-tree-container,[class*=tree]").length', returnByValue: true });
  console.log(r && r.result ? r.result.value : '(evaluate 无返回)');
  ws.close();
  process.exit(0);
})().catch((e) => { console.log('ERR ' + e.message); process.exit(2); });
