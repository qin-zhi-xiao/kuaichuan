// 检查编译错误 + 列出顶部按钮坐标（发布 / 运行）
const http = require('http');
const getJson = p => new Promise((res, rej) => {
  http.get({ host: '127.0.0.1', port: 9222, path: p }, r => {
    let b = ''; r.on('data', c => b += c);
    r.on('end', () => { try { res(JSON.parse(b)); } catch (e) { rej(e); } });
  }).on('error', rej);
});
(async () => {
  const list = await getJson('/json/list');
  const t = list.find(x => x.type === 'page' && x.url.includes('edu.weixin.qq.com'));
  const ws = new WebSocket(t.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; setTimeout(() => rej(new Error('ws timeout')), 8000); });
  let id = 0; const pend = new Map();
  ws.onmessage = ev => { const m = JSON.parse(ev.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } };
  const send = (method, params = {}) => new Promise((res, rej) => {
    const i = ++id; const tm = setTimeout(() => { pend.delete(i); rej(new Error(method + ' timeout')); }, 45000);
    pend.set(i, m => { clearTimeout(tm); res(m); }); ws.send(JSON.stringify({ id: i, method, params }));
  });
  const js = async e => {
    const r = await send('Runtime.evaluate', { expression: e, returnByValue: true });
    if (r.result.exceptionDetails) return 'EXC:' + JSON.stringify((r.result.exceptionDetails.exception || {}).description || '').slice(0, 200);
    return r.result.result.value;
  };
  await send('Page.bringToFront');

  console.log('=== 错误面板 ===');
  console.log(await js(`(function(){
    var t=document.body.innerText||"";
    var m=t.match(/Build server request failed[\\s\\S]{0,300}/);
    if(m) return '还要修: '+m[0].replace(/\\n+/g,' | ').slice(0,350);
    return '(无构建错误) ' + (t.indexOf('错误信息')>=0 ? '但页面上有「错误信息」字样' : '');
  })()`));

  console.log('\n=== 顶部所有可点按钮（含坐标） ===');
  console.log(await js(`(function(){
    var out=[];
    var els=document.querySelectorAll('button,[role="button"],[class*="header-btn"],[class*="btn"]');
    for(var i=0;i<els.length;i++){
      var e=els[i];
      var txt=(e.innerText||e.title||e.getAttribute('aria-label')||'').trim();
      if(!txt || txt.length>20) continue;
      var r=e.getBoundingClientRect();
      if(r.width<=0||r.height<=0) continue;
      out.push(txt+' @('+Math.round(r.left+r.width/2)+','+Math.round(r.top+r.height/2)+') w='+Math.round(r.width));
    }
    return Array.from(new Set(out)).join('\\n');
  })()`));

  console.log('\n=== 页面路径提示 ===');
  console.log(await js(`(function(){var t=document.body.innerText||"";var m=t.match(/页面路径：[^\\n]*/g);return m?m.slice(0,3).join(' | '):'(无)';})()`));

  ws.close(); process.exit(0);
})().catch(e => { console.log('ERR ' + e.message); process.exit(1); });
