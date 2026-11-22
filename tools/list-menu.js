// 关掉当前弹窗，然后右键 app.json，把菜单里所有项和坐标全部列出来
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
    const timer = setTimeout(() => { pend.delete(i); rej(new Error('timeout')); }, 20000);
    pend.set(i, m => { clearTimeout(timer); res(m); });
    ws.send(JSON.stringify({ id: i, method, params }));
  });
  const js = async expr => {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true });
    if (r.result.exceptionDetails) return 'EXC';
    return r.result.result.value;
  };
  const click = async (x, y, btn) => {
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: btn, clickCount: 1 });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: btn, clickCount: 1 });
  };

  // 先按 Esc 关掉「请输入文件名」
  await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
  await sleep(1000);
  console.log('Esc 后还有「请输入文件名」吗: ' + await js('/请输入文件名/.test(document.body.innerText||"")'));

  const row = JSON.parse(await js(`JSON.stringify((function(){
    var rows = [].slice.call(document.querySelectorAll('.file-tree-container *')).filter(function(x){return (x.innerText||'').trim()==='app.json'})
      .map(function(x){var r=x.getBoundingClientRect();return {x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2),h:r.height}})
      .sort(function(a,b){return b.h-a.h});
    return rows[0]||null;
  })())`));
  console.log('app.json 行: ' + JSON.stringify(row));

  await click(row.x, row.y, 'right');
  await sleep(1500);

  const items = await js(`JSON.stringify([].slice.call(document.querySelectorAll('[class*=menu] *, [class*=menu], [class*=context] *')).filter(function(x){
    var t=(x.innerText||'').trim(); var b=x.getBoundingClientRect();
    return t && t.length<20 && b.height>16 && b.height<50 && b.width>20;
  }).map(function(x){var b=x.getBoundingClientRect();return {t:(x.innerText||'').trim(),x:Math.round(b.x+b.width/2),y:Math.round(b.y+b.height/2)}}).slice(0,25))`);
  console.log('菜单项: ' + items);

  ws.close();
  process.exit(0);
})().catch(e => { console.log('ERR ' + e.message); process.exit(1); });
