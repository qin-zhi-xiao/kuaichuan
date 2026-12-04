// 直接设置第 N 个 input 的值（绕过 React 受控组件）：走原生 setter + input 事件
//   node tools/set-input.js <index> "<text>"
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
  const send = (method, params = {}) => new Promise(res => {
    const i = ++id;
    const onMsg = e => { const m = JSON.parse(e.data); if (m.id === i) { ws.removeEventListener('message', onMsg); res(m.result); } };
    ws.addEventListener('message', onMsg);
    ws.send(JSON.stringify({ id: i, method, params }));
  });
  const js = async expr => {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true, userGesture: true });
    if (r && r.exceptionDetails) return 'EXC:' + ((r.exceptionDetails.exception && r.exceptionDetails.exception.description) || '');
    return r && r.result ? r.result.value : undefined;
  };

  const res = await js(`(()=>{
    const ins=[...document.querySelectorAll('input,textarea')];
    const el=ins[${idx}]; if(!el) return 'no input';
    const proto = el.tagName==='TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto,'value').set;
    setter.call(el, ${JSON.stringify(text)});
    el.dispatchEvent(new Event('input',{bubbles:true}));
    el.dispatchEvent(new Event('change',{bubbles:true}));
    return 'ok: '+String(el.value).slice(0,60);
  })()`);
  console.log(res);
  ws.close();
  process.exit(0);
})().catch(e => { console.log('ERR ' + e.message); process.exit(1); });
