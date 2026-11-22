// 用 CDP 把本地文件内容写进编辑器当前打开的文件
// 用法: node write-current.js "C:\...\app.json"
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
  if (!SRC) { console.log('需要文件路径'); process.exit(1); }
  const text = fs.readFileSync(SRC, 'utf8');

  const list = await getJson('/json/list');
  const t = list.find(x => x.type === 'page' && x.url.includes('/editor/'));
  if (!t) { console.log('没有编辑器标签'); process.exit(1); }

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
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.result.exceptionDetails) return 'EXC ' + JSON.stringify(r.result.exceptionDetails).slice(0, 300);
    return r.result.result.value;
  };
  const mouse = async (x, y) => {
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
  };
  const key = async (def, code, mods = 0) => {
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key: def, code, windowsVirtualKeyCode: code, modifiers: mods });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: def, code, windowsVirtualKeyCode: code, modifiers: mods });
  };

  console.log('当前: ' + (await js(`(()=>{var m=document.body.innerText.match(/页面路径[:：]\\s*([^\\n]+)/);return m?m[1].trim():'(无)'})()`)));

  // 点进代码区
  const hit = await js(`JSON.stringify((function(){
    var els = [].slice.call(document.querySelectorAll('textarea,[contenteditable="true"],.monaco-editor,[class*=editor-container]'));
    for (var i=0;i<els.length;i++){
      var r = els[i].getBoundingClientRect();
      if (r.width > 200 && r.height > 200) return {x:Math.round(r.x+r.width/2), y:Math.round(r.y+r.height/2), cls:String(els[i].className).slice(0,60)};
    }
    return null;
  })())`);
  console.log('编辑区: ' + hit);
  const h = JSON.parse(hit);
  if (!h) { console.log('找不到编辑区'); ws.close(); process.exit(1); }

  await mouse(h.x, h.y);
  await sleep(500);

  // 全选 + 输入
  await key('a', 65, 2);
  await sleep(300);
  await send('Input.insertText', { text });
  await sleep(1200);
  await key('s', 83, 2);
  await sleep(2500);

  console.log('写入后: ' + (await js(`(()=>{var m=document.body.innerText.match(/页面路径[:：]\\s*([^\\n]+)/);return m?m[1].trim():'(无)'})()`)));
  const tail = await js(`JSON.stringify((function(){var t=document.body.innerText||"";return {f:/加载失败/.test(t),err:/Build server request failed/.test(t)}})())`);
  console.log('状态: ' + tail);

  ws.close();
  process.exit(0);
})().catch(e => { console.log('ERR ' + e.message); process.exit(1); });
