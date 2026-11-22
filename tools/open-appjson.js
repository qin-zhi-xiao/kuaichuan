// 关掉「请输入文件名」→ 左键点开 app.json → 看代码区是否可写
const http = require('http');
const fs = require('fs');
const path = require('path');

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
  const t = list.find(x => x.url.includes('/editor/'));
  if (!t) { console.log('找不到编辑器标签'); process.exit(1); }
  const ws = new WebSocket(t.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; setTimeout(() => rej(new Error('ws 超时')), 8000); });
  let id = 0; const pend = new Map();
  ws.onmessage = ev => { const m = JSON.parse(ev.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } };
  const send = (method, params = {}) => new Promise((res, rej) => {
    const i = ++id;
    const timer = setTimeout(() => { pend.delete(i); rej(new Error('timeout')); }, 20000);
    pend.set(i, m => { clearTimeout(timer); res(m); });
    ws.send(JSON.stringify({ id: i, method, params }));
  });
  const js = async expr => {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true });
    if (r.result.exceptionDetails) return 'EXC ' + JSON.stringify(r.result.exceptionDetails).slice(0, 200);
    return r.result.result.value;
  };
  const click = async (x, y, btn) => {
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: btn, clickCount: 1 });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: btn, clickCount: 1 });
  };
  const esc = async () => {
    await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
  };
  const rows = async () => js('document.querySelectorAll(".view-line").length');
  const bodyHead = async n => js(`(document.body.innerText||"").slice(0,${n})`);

  console.log('步骤0 弹窗开着吗: ' + await js('/请输入文件名/.test(document.body.innerText||"")'));
  await esc(); await sleep(800);
  console.log('步骤0 关掉后: ' + await js('/请输入文件名/.test(document.body.innerText||"")'));

  console.log('步骤1 左键点 app.json 行 (454,300)');
  await click(454, 300, 'left');
  await sleep(2500);
  console.log('  view-line 数量: ' + await rows());
  console.log('  页面路径含 app.json: ' + await js('/页面路径：app\\.json/.test(document.body.innerText||"")'));
  console.log('  仍有错误信息块: ' + await js('/错误信息/.test(document.body.innerText||"")'));

  console.log('---- 正文前 500 ----');
  console.log(await bodyHead(500));

  ws.close();
  process.exit(0);
})().catch(e => { console.log('ERR ' + e.message); process.exit(1); });
