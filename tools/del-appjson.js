// 右键文件树 app.json → 删除文件，并把出现的确认框内容打出来（不自动确认）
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
  const findText = async text => {
    const s = await js(`JSON.stringify([].slice.call(document.querySelectorAll('div,span,a,button,li')).filter(function(x){return (x.innerText||'').trim()===${JSON.stringify(text)}}).map(function(x){var r=x.getBoundingClientRect();return {x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2),a:r.width*r.height}}).filter(function(o){return o.a>0}).sort(function(p,q){return p.a-q.a}))`);
    const arr = JSON.parse(s);
    return arr.length ? arr[0] : null;
  };

  const row = JSON.parse(await js(`JSON.stringify((function(){
    var rows = [].slice.call(document.querySelectorAll('.file-tree-container *')).filter(function(x){return (x.innerText||'').trim()==='app.json'})
      .map(function(x){var r=x.getBoundingClientRect();return {x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2),h:r.height}})
      .sort(function(a,b){return b.h-a.h});
    return rows[0]||null;
  })())`));
  console.log('app.json 行: ' + JSON.stringify(row));
  if (!row) { ws.close(); process.exit(1); }

  await click(row.x, row.y, 'right');
  await sleep(1200);

  const del = await findText('删除文件');
  console.log('删除文件项: ' + JSON.stringify(del));
  if (!del) { console.log('没有右键菜单'); ws.close(); process.exit(1); }

  await click(del.x, del.y, 'left');
  await sleep(1500);

  console.log('---- 确认框正文 ----');
  console.log(await js('(document.body.innerText || "").slice(0, 600)'));
  console.log('---- 结束 ----');

  const ok = await findText('确定');
  const ok2 = await findText('删除');
  console.log('确定按钮: ' + JSON.stringify(ok) + '   删除按钮: ' + JSON.stringify(ok2));

  ws.close();
  process.exit(0);
})().catch(e => { console.log('ERR ' + e.message); process.exit(1); });
