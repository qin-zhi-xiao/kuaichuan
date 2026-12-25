// 等加载完 -> 展开 utils -> 点开 relay.js
const http = require('http');
const getJson = p => new Promise((res, rej) => {
  http.get({ host: '127.0.0.1', port: 9222, path: p }, r => {
    let b = ''; r.on('data', c => b += c);
    r.on('end', () => { try { res(JSON.parse(b)); } catch (e) { rej(e); } });
  }).on('error', rej);
});
const sleep = ms => new Promise(r => setTimeout(r, ms));
(async () => {
  const list = await getJson('/json/list');
  const t = list.find(x => x.type === 'page');
  const ws = new WebSocket(t.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; setTimeout(() => rej(new Error('ws timeout')), 8000); });
  let id = 0; const pend = new Map();
  ws.onmessage = ev => { const m = JSON.parse(ev.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } };
  const send = (method, params = {}) => new Promise((res, rej) => {
    const i = ++id; const tm = setTimeout(() => { pend.delete(i); rej(new Error(method + ' timeout')); }, 40000);
    pend.set(i, m => { clearTimeout(tm); res(m); }); ws.send(JSON.stringify({ id: i, method, params }));
  });
  const js = async e => {
    const r = await send('Runtime.evaluate', { expression: e, returnByValue: true });
    if (r.result.exceptionDetails) return 'EXC:' + JSON.stringify((r.result.exceptionDetails.exception && r.result.exceptionDetails.exception.description) || '').slice(0, 300);
    return r.result.result.value;
  };
  await send('Page.bringToFront');

  // 等「加载中」消失
  for (let i = 0; i < 20; i++) {
    const txt = await js('document.body.innerText||""');
    if (txt.indexOf('加载中') < 0 && txt.indexOf('加载失败') < 0) { console.log('加载完成 (' + (i * 3) + 's)'); break; }
    await sleep(3000);
  }

  console.log('\n=== 文件树可见项 ===');
  console.log(await js(`(function(){
    var out=[];
    var els=document.querySelectorAll('[class*="tree"] *,[class*="file"] *,[class*="node"] *');
    for(var i=0;i<els.length;i++){
      var e=els[i]; var txt='';
      for(var j=0;j<e.childNodes.length;j++){ if(e.childNodes[j].nodeType===3) txt+=e.childNodes[j].nodeValue; }
      txt=txt.trim();
      if(txt && txt.length<30 && e.clientWidth>0){
        var r=e.getBoundingClientRect();
        out.push(txt+' @('+Math.round(r.left+r.width/2)+','+Math.round(r.top+r.height/2)+') .'+String(e.className).slice(0,40));
      }
    }
    return Array.from(new Set(out)).slice(0,30).join('\\n');
  })()`));

  console.log('\n=== monaco 状态 ===');
  console.log('monaco-editor: ' + await js('!!document.querySelector(".monaco-editor")'));
  console.log('view-lines: ' + await js('!!document.querySelector(".view-lines")'));
  console.log('view-line 数: ' + await js('document.querySelectorAll(".view-line").length'));
  console.log('首行: ' + await js('(function(){var a=document.querySelectorAll(".view-line");return a.length?(a[0].innerText||"").trim().slice(0,80):"(无)";})()'));
  console.log('错误面板: ' + await js('(function(){var t=document.body.innerText||"";var m=t.match(/Build server request failed[^\\n]*/);return m?m[0].slice(0,250):"(无)";})()'));

  ws.close(); process.exit(0);
})().catch(e => { console.log('ERR ' + e.message); process.exit(1); });
