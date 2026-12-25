// 抓完整保存请求体，解出所有字段 + 解码 content 看内容对不对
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
const REL = process.argv[2] || 'utils/relay.js';

(async () => {
  const list = await getJson('/json/list');
  const t = list.find(x => x.type === 'page');
  const ws = new WebSocket(t.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; setTimeout(() => rej(new Error('ws timeout')), 8000); });
  let id = 0; const pend = new Map(); let writeBody = null;
  ws.onmessage = ev => {
    const m = JSON.parse(ev.data);
    if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); return; }
    if (m.method === 'Network.requestWillBeSent') {
      const r = m.params.request;
      if (r.url.indexOf('/doc/sync/write') >= 0) writeBody = r.postData;
    }
  };
  const send = (method, params = {}) => new Promise((res, rej) => {
    const i = ++id; const tm = setTimeout(() => { pend.delete(i); rej(new Error(method + ' timeout')); }, 40000);
    pend.set(i, m => { clearTimeout(tm); res(m); }); ws.send(JSON.stringify({ id: i, method, params }));
  });
  const js = async e => {
    const r = await send('Runtime.evaluate', { expression: e, returnByValue: true });
    if (r.result.exceptionDetails) return null;
    return r.result.result.value;
  };
  await send('Page.bringToFront');
  await send('Network.enable');

  const box = await js(`(function(){var el=document.querySelector('.monaco-editor');if(!el)return null;var r=el.getBoundingClientRect();return {x:Math.round(r.left+Math.min(200,r.width/2)),y:Math.round(r.top+30)};})()`);
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: box.x, y: box.y, button: 'left', clickCount: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: box.x, y: box.y, button: 'left', clickCount: 1 });
  await sleep(500);
  await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, nativeVirtualKeyCode: 65, modifiers: 2, commands: ['editor.action.selectAll'] });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, nativeVirtualKeyCode: 65, modifiers: 2 });
  await sleep(400);
  const text = fs.readFileSync(path.join(ROOT, REL), 'utf8');
  await js(`(function(){
    var ta=document.querySelector('.monaco-editor textarea.inputarea')||document.querySelector('.monaco-editor');
    var dt=new DataTransfer(); dt.setData('text/plain', ${JSON.stringify(text)});
    ta.dispatchEvent(new ClipboardEvent('paste',{clipboardData:dt,bubbles:true,cancelable:true}));
    return 1;
  })()`);
  await sleep(2500);
  await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 's', code: 'KeyS', windowsVirtualKeyCode: 83, nativeVirtualKeyCode: 83, modifiers: 2, commands: ['save'] });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 's', code: 'KeyS', windowsVirtualKeyCode: 83, nativeVirtualKeyCode: 83, modifiers: 2 });
  await sleep(9000);

  if (!writeBody) { console.log('没抓到 write 请求'); ws.close(); process.exit(1); }
  console.log('=== 完整请求体字段 ===');
  let obj = null;
  try { obj = JSON.parse(writeBody); } catch (e) { console.log('JSON 解析失败, 原始前 500: ' + writeBody.slice(0, 500)); }
  if (obj) {
    Object.keys(obj).forEach(k => {
      const v = obj[k];
      if (k === 'content') {
        const dec = Buffer.from(v, 'base64').toString('utf8');
        console.log(`  content: base64 ${v.length} 字符 -> 解码 ${dec.length} 字符`);
        console.log(`     解码首行: ${dec.split('\n')[0]}`);
        console.log(`     含 module.exports.call: ${/module\.exports\.call/.test(dec)}`);
        console.log(`     含 call: call: ${/call: call/.test(dec)}`);
        console.log(`     module.exports 行:`);
        dec.split('\n').forEach((l, i) => { if (/module\.exports/.test(l)) console.log(`        L${i + 1}: ${l}`); });
      } else {
        console.log(`  ${k}: ${JSON.stringify(v).slice(0, 200)}`);
      }
    });
  }
  console.log('\n=== 本地文件对照 ===');
  console.log(`本地 ${REL}: ${text.length} 字符, 含 module.exports.call: ${/module\.exports\.call/.test(text)}, 含 call: call: ${/call: call/.test(text)}`);
  ws.close(); process.exit(0);
})().catch(e => { console.log('ERR ' + e.message); process.exit(1); });
