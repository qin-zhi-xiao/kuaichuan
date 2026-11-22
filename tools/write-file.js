// 用 CDP 的 commands:['selectAll'] 全选，再 insertText 覆盖，最后 ctrl+s 保存。
// Monaco 不认合成的 ctrl+a 按键，但认编辑命令。
const http = require('http');
const fs = require('fs');
const SRC = process.argv[2];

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
  const text = fs.readFileSync(SRC, 'utf8');
  const list = await getJson('/json/list');
  const t = list.find(x => x.url.includes('/editor/'));
  const ws = new WebSocket(t.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; setTimeout(() => rej(new Error('ws 超时')), 8000); });
  let id = 0; const pend = new Map();
  ws.onmessage = ev => { const m = JSON.parse(ev.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } };
  const send = (method, params = {}) => new Promise((res, rej) => {
    const i = ++id;
    const timer = setTimeout(() => { pend.delete(i); rej(new Error(method + ' timeout')); }, 30000);
    pend.set(i, m => { clearTimeout(timer); res(m); });
    ws.send(JSON.stringify({ id: i, method, params }));
  });
  const js = async expr => {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true });
    if (r.result.exceptionDetails) return 'EXC';
    return r.result.result.value;
  };
  const firstLine = () => js(`(()=>{var a=document.querySelectorAll('.view-line');return a.length?(a[0].innerText||'').trim():'(空)'})()`);

  // 点进代码区，确保 textarea 拿到焦点
  const g = JSON.parse(await js(`JSON.stringify((function(){
    var a = document.querySelectorAll('.view-line');
    if (!a.length) return null;
    var b = a[0].getBoundingClientRect();
    return {x: Math.round(b.x + 30), y: Math.round(b.y + b.height/2)};
  })())`));
  if (!g) { console.log('找不到代码行'); ws.close(); process.exit(1); }
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: g.x, y: g.y });
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: g.x, y: g.y, button: 'left', clickCount: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: g.x, y: g.y, button: 'left', clickCount: 1 });
  await sleep(600);
  console.log('焦点: ' + await js(`(function(){var a=document.activeElement;return a?a.tagName:'null'})()`));
  console.log('改前首行: ' + JSON.stringify(await firstLine()));

  // 全选（用编辑命令，不靠按键）
  await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, nativeVirtualKeyCode: 65, modifiers: 2, commands: ['selectAll'] });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, nativeVirtualKeyCode: 65, modifiers: 2 });
  await sleep(500);

  await send('Input.insertText', { text });
  await sleep(1500);
  console.log('改后首行: ' + JSON.stringify(await firstLine()));

  // 保存
  await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 's', code: 'KeyS', windowsVirtualKeyCode: 83, nativeVirtualKeyCode: 83, modifiers: 2, commands: ['save'] });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 's', code: 'KeyS', windowsVirtualKeyCode: 83, nativeVirtualKeyCode: 83, modifiers: 2 });
  await sleep(3500);

  console.log('构建错误: ' + await js(`(()=>{var m=(document.body.innerText||"").match(/Build server request failed[^\\n]*/);return m?m[0]:"(无)"})()`));

  ws.close();
  process.exit(0);
})().catch(e => { console.log('ERR ' + e.message); process.exit(1); });
