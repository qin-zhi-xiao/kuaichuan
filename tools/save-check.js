// 触发保存并检查编译结果 + 确认关键导出
const http = require('http');
const { execSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const getJson = p => new Promise((res, rej) => {
  http.get({ host: '127.0.0.1', port: 9222, path: p }, r => {
    let b = ''; r.on('data', c => b += c);
    r.on('end', () => { try { res(JSON.parse(b)); } catch (e) { rej(e); } });
  }).on('error', rej);
});
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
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

  const box = await js(`(function(){
    var el=document.querySelector('.monaco-editor'); if(!el) return null;
    var r=el.getBoundingClientRect();
    return {x: Math.round(r.left+Math.min(200,r.width/2)), y: Math.round(r.top+30)};
  })()`);
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: box.x, y: box.y, button: 'left', clickCount: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: box.x, y: box.y, button: 'left', clickCount: 1 });
  await sleep(400);
  await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 's', code: 'KeyS', windowsVirtualKeyCode: 83, nativeVirtualKeyCode: 83, modifiers: 2, commands: ['save'] });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 's', code: 'KeyS', windowsVirtualKeyCode: 83, nativeVirtualKeyCode: 83, modifiers: 2 });
  await sleep(8000);

  console.log('=== 页面错误面板 ===');
  console.log(await js(`(function(){
    var t=document.body.innerText||"";
    var m=t.match(/Build server request failed[^\\n]*/);
    if(m) return 'BUILD ERR: '+m[0].slice(0,400);
    var e=t.match(/错误信息[\\s\\S]{0,300}/);
    return e? e[0].replace(/\\n+/g,' | ').slice(0,400) : '(无错误面板)';
  })()`));

  ws.close();

  // 本地与云端对比
  const local = fs.readFileSync(path.resolve(__dirname, '..', 'src', 'utils', 'relay.js'), 'utf8');
  console.log('\n=== 本地 relay.js: ' + local.length + ' 字符 ===');
  ['call: call', 'cloudClaim', 'selfNick', 'termSend'].forEach(k => {
    console.log(`  ${k}: ${local.includes(k) ? '有' : '缺'}`);
  });
  process.exit(0);
})().catch(e => { console.log('ERR ' + e.message); process.exit(1); });
