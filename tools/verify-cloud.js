// 核对云端四个文件是否含本次改动的标记串
const http = require('http');
const get = p => new Promise((res, rej) => {
  http.get({ host: '127.0.0.1', port: 9222, path: p }, r => {
    let b = ''; r.on('data', c => b += c); r.on('end', () => { try { res(JSON.parse(b)); } catch { res(b); } });
  }).on('error', rej);
});
const sleep = ms => new Promise(r => setTimeout(r, ms));

const TARGETS = [
  ['pages/index/index.wxml', 'has-tabs'],
  ['pages/index/index.js', 'startWatch'],
  ['utils/net.js', 'startLanWatch'],
  ['components/kctabs/kctabs.js', 'redirectTo']
];

const CLICK = `function(name){
  var c = document.querySelector('.file-tree-container');
  if (!c) return 'no tree';
  var all = [].slice.call(c.querySelectorAll('div'));
  var cands = all.filter(function(e){
    var t = (e.innerText || '').trim().split(String.fromCharCode(10))[0].trim();
    return t === name && e.children.length <= 3;
  }).sort(function(a,b){ return (a.innerText||'').length - (b.innerText||'').length; });
  if (!cands.length) return 'no row';
  var row = cands[0], r = row.getBoundingClientRect();
  var o = { bubbles:true, cancelable:true, clientX:r.x+30, clientY:r.y+r.height/2, button:0 };
  ['mousedown','mouseup','click'].forEach(function(t){ row.dispatchEvent(new MouseEvent(t,o)); });
  return 'ok';
}`;

const CURPATH = `(function(){
  var els = [].slice.call(document.querySelectorAll('div,span'));
  for (var i=0;i<els.length;i++){ var t=(els[i].innerText||'').trim();
    if (/^页面路径：/.test(t)) return t.split(String.fromCharCode(10))[0].replace('页面路径：','').trim(); }
  return '';
})()`;

(async () => {
  const list = await get('/json/list');
  const page = list.find(t => (t.url || '').includes('/editor/'));
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; setTimeout(() => rej(new Error('ws')), 8000); });
  let id = 0; const pend = new Map();
  ws.onmessage = ev => { const m = JSON.parse(ev.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } };
  const send = (method, params = {}) => new Promise((res, rej) => {
    const i = ++id; const tm = setTimeout(() => { pend.delete(i); rej(new Error('timeout')); }, 25000);
    pend.set(i, m => { clearTimeout(tm); res(m); });
    ws.send(JSON.stringify({ id: i, method, params }));
  });
  const js = async expr => {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.result.exceptionDetails) return 'EXC';
    return r.result.result.value;
  };

  for (const [rel, marker] of TARGETS) {
    const segs = rel.split('/'); const base = segs.pop();
    const click = (n) => js(`(${CLICK})(${JSON.stringify(n)})`);

    let cur = await js(CURPATH);
    if (!cur || !cur.endsWith(rel)) {
      await click(base);
      await sleep(1000);
      cur = await js(CURPATH);
      if (!cur || !cur.endsWith(rel)) {
        for (const s of segs) { await click(s); await sleep(700); }
        await click(base); await sleep(1000);
        cur = await js(CURPATH);
      }
    }
    // Monaco 虚拟化：只渲染可视区行。先把编辑器滚到底，再读一遍，
    // 否则文件后段的标记串（如 net.js 200 行后的 startLanWatch）永远读不到。
    const collect = `(function(){
      return [].slice.call(document.querySelectorAll('.monaco-editor .view-line'))
        .map(function(e){return e.innerText||''}).join(String.fromCharCode(10));
    })()`;
    const scrollToEnd = `(function(){
      var el = document.querySelector('.monaco-scrollable-element');
      if (!el) return 'no scroll el';
      var best = null;
      [el].concat([].slice.call(el.querySelectorAll('*'))).forEach(function(n){
        if (n.scrollHeight > n.clientHeight + 20 && (!best || n.scrollHeight > best.scrollHeight)) best = n;
      });
      if (!best) return 'no scroller';
      best.scrollTop = best.scrollHeight;
      return 'scrolled ' + best.scrollHeight;
    })()`;

    let text = await js(collect) || '';
    let has = text.indexOf(marker) >= 0;
    if (!has) {
      await js(scrollToEnd);
      await sleep(600);
      const tail = await js(collect) || '';
      has = tail.indexOf(marker) >= 0;
      if (!has) {
        // 再补一次：部分版本编辑器滚动在 .monaco-editor 自身
        await js(`(function(){var e=document.querySelector('.monaco-editor');if(e){e.scrollTop=e.scrollHeight;}return 1;})()`);
        await sleep(500);
        has = ((await js(collect)) || '').indexOf(marker) >= 0;
      }
    }
    console.log((has ? '✓' : '✗') + ' ' + rel + '  含 "' + marker + '": ' + has + '   当前=' + cur);
  }

  ws.close(); process.exit(0);
})().catch(e => { console.log('ERR ' + e.message); process.exit(1); });
