// 验证编辑器代码区到底能不能编辑：点某一行 → 输入一个字符 → 看这行变没变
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
  const t = list.find(x => x.type === 'page' && x.url.includes('/editor/'));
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
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.result.exceptionDetails) return 'EXC ' + JSON.stringify(r.result.exceptionDetails).slice(0, 200);
    return r.result.result.value;
  };
  const click = async (x, y) => {
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
  };

  const lines0 = await js(`JSON.stringify([].slice.call(document.querySelectorAll('.view-line')).slice(0,3).map(function(x){return x.innerText}))`);
  console.log('前 3 行(改前): ' + lines0);

  const r = JSON.parse(await js(`JSON.stringify((function(){
    var a = document.querySelectorAll('.view-line');
    if (!a.length) return null;
    var b = a[0].getBoundingClientRect();
    return {x: Math.round(b.x + 40), y: Math.round(b.y + b.height/2), w: Math.round(b.width)};
  })())`));
  console.log('第 1 行位置: ' + JSON.stringify(r));

  await click(r.x, r.y);
  await sleep(700);

  const focused = await js(`(function(){var a=document.activeElement;return a? (a.tagName+'.'+String(a.className).slice(0,50)) : 'null'})()`);
  console.log('焦点元素: ' + focused);

  await send('Input.insertText', { text: 'KCX' });
  await sleep(1200);

  const lines1 = await js(`JSON.stringify([].slice.call(document.querySelectorAll('.view-line')).slice(0,3).map(function(x){return x.innerText}))`);
  console.log('前 3 行(改后): ' + lines1);

  console.log(lines0 === lines1 ? '✗ 内容没变 —— 代码区不可编辑' : '✓ 可以编辑');

  ws.close();
  process.exit(0);
})().catch(e => { console.log('ERR ' + e.message); process.exit(1); });
