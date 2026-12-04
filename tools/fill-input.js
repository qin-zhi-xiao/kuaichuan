// 往弹窗里第 N 个可见 input/textarea 填字（先全选再 insertText）
//   node tools/fill-input.js <index> "<text>"
const http = require('http');

const getJson = p => new Promise((res, rej) => {
  http.get({ host: '127.0.0.1', port: 9222, path: p }, r => {
    let b = ''; r.on('data', c => b += c); r.on('end', () => { try { res(JSON.parse(b)); } catch (e) { rej(e); } });
  }).on('error', rej);
});

(async () => {
  const idx = parseInt(process.argv[2], 10);
  const text = process.argv[3] || '';
  const list = await getJson('/json/list');
  const page = list.find(t => (t.url || '').includes('/editor/'));
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise(r => (ws.onopen = r));
  let id = 0;
  const send = (method, params = {}, timeout = 15000) => new Promise((res, rej) => {
    const i = ++id;
    const onMsg = e => { const m = JSON.parse(e.data); if (m.id === i) { ws.removeEventListener('message', onMsg); clearTimeout(tm); res(m.result); } };
    const tm = setTimeout(() => { ws.removeEventListener('message', onMsg); rej(new Error('timeout ' + method)); }, timeout);
    ws.addEventListener('message', onMsg);
    ws.send(JSON.stringify({ id: i, method, params }));
  });
  const js = async expr => {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true, userGesture: true });
    if (r && r.exceptionDetails) return 'EXC:' + ((r.exceptionDetails.exception && r.exceptionDetails.exception.description) || '');
    return r && r.result ? r.result.value : undefined;
  };
  const combo = async key => {
    const code = key.toUpperCase().charCodeAt(0);
    const params = { key, code: 'Key' + key.toUpperCase(), windowsVirtualKeyCode: code, nativeVirtualKeyCode: code, modifiers: 2 };
    await send('Input.dispatchKeyEvent', Object.assign({ type: 'rawKeyDown' }, params));
    await send('Input.dispatchKeyEvent', Object.assign({ type: 'keyUp' }, params));
  };

  await send('Page.bringToFront');
  const focused = await js(`(()=>{const ins=[...document.querySelectorAll('input,textarea')].filter(()=>true); const el=ins[${idx}]; if(!el) return 'no input'; el.focus(); return document.activeElement===el ? 'ok' : 'focus-fail';})()`);
  console.log('focus: ' + focused);
  await combo('a');
  await new Promise(r => setTimeout(r, 250));
  await send('Input.insertText', { text }, 20000);
  await new Promise(r => setTimeout(r, 400));
  const val = await js(`(()=>{const ins=[...document.querySelectorAll('input,textarea')].filter(()=>true); return ins[${idx}] ? ins[${idx}].value : '';})()`);
  console.log('now: ' + String(val).slice(0, 120));
  ws.close();
  process.exit(0);
})().catch(e => { console.log('ERR ' + e.message); process.exit(1); });
