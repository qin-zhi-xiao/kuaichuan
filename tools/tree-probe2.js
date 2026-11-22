// 诊断2：elementFromPoint 在 (350,192) 命中了什么，以及直接 DOM 事件能否展开
const http = require('http');
const get = p => new Promise((res, rej) => {
  http.get({ host: '127.0.0.1', port: 9222, path: p }, r => {
    let b = ''; r.on('data', c => b += c); r.on('end', () => { try { res(JSON.parse(b)); } catch { res(b); } });
  }).on('error', rej);
});
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  const list = await get('/json/list');
  const page = list.find(t => (t.url || '').includes('/editor/'));
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; setTimeout(() => rej(new Error('ws')), 8000); });
  let id = 0; const pend = new Map();
  ws.onmessage = ev => { const m = JSON.parse(ev.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } };
  const send = (method, params = {}) => new Promise((res, rej) => {
    const i = ++id; const tm = setTimeout(() => { pend.delete(i); rej(new Error('timeout')); }, 20000);
    pend.set(i, m => { clearTimeout(tm); res(m); });
    ws.send(JSON.stringify({ id: i, method, params }));
  });
  const js = async expr => {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.result.exceptionDetails) return 'EXC';
    return r.result.result.value;
  };

  console.log('视口: ' + await js('innerWidth + "x" + innerHeight + " dpr=" + devicePixelRatio'));
  console.log('(350,192) 命中: ' + await js(`(function(){
    var e = document.elementFromPoint(350,192);
    if (!e) return 'null';
    var path = [];
    for (var i=0;i<5&&e;i++){ path.push(e.tagName + '.' + String(e.className||'').slice(0,30)); e = e.parentElement; }
    return path.join(' < ');
  })()`));

  console.log('(350,192) 命中元素文本: ' + await js(`(function(){
    var e = document.elementFromPoint(350,192);
    return e ? (e.innerText||'').trim().split(String.fromCharCode(10))[0] : 'null';
  })()`));

  // 找 pages 行的 DOM，直接派发 mousedown/mouseup/click
  console.log('直接派发事件: ' + await js(`(function(){
    var c = document.querySelector('.file-tree-container');
    var all = [].slice.call(c.querySelectorAll('div'));
    var row = null;
    for (var i=0;i<all.length;i++){
      var t = (all[i].innerText||'').trim().split(String.fromCharCode(10))[0].trim();
      if (t === 'pages' && all[i].children.length <= 3) { row = all[i]; break; }
    }
    if (!row) return 'no row';
    var r = row.getBoundingClientRect();
    var x = r.x + 10, y = r.y + r.height/2;
    var opts = {bubbles:true, cancelable:true, clientX:x, clientY:y, button:0};
    ['mousedown','mouseup','click','dblclick'].forEach(function(t){
      row.dispatchEvent(new MouseEvent(t, opts));
    });
    return 'dispatched at ' + Math.round(x) + ',' + Math.round(y) + ' on ' + row.tagName + '.' + String(row.className||'');
  })()`));

  await sleep(1500);
  console.log('派发后树: ' + await js(`(function(){
    var c = document.querySelector('.file-tree-container');
    return [].slice.call(c.querySelectorAll('div')).filter(function(e){
      var t=(e.innerText||'').trim().split(String.fromCharCode(10))[0].trim();
      return t && t.length<40 && e.children.length<=3;
    }).map(function(e){return (e.innerText||'').trim().split(String.fromCharCode(10))[0].trim();}).join(' | ');
  })()`));

  ws.close(); process.exit(0);
})().catch(e => { console.log('ERR ' + e.message); process.exit(1); });
