// 找 Monaco 实例入口（window.monaco 不存在，但 DOM 是 monaco 的）
const http = require('http');
const getJson = p => new Promise((res, rej) => {
  http.get({ host: '127.0.0.1', port: 9222, path: p }, r => {
    let b = ''; r.on('data', c => b += c);
    r.on('end', () => { try { res(JSON.parse(b)); } catch (e) { rej(e); } });
  }).on('error', rej);
});
(async () => {
  const list = await getJson('/json/list');
  const t = list.find(x => x.type === 'page' && x.url.includes('/editor/'));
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
    if (r.result.exceptionDetails) return 'EXC:' + JSON.stringify((r.result.exceptionDetails.exception && r.result.exceptionDetails.exception.description) || '').slice(0, 400);
    return r.result.result.value;
  };

  console.log('=== AMD loader ===');
  console.log('require: ' + await js('typeof window.require') + '  define: ' + await js('typeof window.define'));
  console.log('require.amd: ' + await js('(window.require&&window.require.amd)?"有":"无"'));

  console.log('\n=== wechatide 顶层键 ===');
  console.log(await js('(function(){try{return Object.keys(window.wechatide||{}).slice(0,80).join(", ");}catch(e){return "ERR "+e.message;}})()'));

  console.log('\n=== 扫 window 找 editor.getModels ===');
  console.log(await js(`(function(){
    var out=[];
    for (var k in window) {
      try {
        var v = window[k];
        if (v && typeof v === 'object' && v.editor && typeof v.editor.getModels === 'function') { out.push('window.'+k+'.editor.getModels'); continue; }
        if (v && typeof v.getModels === 'function' && typeof v.createModel === 'function') { out.push('window.'+k+'.getModels'); }
      } catch (e) {}
    }
    return out.join(' | ') || '(没找到)';
  })()`));

  console.log('\n=== 试 require("vs/editor/editor.main") ===');
  console.log(await js(`(function(){
    try {
      if (typeof window.require !== 'function') return 'no require';
      var m = window.require('vs/editor/editor.main');
      return 'OK keys=' + Object.keys(m||{}).slice(0,20).join(',');
    } catch(e) { return 'ERR ' + e.message; }
  })()`));

  console.log('\n=== .monaco-editor 节点上的挂载属性 ===');
  console.log(await js(`(function(){
    var el = document.querySelector('.monaco-editor');
    if (!el) return 'no el';
    var keys = [];
    for (var k in el) { if (k.indexOf('_') === 0 || k.indexOf('vs') === 0 || /editor|code|model/i.test(k)) keys.push(k); }
    var own = Object.getOwnPropertyNames(el).filter(function(k){return /editor|code|model|monaco/i.test(k);});
    return 'forin: ' + keys.slice(0,40).join(',') + '\\nown: ' + own.join(',');
  })()`));

  console.log('\n=== MonacoEnvironment ===');
  console.log(await js('JSON.stringify(Object.keys(window.MonacoEnvironment||{}))'));

  ws.close(); process.exit(0);
})().catch(e => { console.log('ERR ' + e.message); process.exit(1); });
