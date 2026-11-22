// 读出编辑器里 app.json 的真实内容（前 N 行），确认它到底烂在哪
const http = require('http');

function getJson(p) {
  return new Promise((res, rej) => {
    http.get({ host: '127.0.0.1', port: 9222, path: p }, r => {
      let b = ''; r.on('data', c => b += c);
      r.on('end', () => { try { res(JSON.parse(b)); } catch (e) { rej(e); } });
    }).on('error', rej);
  });
}

(async () => {
  const list = await getJson('/json/list');
  const t = list.find(x => x.type === 'page' && x.url.includes('/editor/'));
  const ws = new WebSocket(t.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; setTimeout(() => rej(new Error('ws 超时')), 8000); });
  let id = 0; const pend = new Map();
  ws.onmessage = ev => { const m = JSON.parse(ev.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } };
  const send = (method, params = {}) => new Promise((res, rej) => {
    const i = ++id;
    const timer = setTimeout(() => { pend.delete(i); rej(new Error(method + ' timeout')); }, 25000);
    pend.set(i, m => { clearTimeout(timer); res(m); });
    ws.send(JSON.stringify({ id: i, method, params }));
  });
  const js = async expr => {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.result.exceptionDetails) return 'EXC ' + JSON.stringify(r.result.exceptionDetails).slice(0, 300);
    return r.result.result.value;
  };

  // 有没有 monaco 全局
  const hasMonaco = await js(`(function(){ try { return !!(window.monaco && window.monaco.editor); } catch(e){ return 'err'; } })()`);
  console.log('monaco 全局: ' + hasMonaco);

  if (hasMonaco === true) {
    const txt = await js(`(function(){
      var m = window.monaco.editor.getModels();
      if (!m.length) return '(无 model)';
      return m.map(function(x){ return x.uri.path + ' (' + x.getValueLength() + ')'; }).join(' | ');
    })()`);
    console.log('models: ' + txt);
    const val = await js(`(function(){
      var m = window.monaco.editor.getModels();
      var hit = m.find(function(x){ return /app\\.json$/.test(x.uri.path); }) || m[0];
      var v = hit.getValue();
      return JSON.stringify({ path: hit.uri.path, len: v.length, head: v.slice(0,300), tail: v.slice(-200) });
    })()`);
    console.log('内容: ' + val);
  } else {
    // 退而求其次：读渲染出来的行
    const lines = await js(`JSON.stringify([].slice.call(document.querySelectorAll('.view-line')).slice(0,25).map(function(x){return x.innerText}))`);
    console.log('前 25 行: ' + lines);
    const geom = await js(`JSON.stringify((function(){
      var e = document.querySelector('.monaco-editor') || document.querySelector('.view-lines');
      if (!e) return null;
      var r = e.getBoundingClientRect();
      return { x: Math.round(r.x+r.width/2), y: Math.round(r.y+r.height/2), w: Math.round(r.width), h: Math.round(r.height) };
    })())`);
    console.log('编辑区几何: ' + geom);
  }

  ws.close();
  process.exit(0);
})().catch(e => { console.log('ERR ' + e.message); process.exit(1); });
