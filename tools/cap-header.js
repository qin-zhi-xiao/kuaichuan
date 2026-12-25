// 抓 write 请求的完整 header，再直接照着回放一次写入
const http = require('http');
const fs = require('fs');
const path = require('path');
const getJson = p => new Promise((res, rej) => {
  http.get({ host: '127.0.0.1', port: 9222, path: p }, r => {
    let b = ''; r.on('data', c => b += c);
    r.on('end', () => { try { res(JSON.parse(b)); } catch (e) { rej(e); } });
  }).on('error', rej);
});
const sleep = ms => new Promise(r => setTimeout(r, ms));
const ROOT = path.resolve(__dirname, '..', 'src');

(async () => {
  const list = await getJson('/json/list');
  const t = list.find(x => x.type === 'page' && x.url.includes('edu.weixin.qq.com'));
  if (!t) throw new Error('没找到 edu 页面');
  const ws = new WebSocket(t.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; setTimeout(() => rej(new Error('ws timeout')), 8000); });
  let id = 0; const pend = new Map(); let cap = null;
  ws.onmessage = ev => {
    const m = JSON.parse(ev.data);
    if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); return; }
    if (m.method === 'Network.requestWillBeSent' && m.params.request.url.indexOf('/doc/sync/write') >= 0) {
      cap = { headers: m.params.request.headers, body: m.params.request.postData };
    }
  };
  const send = (method, params = {}) => new Promise((res, rej) => {
    const i = ++id; const tm = setTimeout(() => { pend.delete(i); rej(new Error(method + ' timeout')); }, 45000);
    pend.set(i, m => { clearTimeout(tm); res(m); }); ws.send(JSON.stringify({ id: i, method, params }));
  });
  const js = async e => {
    const r = await send('Runtime.evaluate', { expression: e, returnByValue: true });
    if (r.result.exceptionDetails) return null;
    return r.result.result.value;
  };
  await send('Page.bringToFront');
  await send('Network.enable');

  // 先做一次会触发保存的改动：加空格再删掉
  const box = await js(`(function(){var el=document.querySelector('.monaco-editor');if(!el)return null;var r=el.getBoundingClientRect();return {x:Math.round(r.left+Math.min(200,r.width/2)),y:Math.round(r.top+30)};})()`);
  if (!box) throw new Error('没有 monaco');
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: box.x, y: box.y, button: 'left', clickCount: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: box.x, y: box.y, button: 'left', clickCount: 1 });
  await sleep(400);
  // 打一个空格
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: ' ', code: 'Space', text: ' ', windowsVirtualKeyCode: 32, nativeVirtualKeyCode: 32 });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: ' ', code: 'Space', windowsVirtualKeyCode: 32, nativeVirtualKeyCode: 32 });
  await sleep(800);
  // 保存
  await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 's', code: 'KeyS', windowsVirtualKeyCode: 83, nativeVirtualKeyCode: 83, modifiers: 2, commands: ['save'] });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 's', code: 'KeyS', windowsVirtualKeyCode: 83, nativeVirtualKeyCode: 83, modifiers: 2 });
  await sleep(7000);

  if (!cap) { console.log('没抓到 write 请求'); ws.close(); process.exit(1); }
  console.log('=== write 请求头 ===');
  Object.keys(cap.headers).forEach(k => console.log(`  ${k}: ${String(cap.headers[k]).slice(0, 120)}`));
  console.log('\n=== body 字段 ===');
  let o = null;
  try { o = JSON.parse(cap.body); } catch (e) {}
  if (o) {
    Object.keys(o).forEach(k => {
      if (k === 'content') {
        const dec = Buffer.from(o[k], 'base64').toString('utf8');
        console.log(`  content: base64 ${o[k].length} -> 解码 ${dec.length} 字符`);
        console.log(`     含 module.exports.call: ${/module\.exports\.call/.test(dec)}`);
      } else console.log(`  ${k}: ${JSON.stringify(o[k]).slice(0, 150)}`);
    });
  } else {
    console.log('  原始: ' + cap.body.slice(0, 400));
  }
  ws.close(); process.exit(0);
})().catch(e => { console.log('ERR ' + e.message); process.exit(1); });
