// 用 Monaco 自己的 API 直接 setValue，再走保存命令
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
    if (r.result.exceptionDetails) return 'EXC:' + JSON.stringify(r.result.exceptionDetails.exception && r.result.exceptionDetails.exception.description || '').slice(0, 200);
    return r.result.result.value;
  };

  console.log('monaco 可见: ' + await js('typeof window.monaco'));
  console.log('模型数: ' + await js('(window.monaco && monaco.editor.getModels) ? monaco.editor.getModels().length : -1'));
  console.log('模型路径: ' + await js(`(function(){
    if (!window.monaco || !monaco.editor.getModels) return 'no monaco';
    return monaco.editor.getModels().map(function(m){ return decodeURIComponent(m.uri.toString()); }).join(' | ');
  })()`));

  const set = await js(`(function(){
    if (!window.monaco || !monaco.editor.getModels) return 'no monaco';
    var ms = monaco.editor.getModels();
    var m = null;
    for (var i = 0; i < ms.length; i++) {
      if (decodeURIComponent(ms[i].uri.toString()).indexOf('app.json') >= 0) { m = ms[i]; break; }
    }
    if (!m) return 'no model for app.json';
    m.setValue(${JSON.stringify(text)});
    return 'set ok, len=' + m.getValue().length;
  })()`);
  console.log('setValue: ' + set);

  await sleep(1200);
  console.log('现在首行: ' + await js(`(function(){var a=document.querySelectorAll('.view-line');return a.length?(a[0].innerText||'').trim():'(空)';})()`));

  // 保存
  await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 's', code: 'KeyS', windowsVirtualKeyCode: 83, nativeVirtualKeyCode: 83, modifiers: 2, commands: ['save'] });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 's', code: 'KeyS', windowsVirtualKeyCode: 83, nativeVirtualKeyCode: 83, modifiers: 2 });
  await sleep(4000);

  console.log('构建错误: ' + await js(`(()=>{var m=(document.body.innerText||"").match(/Build server request failed[^\\n]*/);return m?m[0]:"(无)"})()`));

  ws.close();
  process.exit(0);
})().catch(e => { console.log('ERR ' + e.message); process.exit(1); });
