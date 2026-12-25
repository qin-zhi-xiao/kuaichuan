// hook XHR 抓到平台真实保存请求的完整 header，然后用同样方式发正确内容
const http = require('http');
const fs = require('fs');
const path = require('path');
const ROOT = path.resolve(__dirname, '..', 'src');
const REL = process.argv[2] || 'utils/relay.js';
const PROJECT_ID = '4759588622381809665';

const getJson = p => new Promise((res, rej) => {
  http.get({ host: '127.0.0.1', port: 9222, path: p }, r => {
    let b = ''; r.on('data', c => b += c);
    r.on('end', () => { try { res(JSON.parse(b)); } catch (e) { rej(e); } });
  }).on('error', rej);
});
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  const list = await getJson('/json/list');
  const t = list.find(x => x.type === 'page' && x.url.includes('edu.weixin.qq.com'));
  const ws = new WebSocket(t.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; setTimeout(() => rej(new Error('ws timeout')), 8000); });
  let id = 0; const pend = new Map();
  ws.onmessage = ev => { const m = JSON.parse(ev.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } };
  const send = (method, params = {}) => new Promise((res, rej) => {
    const i = ++id; const tm = setTimeout(() => { pend.delete(i); rej(new Error(method + ' timeout')); }, 50000);
    pend.set(i, m => { clearTimeout(tm); res(m); }); ws.send(JSON.stringify({ id: i, method, params }));
  });
  const js = async e => {
    const r = await send('Runtime.evaluate', { expression: e, returnByValue: true });
    if (r.result.exceptionDetails) return { err: ((r.result.exceptionDetails.exception || {}).description || '').slice(0, 300) };
    return r.result.result.value;
  };
  await send('Page.bringToFront');

  // 1) hook XHR
  console.log('hook: ' + await js(`(function(){
    window.__kcCap = null;
    if (window.__kcHooked) return 'already';
    window.__kcHooked = true;
    var oOpen = XMLHttpRequest.prototype.open;
    var oSet = XMLHttpRequest.prototype.setRequestHeader;
    var oSend = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.open = function(m,u){ this.__m=m; this.__u=u; this.__h={}; return oOpen.apply(this, arguments); };
    XMLHttpRequest.prototype.setRequestHeader = function(k,v){ if(this.__h) this.__h[k]=v; return oSet.apply(this, arguments); };
    XMLHttpRequest.prototype.send = function(b){
      if (String(this.__u).indexOf('/doc/sync/write') >= 0) {
        window.__kcCap = { method: this.__m, url: this.__u, headers: this.__h, body: String(b||'') };
      }
      return oSend.apply(this, arguments);
    };
    return 'ok';
  })()`));

  // 2) 触发一次真实保存：点进代码区 + 打字符
  const box = await js(`(function(){var el=document.querySelector('.monaco-editor');if(!el)return null;var r=el.getBoundingClientRect();return {x:Math.round(r.left+Math.min(200,r.width/2)),y:Math.round(r.top+30)};})()`);
  if (!box) throw new Error('没有 monaco');
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: box.x, y: box.y, button: 'left', clickCount: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: box.x, y: box.y, button: 'left', clickCount: 1 });
  await sleep(500);
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: ' ', code: 'Space', text: ' ', windowsVirtualKeyCode: 32, nativeVirtualKeyCode: 32 });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: ' ', code: 'Space', windowsVirtualKeyCode: 32, nativeVirtualKeyCode: 32 });
  await sleep(1000);
  await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 's', code: 'KeyS', windowsVirtualKeyCode: 83, nativeVirtualKeyCode: 83, modifiers: 2, commands: ['save'] });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 's', code: 'KeyS', windowsVirtualKeyCode: 83, nativeVirtualKeyCode: 83, modifiers: 2 });
  await sleep(6000);

  const cap = await js('window.__kcCap ? {m: window.__kcCap.method, u: String(window.__kcCap.url).slice(0,120), h: window.__kcCap.headers, blen: window.__kcCap.body.length} : null');
  console.log('\n=== 捕获 ===');
  console.log(JSON.stringify(cap, null, 2));

  if (!cap) { console.log('没捕获到保存请求，可能编辑器无改动'); ws.close(); process.exit(1); }

  // 3) 用捕获到的 header 发正确内容
  const text = fs.readFileSync(path.join(ROOT, REL), 'utf8');
  const b64 = Buffer.from(text, 'utf8').toString('base64');
  const cid = `projectId:${PROJECT_ID}//${REL}`;
  console.log(`\n=== 照发 ${REL} (${text.length} 字符) ===`);

  const r = await js(`(function(){
    window.__kcR = 'pending';
    var x = new XMLHttpRequest();
    x.open('POST', ${JSON.stringify('/api/otsync/doc/sync/write')}, true);
    x.withCredentials = true;
    var H = ${JSON.stringify(cap.h || {})};
    for (var k in H) { try { x.setRequestHeader(k, H[k]); } catch(e){} }
    x.onload = function(){ window.__kcR = 'status=' + x.status + ' body=' + String(x.responseText).slice(0,300); };
    x.onerror = function(){ window.__kcR = 'XHR ERROR'; };
    x.ontimeout = function(){ window.__kcR = 'XHR TIMEOUT'; };
    x.send(JSON.stringify({ connectionId: ${JSON.stringify(cid)}, content: ${JSON.stringify(b64)} }));
    return 'sent';
  })()`);
  console.log('发送: ' + JSON.stringify(r));
  for (let i = 0; i < 25; i++) {
    await sleep(1000);
    const st = await js('window.__kcR');
    if (st && st !== 'pending') { console.log('响应: ' + st); break; }
    if (i === 24) console.log('响应: 超时');
  }
  ws.close(); process.exit(0);
})().catch(e => { console.log('ERR ' + e.message); process.exit(1); });
