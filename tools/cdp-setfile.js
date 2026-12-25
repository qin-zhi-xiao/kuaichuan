// 用 CDP 直接给页面上的 <input type=file> 塞文件，绕开系统「打开」对话框
// 用法: node tools/cdp-setfile.js <页面URL片段> <文件绝对路径> [选择器]
const http = require('http');
const fs = require('fs');

const PORT = 9222;
const needle = process.argv[2] || 'tcb.cloud.tencent.com';
const filePath = process.argv[3];
const selector = process.argv[4] || 'input[type=file]';

if (!filePath) { console.error('缺少文件路径'); process.exit(2); }
if (!fs.existsSync(filePath)) { console.error('文件不存在: ' + filePath); process.exit(2); }

function getJson(path) {
  return new Promise((res, rej) => {
    http.get({ host: '127.0.0.1', port: PORT, path }, r => {
      let b = ''; r.on('data', d => b += d); r.on('end', () => { try { res(JSON.parse(b)); } catch (e) { rej(e); } });
    }).on('error', rej);
  });
}

(async () => {
  const list = await getJson('/json/list');
  const page = list.find(t => t.type === 'page' && (t.url || '').includes(needle));
  if (!page) { console.error('没找到页面: ' + needle); process.exit(3); }
  console.log('target: ' + page.url);

  const WS = typeof WebSocket !== 'undefined' ? WebSocket : require('ws');
  const ws = new WS(page.webSocketDebuggerUrl);
  let id = 0;
  const pending = new Map();

  function call(method, params) {
    return new Promise((resolve, reject) => {
      const mid = ++id;
      pending.set(mid, { resolve, reject });
      ws.send(JSON.stringify({ id: mid, method, params: params || {} }));
      setTimeout(() => { if (pending.has(mid)) { pending.delete(mid); reject(new Error('timeout ' + method)); } }, 15000);
    });
  }

  ws.addEventListener('message', ({data: raw}) => {
    let m; try { m = JSON.parse(raw); } catch (e) { return; }
    if (m.id && pending.has(m.id)) {
      const p = pending.get(m.id); pending.delete(m.id);
      if (m.error) p.reject(new Error(m.error.message || JSON.stringify(m.error)));
      else p.resolve(m.result);
    }
  });

  ws.addEventListener('open', async () => {
    try {
      await call('DOM.enable');
      const doc = await call('DOM.getDocument', { depth: 0 });
      const found = await call('DOM.querySelector', { nodeId: doc.root.nodeId, selector });
      if (!found || !found.nodeId) throw new Error('页面上没有匹配的 input: ' + selector);
      await call('DOM.setFileInputFiles', { files: [filePath], nodeId: found.nodeId });
      console.log('OK 已设置文件: ' + filePath);
      ws.close();
      process.exit(0);
    } catch (e) {
      console.error('ERR ' + e.message);
      ws.close();
      process.exit(1);
    }
  });

  ws.addEventListener('error', e => { console.error('WS ERR ' + e.message); process.exit(4); });
})();
