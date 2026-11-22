// 逐步点 components → kctabs → kctabs.json，每步报告 curPath 与树状态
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

  const CLICK = `function(name, dbl){
    var c = document.querySelector('.file-tree-container');
    if (!c) return 'no tree';
    var all = [].slice.call(c.querySelectorAll('div'));
    var cands = all.filter(function(e){
      var t = (e.innerText || '').trim().split(String.fromCharCode(10))[0].trim();
      return t === name && e.children.length <= 3;
    }).sort(function(a,b){ return (a.innerText||'').length - (b.innerText||'').length; });
    if (!cands.length) return 'no row';
    var row = cands[0], r = row.getBoundingClientRect();
    var o = { bubbles:true, cancelable:true, clientX:r.x+10, clientY:r.y+r.height/2, button:0 };
    ['mousedown','mouseup','click'].forEach(function(t){ row.dispatchEvent(new MouseEvent(t,o)); });
    if (dbl) ['mousedown','mouseup','click','dblclick'].forEach(function(t){ row.dispatchEvent(new MouseEvent(t,o)); });
    return 'ok';
  }`;

  const tree = () => js(`(function(){
    var c = document.querySelector('.file-tree-container');
    return [].slice.call(c.querySelectorAll('div')).filter(function(e){
      var t=(e.innerText||'').trim().split(String.fromCharCode(10))[0].trim();
      return t && t.length<40 && e.children.length<=3;
    }).map(function(e){return (e.innerText||'').trim().split(String.fromCharCode(10))[0].trim();}).join(' ');
  })()`);

  const path = () => js(`(function(){
    var els = [].slice.call(document.querySelectorAll('div,span'));
    for (var i=0;i<els.length;i++){
      var t = (els[i].innerText||'').trim();
      if (/^页面路径：/.test(t)) return t.split(String.fromCharCode(10))[0];
    }
    return '(无)';
  })()`);

  const tabs = () => js(`(function(){
    var m = document.querySelector('.monaco-editor');
    var els = [].slice.call(document.querySelectorAll('[class*=tab]'));
    return els.map(function(e){return (e.innerText||'').trim();}).filter(function(t){return t && t.length<30;}).slice(0,10).join(' / ');
  })()`);

  for (const step of [['components', false], ['kctabs', false], ['kctabs.json', false], ['kctabs.json', true]]) {
    console.log('点击 ' + step[0] + (step[1] ? '（双击）' : '') + ': ' + await js(`(${CLICK})(${JSON.stringify(step[0])}, ${step[1]})`));
    await sleep(1200);
    console.log('  路径: ' + await path());
    console.log('  树: ' + await tree());
  }

  console.log('---- 代码区首行 ----');
  console.log(await js(`(function(){var a=document.querySelectorAll('.view-line');return a.length?(a[0].innerText||'').trim():'(空)';})()`));

  ws.close(); process.exit(0);
})().catch(e => { console.log('ERR ' + e.message); process.exit(1); });
