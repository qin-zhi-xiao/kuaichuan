// 回读编辑器真实内容：聚焦 -> 全选 -> 复制 -> 从系统剪贴板读出来
//   node tools/readback.js
const http = require('http');
const { execSync } = require('child_process');

const getJson = p => new Promise((res, rej) => {
  http.get({ host: '127.0.0.1', port: 9222, path: p }, r => {
    let b = ''; r.on('data', c => b += c);
    r.on('end', () => { try { res(JSON.parse(b)); } catch (e) { rej(e); } });
  }).on('error', rej);
});
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  // 先授权剪贴板
  const v = await getJson('/json/version');
  const bws = new WebSocket(v.webSocketDebuggerUrl);
  await new Promise(r => (bws.onopen = r));
  let bid = 0;
  const bsend = (method, params = {}) => new Promise(res => {
    const i = ++bid;
    const onMsg = e => { const m = JSON.parse(e.data); if (m.id === i) { bws.removeEventListener('message', onMsg); res(m); } };
    bws.addEventListener('message', onMsg);
    bws.send(JSON.stringify({ id: i, method, params }));
  });
  await bsend('Browser.grantPermissions', { origin: 'https://edu.weixin.qq.com', permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite'] });
  bws.close();

  const list = await getJson('/json/list');
  const t = list.find(x => x.type === 'page' && x.url.includes('/editor/'));
  if (!t) throw new Error('没找到编辑器页面');
  const ws = new WebSocket(t.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; setTimeout(() => rej(new Error('ws 超时')), 8000); });
  let id = 0; const pend = new Map();
  ws.onmessage = ev => { const m = JSON.parse(ev.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } };
  const send = (method, params = {}) => new Promise((res, rej) => {
    const i = ++id; const tm = setTimeout(() => { pend.delete(i); rej(new Error(method + ' timeout')); }, 40000);
    pend.set(i, m => { clearTimeout(tm); res(m); }); ws.send(JSON.stringify({ id: i, method, params }));
  });
  const js = async expr => {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true });
    if (r.result.exceptionDetails) return 'EXC:' + JSON.stringify((r.result.exceptionDetails.exception && r.result.exceptionDetails.exception.description) || '').slice(0, 300);
    return r.result.result.value;
  };
  await send('Page.bringToFront');

  // 聚焦代码区
  const box = await js(`(function(){
    var el=document.querySelector('.monaco-editor'); if(!el) return null;
    var r=el.getBoundingClientRect();
    return {x: Math.round(r.left+Math.min(200,r.width/2)), y: Math.round(r.top+30)};
  })()`);
  if (!box) throw new Error('没有 .monaco-editor');
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: box.x, y: box.y, button: 'left', clickCount: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: box.x, y: box.y, button: 'left', clickCount: 1 });
  await sleep(500);

  // 全选 + 复制
  await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, nativeVirtualKeyCode: 65, modifiers: 2, commands: ['editor.action.selectAll'] });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, nativeVirtualKeyCode: 65, modifiers: 2 });
  await sleep(400);
  await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'c', code: 'KeyC', windowsVirtualKeyCode: 67, nativeVirtualKeyCode: 67, modifiers: 2, commands: ['editor.action.clipboardCopyAction'] });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'c', code: 'KeyC', windowsVirtualKeyCode: 67, nativeVirtualKeyCode: 67, modifiers: 2 });
  await sleep(1200);

  ws.close();
  // 从系统剪贴板读
  const clip = execSync('powershell -NoProfile -Command "[Console]::OutputEncoding=[System.Text.Encoding]::UTF8; Get-Clipboard -Raw"', { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  const out = clip.replace(/\r\n/g, '\n');
  console.log('=== 剪贴板长度: ' + out.length + ' ===');
  console.log('--- 前 300 ---');
  console.log(out.slice(0, 300));
  console.log('--- 末 400 ---');
  console.log(out.slice(-400));
  console.log('--- 关键行 ---');
  out.split('\n').forEach((l, i) => {
    if (/module\.exports/.test(l)) console.log(`  L${i + 1}: ${l}`);
  });
  process.exit(0);
})().catch(e => { console.log('ERR ' + e.message); process.exit(1); });
