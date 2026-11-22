// 探测编辑器 DOM 结构：文件树容器、行结构、底部路径提示
const http = require('http');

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
  if (!page) { console.log('no editor page'); process.exit(1); }

  const ws = new WebSocket(page.webSocketDebuggerUrl);
  let id = 0; const pend = new Map();
  ws.onmessage = ev => { const m = JSON.parse(ev.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } };
  const send = (method, params = {}) => new Promise((res, rej) => {
    const i = ++id;
    const t = setTimeout(() => { pend.delete(i); rej(new Error(method + ' timeout')); }, 15000);
    pend.set(i, m => { clearTimeout(t); res(m); });
    ws.send(JSON.stringify({ id: i, method, params }));
  });
  const evalJs = async expr => {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.result.exceptionDetails) return 'EXC ' + JSON.stringify(r.result.exceptionDetails).slice(0, 200);
    return r.result.result.value;
  };

  await new Promise(r => setTimeout(r, 400));

  const probe = `JSON.stringify((function(){
    var out = {};
    // 1. 可能的文件树容器
    var sels = ['.file-tree-container','[class*=file-tree]','[class*=fileTree]','[class*=explorer]','[class*=tree]'];
    out.containers = [];
    sels.forEach(function(s){
      var e = document.querySelector(s);
      if (e) out.containers.push(s + ' -> ' + e.className + ' / children=' + e.children.length);
    });
    // 2. 底部路径区
    var all = [].slice.call(document.querySelectorAll('div,span'));
    out.pathEls = all.filter(function(x){ return /页面路径/.test((x.innerText||'').slice(0,20)); })
      .slice(0,3).map(function(x){ return (x.innerText||'').trim().slice(0,60); });
    // 3. 树里含 index.wxss 的行
    out.hits = all.filter(function(x){
      var t = (x.innerText||'').trim();
      return t === 'index.wxss' || t === 'pages' || t === 'index';
    }).slice(0,10).map(function(x){
      var r = x.getBoundingClientRect();
      return { t:(x.innerText||'').trim().slice(0,20), cls:String(x.className).slice(0,40), x:Math.round(r.x), y:Math.round(r.y), w:Math.round(r.width), h:Math.round(r.height) };
    });
    return out;
  })())`;
  console.log(await evalJs(probe));

  ws.close();
  process.exit(0);
})().catch(e => { console.log('ERR ' + e.message); process.exit(1); });
