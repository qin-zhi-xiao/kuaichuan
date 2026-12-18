// 右键文件树里的 app.json，看看有没有「删除 / 新建文件」这类操作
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

  const TARGET = process.argv[2] || 'app.json';
  const row = await js(`JSON.stringify((function(){
    var rows = [].slice.call(document.querySelectorAll('.file-tree-container *')).filter(function(x){
      return (x.innerText||'').trim().split(String.fromCharCode(10))[0].trim() === ${JSON.stringify(TARGET)};
    }).map(function(x){ var r = x.getBoundingClientRect(); return {x:Math.round(r.x+r.width/2), y:Math.round(r.y+r.height/2), h:Math.round(r.height), w:Math.round(r.width)}; })
      .filter(function(o){ return o.w > 0 && o.h > 0 && o.h < 40; })
      .sort(function(a,b){ return b.h - a.h; });
    return rows[0] || null;
  })())`);
  console.log(TARGET + ' 行: ' + row);
  const r = JSON.parse(row);
  if (!r) { console.log('找不到'); ws.close(); process.exit(1); }

  // 先把这一行滚到可视区中间，否则右键点在视口外，菜单不会弹
  await js(`(function(){
    var c=document.querySelector('.file-tree-container');
    var el=[].slice.call(c.querySelectorAll('div')).find(function(e){
      return ((e.innerText||'').trim().split(String.fromCharCode(10))[0]||'').trim()===${JSON.stringify(TARGET)}
             && e.getBoundingClientRect().height<40;});
    if(el) el.scrollIntoView({block:'center'});
    return 'ok';
  })()`);
  await sleep(800);
  const r2 = JSON.parse(await js(`JSON.stringify((function(){
    var c=document.querySelector('.file-tree-container');
    var el=[].slice.call(c.querySelectorAll('div')).find(function(e){
      return ((e.innerText||'').trim().split(String.fromCharCode(10))[0]||'').trim()===${JSON.stringify(TARGET)}
             && e.getBoundingClientRect().height<40;});
    if(!el) return null;
    var b=el.getBoundingClientRect();
    return {x:Math.round(b.x+b.width/2), y:Math.round(b.y+b.height/2)};
  })())`));
  console.log('滚动后行: ' + JSON.stringify(r2));
  if (!r2) { ws.close(); process.exit(1); }

  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: r2.x, y: r2.y });
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: r2.x, y: r2.y, button: 'right', clickCount: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: r2.x, y: r2.y, button: 'right', clickCount: 1 });
  await sleep(1500);

  // 菜单里出现的新项
  const menu = await js(`JSON.stringify([].slice.call(document.querySelectorAll('[class*=menu],[class*=context],[class*=dropdown],li,div')).filter(function(x){
    var t=(x.innerText||'').trim();
    return t && t.length < 30 && x.getBoundingClientRect().height > 20 && x.getBoundingClientRect().height < 60 &&
      /删除|新建|重命名|复制|下载|格式化/.test(t);
  }).map(function(x){ var b=x.getBoundingClientRect(); return {t:(x.innerText||'').trim().slice(0,20), x:Math.round(b.x+b.width/2), y:Math.round(b.y+b.height/2)}; }).slice(0,12))`);
  console.log('右键菜单候选: ' + menu);

  const shot = await send('Page.captureScreenshot', { format: 'png' });
  require('fs').writeFileSync('_menu.png', Buffer.from(shot.result.data, 'base64'));
  console.log('截图 _menu.png');

  ws.close();
  process.exit(0);
})().catch(e => { console.log('ERR ' + e.message); process.exit(1); });
