const http = require('http');
const getJson = p => new Promise((res, rej) => {
  http.get({ host: '127.0.0.1', port: 9222, path: p }, r => {
    let b = ''; r.on('data', c => b += c);
    r.on('end', () => { try { res(JSON.parse(b)); } catch (e) { rej(e); } });
  }).on('error', rej);
});
(async () => {
  const list = await getJson('/json/list');
  const t = list.find(x => x.type === 'page');
  const ws = new WebSocket(t.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; setTimeout(() => rej(new Error('ws timeout')), 8000); });
  let id = 0; const pend = new Map();
  ws.onmessage = ev => { const m = JSON.parse(ev.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } };
  const send = (method, params = {}) => new Promise((res, rej) => {
    const i = ++id; const tm = setTimeout(() => { pend.delete(i); rej(new Error(method + ' timeout')); }, 30000);
    pend.set(i, m => { clearTimeout(tm); res(m); }); ws.send(JSON.stringify({ id: i, method, params }));
  });
  const js = async e => {
    const r = await send('Runtime.evaluate', { expression: e, returnByValue: true });
    if (r.result.exceptionDetails) return 'EXC:' + JSON.stringify((r.result.exceptionDetails.exception && r.result.exceptionDetails.exception.description) || '').slice(0, 300);
    return r.result.result.value;
  };
  console.log('=== script src ===');
  console.log(await js('Array.prototype.map.call(document.querySelectorAll("script[src]"),function(s){return s.src;}).join("\\n")'));
  console.log('\n=== 可见 div ===');
  console.log(await js('Array.prototype.map.call(document.querySelectorAll("div[id],div[class]"),function(d){return (d.id?"#"+d.id:"")+(d.className?"."+String(d.className).slice(0,50):"")+" ["+d.clientWidth+"x"+d.clientHeight+"]";}).filter(function(s){return /\\[[1-9]/.test(s);}).slice(0,30).join("\\n")'));
  console.log('\n=== localStorage 键 ===');
  console.log(await js('Object.keys(localStorage).slice(0,40).join(", ")'));
  console.log('\n=== cookie 有无 ===');
  console.log(await js('document.cookie.length'));
  ws.close(); process.exit(0);
})().catch(e => { console.log('ERR ' + e.message); process.exit(1); });
