// 修 components/kctabs/kctabs.json：先列出树里所有行的原始文本，再按包含匹配点开，写入正确内容
const http = require('http');
const get = p => new Promise((res, rej) => {
  http.get({ host: '127.0.0.1', port: 9222, path: p }, r => {
    let b = ''; r.on('data', c => b += c); r.on('end', () => { try { res(JSON.parse(b)); } catch { res(b); } });
  }).on('error', rej);
});
const sleep = ms => new Promise(r => setTimeout(r, ms));

const CONTENT = '{\n  "component": true\n}\n';

(async () => {
  const list = await get('/json/list');
  const page = list.find(t => (t.url || '').includes('/editor/'));
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; setTimeout(() => rej(new Error('ws')), 8000); });
  let id = 0; const pend = new Map();
  ws.onmessage = ev => { const m = JSON.parse(ev.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } };
  const send = (method, params = {}) => new Promise((res, rej) => {
    const i = ++id; const tm = setTimeout(() => { pend.delete(i); rej(new Error('timeout ' + method)); }, 20000);
    pend.set(i, m => { clearTimeout(tm); res(m); });
    ws.send(JSON.stringify({ id: i, method, params }));
  });
  const js = async expr => {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.result.exceptionDetails) return 'EXC';
    return r.result.result.value;
  };

  console.log('---- 所有树行原始文本 ----');
  console.log(await js(`(function(){
    var c = document.querySelector('.file-tree-container');
    var out = [];
    [].slice.call(c.querySelectorAll('div')).forEach(function(e){
      var t = (e.innerText||'').trim().split(String.fromCharCode(10))[0].trim();
      if (t && t.length < 40) out.push(JSON.stringify(t) + '(' + e.children.length + ')');
    });
    return out.slice(0, 60).join(' ');
  })()`));

  // 按包含匹配点开
  const openBy = async (needle) => await js(`(function(){
    var c = document.querySelector('.file-tree-container');
    var all = [].slice.call(c.querySelectorAll('div'));
    var hit = all.filter(function(e){
      var t = (e.innerText||'').trim().split(String.fromCharCode(10))[0].trim();
      return t.indexOf(${JSON.stringify(needle)}) >= 0 && e.children.length <= 3;
    }).sort(function(a,b){ return (a.innerText||'').length - (b.innerText||'').length; });
    if (!hit.length) return 'no row';
    var row = hit[0], r = row.getBoundingClientRect();
    var o = { bubbles:true, cancelable:true, clientX:r.x+10, clientY:r.y+r.height/2, button:0 };
    ['mousedown','mouseup','click'].forEach(function(t){ row.dispatchEvent(new MouseEvent(t,o)); });
    return 'clicked ' + (row.innerText||'').trim().split(String.fromCharCode(10))[0].trim();
  })()`);

  for (const n of ['kctabs', 'kctabs.json', 'kctabs.json']) {
    console.log('点 ' + n + ': ' + await openBy(n));
    await sleep(1200);
  }

  console.log('路径: ' + await js(`(function(){
    var els = [].slice.call(document.querySelectorAll('div,span'));
    for (var i=0;i<els.length;i++){ var t=(els[i].innerText||'').trim();
      if (/^页面路径：/.test(t)) return t.split(String.fromCharCode(10))[0]; }
    return '(无)';
  })()`));

  console.log('首行: ' + await js(`(function(){var a=document.querySelectorAll('.view-line');return a.length?(a[0].innerText||'').trim():'(空)';})()`));

  ws.close(); process.exit(0);
})().catch(e => { console.log('ERR ' + e.message); process.exit(1); });
