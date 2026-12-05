// 通过 CDP 直接给当前 tcb 页面里的 <input type=file> 塞文件（绕开系统对话框）
//   node tools/tcb-setfile.js <zip 绝对路径>
const http = require('http');
const fs = require('fs');
const path = require('path');

const FILE = process.argv[2];
if (!FILE || !fs.existsSync(FILE)) { console.error('文件不存在: ' + FILE); process.exit(2); }

const getJson = (p) => new Promise((res, rej) => {
  http.get({ host: '127.0.0.1', port: 9222, path: p }, (r) => {
    let b = ''; r.on('data', (c) => (b += c));
    r.on('end', () => { try { res(JSON.parse(b)); } catch (e) { rej(e); } });
  }).on('error', rej);
});

(async () => {
  const list = await getJson('/json/list');
  const page = list.find((t) => t.type === 'page' && (t.url || '').includes('tcb.cloud.tencent.com'));
  if (!page) { console.error('没有 tcb 页面'); process.exit(3); }
  console.log('target: ' + page.url.slice(0, 120));

  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((r) => (ws.onopen = r));
  let id = 0;
  const send = (method, params = {}, timeout = 30000) => new Promise((res, rej) => {
    const i = ++id;
    const onMsg = (e) => {
      const m = JSON.parse(e.data);
      if (m.id === i) { ws.removeEventListener('message', onMsg); clearTimeout(tm); res(m.result); }
    };
    const tm = setTimeout(() => { ws.removeEventListener('message', onMsg); rej(new Error('timeout ' + method)); }, timeout);
    ws.addEventListener('message', onMsg);
    ws.send(JSON.stringify({ id: i, method, params }));
  });

  await send('DOM.enable');
  const doc = await send('DOM.getDocument', { depth: -1, pierce: true });
  const found = await send('DOM.querySelectorAll', { nodeId: doc.root.nodeId, selector: 'input[type=file]' });
  const ids = found.nodeIds || [];
  console.log('file inputs = ' + ids.length);
  if (!ids.length) { console.error('没有 input[type=file]'); process.exit(4); }

  const abs = path.resolve(FILE);
  await send('DOM.setFileInputFiles', { files: [abs], nodeId: ids[ids.length - 1] });
  console.log('已设置文件: ' + abs + ' (' + fs.statSync(abs).size + ' 字节)');

  await new Promise((r) => setTimeout(r, 2500));
  const txt = await send('Runtime.evaluate', {
    expression: "(document.body.innerText.match(/[^\\n]*\\.zip[^\\n]*/g)||[]).join(' | ')",
    returnByValue: true
  });
  console.log('页面上的 zip 字样: ' + (txt.result ? txt.result.value : '(无)'));
  ws.close();
  process.exit(0);
})().catch((e) => { console.error('ERR ' + e.message); process.exit(1); });
