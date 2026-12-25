// 探测：编辑器到底在哪（iframe? 全局变量? 用的什么编辑器库）
const http = require('http');
const getJson = p => new Promise((res, rej) => {
  http.get({ host: '127.0.0.1', port: 9222, path: p }, r => {
    let b = ''; r.on('data', c => b += c);
    r.on('end', () => { try { res(JSON.parse(b)); } catch (e) { rej(e); } });
  }).on('error', rej);
});
(async () => {
  const list = await getJson('/json/list');
  console.log('=== 所有 page/iframe target ===');
  list.filter(x => x.type === 'page' || x.type === 'iframe').forEach(x => {
    console.log(`  [${x.type}] ${x.title} :: ${x.url}`);
    console.log(`     ws=${x.webSocketDebuggerUrl}`);
  });
  const t = list.find(x => x.type === 'page' && x.url.includes('/editor/'));
  if (!t) { console.log('没有编辑器页'); process.exit(1); }
  const ws = new WebSocket(t.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; setTimeout(() => rej(new Error('ws 超时')), 8000); });
  let id = 0; const pend = new Map();
  ws.onmessage = ev => { const m = JSON.parse(ev.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } };
  const send = (method, params = {}) => new Promise((res, rej) => {
    const i = ++id; const tm = setTimeout(() => { pend.delete(i); rej(new Error(method + ' timeout')); }, 30000);
    pend.set(i, m => { clearTimeout(tm); res(m); }); ws.send(JSON.stringify({ id: i, method, params }));
  });
  const js = async expr => {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true });
    if (r.result.exceptionDetails) return 'EXC:' + JSON.stringify((r.result.exceptionDetails.exception && r.result.exceptionDetails.exception.description) || '').slice(0, 300);
    return r.result.result.value;
  };

  console.log('\n=== iframe 数量 ===');
  console.log(await js('document.querySelectorAll("iframe").length'));
  console.log('\n=== iframe 详情 ===');
  console.log(await js(`(function(){
    return Array.prototype.map.call(document.querySelectorAll('iframe'), function(f,i){
      return i+': src='+(f.src||'(无)')+' id='+(f.id||'')+' cls='+(f.className||'')+' w='+f.clientWidth+' h='+f.clientHeight;
    }).join('\\n');
  })()`));

  console.log('\n=== 页面里的全局编辑器痕迹 ===');
  console.log(await js(`(function(){
    var keys=Object.keys(window).filter(function(k){return /monaco|editor|code|ide|vscode|ace|codemirror/i.test(k);});
    return keys.slice(0,60).join(', ');
  })()`));

  console.log('\n=== 代码区 DOM 特征 ===');
  console.log(await js(`(function(){
    var sels=['.monaco-editor','.view-lines','.view-line','.CodeMirror','#code','.code-editor','[class*="editor"]','[class*="code"]'];
    return sels.map(function(s){
      var n=document.querySelectorAll(s);
      return s+' -> '+n.length+(n.length?' (first cls='+(n[0].className||'').toString().slice(0,90)+')':'');
    }).join('\\n');
  })()`));

  console.log('\n=== 可见文本前 1500 字 ===');
  console.log(await js('(document.body.innerText||"").slice(0,1500)'));

  ws.close(); process.exit(0);
})().catch(e => { console.log('ERR ' + e.message); process.exit(1); });
