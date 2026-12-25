// 监听网络：粘贴 + Ctrl+S，看保存到底发了什么请求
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
  let id = 0; const pend = new Map(); const reqs = []; const evts = [];
  ws.onmessage = ev => {
    const m = JSON.parse(ev.data);
    if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); return; }
    if (m.method === 'Network.requestWillBeSent') {
      const r = m.params.request;
      reqs.push({ id: m.params.requestId, method: r.method, url: r.url.slice(0, 160), body: (r.postData || '').slice(0, 400) });
    }
    if (m.method === 'Network.responseReceived') {
      const rr = m.params.response;
      const hit = reqs.find(x => x.id === m.params.requestId);
      if (hit) { hit.status = rr.status; }
    }
    if (m.method === 'Runtime.consoleAPICalled') {
      evts.push('console.' + m.params.type + ': ' + m.params.args.map(a => a.value || a.description || '').join(' ').slice(0, 200));
    }
    if (m.method === 'Runtime.exceptionThrown') {
      evts.push('EXC: ' + JSON.stringify(m.params.exceptionDetails.exception && m.params.exceptionDetails.exception.description || '').slice(0, 250));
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
  await send('Runtime.enable');

  // 打补丁：记录 fetch / XHR
  await js(`(function(){
    window.__kcLog = [];
    var of = window.fetch;
    window.fetch = function(u, o){
      var url = (typeof u === 'string') ? u : (u && u.url) || '';
      var body = o && o.body ? String(o.body).slice(0,200) : '';
      window.__kcLog.push('FETCH ' + (o && o.method || 'GET') + ' ' + url.slice(0,140) + ' :: ' + body);
      return of.apply(this, arguments);
    };
    var oo = XMLHttpRequest.prototype.open, os = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.open = function(m, u){ this.__m = m; this.__u = u; return oo.apply(this, arguments); };
    XMLHttpRequest.prototype.send = function(b){
      window.__kcLog.push('XHR ' + this.__m + ' ' + String(this.__u).slice(0,140) + ' :: ' + String(b||'').slice(0,200));
      return os.apply(this, arguments);
    };
    return 'patched';
  })()`);

  // 聚焦代码区
  const box = await js(`(function(){var el=document.querySelector('.monaco-editor');if(!el)return null;var r=el.getBoundingClientRect();return {x:Math.round(r.left+Math.min(200,r.width/2)),y:Math.round(r.top+30)};})()`);
  if (!box) throw new Error('没有 monaco');
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: box.x, y: box.y, button: 'left', clickCount: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: box.x, y: box.y, button: 'left', clickCount: 1 });
  await sleep(500);

  // 全选 + 合成 paste
  await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, nativeVirtualKeyCode: 65, modifiers: 2, commands: ['editor.action.selectAll'] });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, nativeVirtualKeyCode: 65, modifiers: 2 });
  await sleep(400);

  const text = fs.readFileSync(path.join(ROOT, REL), 'utf8');
  const pr = await js(`(function(){
    var ta=document.querySelector('.monaco-editor textarea.inputarea')||document.querySelector('.monaco-editor textarea')||document.querySelector('.monaco-editor');
    var dt=new DataTransfer(); dt.setData('text/plain', ${JSON.stringify(text)});
    var ev=new ClipboardEvent('paste',{clipboardData:dt,bubbles:true,cancelable:true});
    ta.dispatchEvent(ev);
    return 'prevented='+ev.defaultPrevented;
  })()`);
  console.log('paste: ' + pr);
  await sleep(2500);

  console.log('粘贴后 view-line 数: ' + await js('document.querySelectorAll(".view-line").length'));

  // Ctrl+S
  console.log('--- 发 Ctrl+S ---');
  await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 's', code: 'KeyS', windowsVirtualKeyCode: 83, nativeVirtualKeyCode: 83, modifiers: 2, commands: ['save'] });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 's', code: 'KeyS', windowsVirtualKeyCode: 83, nativeVirtualKeyCode: 83, modifiers: 2 });
  await sleep(10000);

  console.log('\n=== fetch/XHR 日志 ===');
  console.log(await js('(window.__kcLog||[]).join("\\n") || "(无)"'));
  console.log('\n=== 网络请求（全部） ===');
  reqs.forEach(r => console.log(`  ${r.method} ${r.status || '?'} ${r.url}${r.body ? '\n     body: ' + r.body : ''}`));
  console.log('\n=== console/异常 ===');
  console.log(evts.slice(-20).join('\n') || '(无)');
  console.log('\n错误面板: ' + await js('(function(){var t=document.body.innerText||"";var m=t.match(/Build server request failed[^\\n]*/);return m?m[0].slice(0,250):"(无)";})()'));

  ws.close(); process.exit(0);
})().catch(e => { console.log('ERR ' + e.message); process.exit(1); });
