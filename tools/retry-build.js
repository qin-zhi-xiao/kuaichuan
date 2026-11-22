// 点编辑器里的「运行」按钮，看 build 失败是否是陈旧状态
const http = require('http');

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
  const list = await getJson('/json/list');
  const t = list.find(x => x.url.includes('/editor/'));
  const ws = new WebSocket(t.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; setTimeout(() => rej(new Error('ws 超时')), 8000); });
  let id = 0; const pend = new Map();
  ws.onmessage = ev => { const m = JSON.parse(ev.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } };
  const send = (method, params = {}) => new Promise((res, rej) => {
    const i = ++id;
    const timer = setTimeout(() => { pend.delete(i); rej(new Error(method + ' timeout')); }, 20000);
    pend.set(i, m => { clearTimeout(timer); res(m); });
    ws.send(JSON.stringify({ id: i, method, params }));
  });
  const js = async expr => {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true });
    if (r.result.exceptionDetails) return 'EXC';
    return r.result.result.value;
  };

  const btn = await js(`JSON.stringify([].slice.call(document.querySelectorAll('div,span,a,button')).filter(function(x){return (x.innerText||'').trim()==='运行'}).map(function(x){var r=x.getBoundingClientRect();return {x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2),a:r.width*r.height}}).filter(function(o){return o.a>0}))`);
  console.log('运行按钮: ' + btn);
  const arr = JSON.parse(btn);
  if (!arr.length) { console.log('找不到运行按钮'); ws.close(); process.exit(1); }

  const o = arr[0];
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: o.x, y: o.y });
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: o.x, y: o.y, button: 'left', clickCount: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: o.x, y: o.y, button: 'left', clickCount: 1 });
  await sleep(15000);

  console.log('点后状态: ' + await js(`JSON.stringify((function(){var t=document.body.innerText||"";return {fail:/加载失败/.test(t),build:/Build server request failed/.test(t)}})())`));
  const err = await js(`(()=>{var m=(document.body.innerText||"").match(/Build server request failed[^\\n]*/);return m?m[0]:"(无构建错误)"})()`);
  console.log('构建错误: ' + err);

  ws.close();
  process.exit(0);
})().catch(e => { console.log('ERR ' + e.message); process.exit(1); });
