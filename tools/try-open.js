// 探查：如何在这个编辑器里「打开」一个文件
// 逐步尝试 单击 / 双击，并每次报告底部「页面路径」和当前编辑器标题
const http = require('http');
const TARGET = process.argv[2] || 'index.wxss';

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
  const page = list.find(t => t.type === 'page' && t.url.includes('/editor/'));
  if (!page) { console.log('no editor'); process.exit(1); }
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  let id = 0; const pend = new Map();
  ws.onmessage = ev => { const m = JSON.parse(ev.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } };
  const send = (method, params = {}) => new Promise((res, rej) => {
    const i = ++id;
    const t = setTimeout(() => { pend.delete(i); rej(new Error(method + ' timeout')); }, 15000);
    pend.set(i, m => { clearTimeout(t); res(m); });
    ws.send(JSON.stringify({ id: i, method, params }));
  });
  const js = async expr => {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.result.exceptionDetails) return 'EXC ' + JSON.stringify(r.result.exceptionDetails).slice(0, 300);
    return r.result.result.value;
  };
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const mouse = async (x, y, clickCount) => {
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount });
  };

  const locate = async name => {
    const s = await js(`JSON.stringify((function(){
      var t = ${JSON.stringify('__NAME__')}.replace('__NAME__', ${JSON.stringify(name)});
      return [].slice.call(document.querySelectorAll('div,span')).filter(function(x){
        return (x.innerText||'').trim() === t;
      }).map(function(x){
        var r = x.getBoundingClientRect();
        return { h: r.height, x: Math.round(r.x + r.width/2), y: Math.round(r.y + r.height/2) };
      }).sort(function(a,b){ return b.h - a.h; });
    })())`);
    const a = JSON.parse(s);
    return a.length ? a[0] : null;
  };
  const state = async () => {
    const p = await js(`(()=>{var m=document.body.innerText.match(/页面路径[:：]\\s*([^\\n]+)/);return m?m[1].trim():'(无)'})()`);
    return p;
  };

  await sleep(300);

  // 先确保树展开：pages -> index
  for (const f of ['pages', 'index']) {
    let hit = await locate(f);
    if (!hit) { console.log('找不到文件夹行 ' + f); break; }
    await mouse(hit.x, hit.y, 1);
    await sleep(900);
    console.log('点 ' + f + ' 之后，' + TARGET + ' 可见: ' + (!!(await locate(TARGET))));
    if (await locate(TARGET)) break;
  }

  let row = await locate(TARGET);
  if (!row) { console.log('展开后仍看不到 ' + TARGET); ws.close(); process.exit(1); }
  console.log('目标行坐标: ' + JSON.stringify(row));
  console.log('初始路径: ' + await state());

  // 试单击
  await mouse(row.x, row.y, 1);
  await sleep(1500);
  console.log('单击后: ' + await state());

  // 试双击
  await mouse(row.x, row.y, 1);
  await mouse(row.x, row.y, 2);
  await sleep(1500);
  console.log('双击后: ' + await state());

  // 看看代码区顶部显示的当前文件
  const head = await js(`(()=>{
    var el = document.querySelector('.file-tree-container');
    var mono = document.querySelector('[class*=monaco]') || document.querySelector('[class*=editor-]');
    var t = (document.body.innerText||'').split('\\n').slice(0,40).join(' | ');
    return t.slice(0,400);
  })()`);
  console.log('页面文本前 400 字: ' + head);

  ws.close();
  process.exit(0);
})().catch(e => { console.log('ERR ' + e.message); process.exit(1); });
