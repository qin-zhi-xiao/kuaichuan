// 检查编辑器是否有未保存标记、工具栏有哪些按钮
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
    if (r.result.exceptionDetails) return 'EXC:' + JSON.stringify((r.result.exceptionDetails.exception && r.result.exceptionDetails.exception.description) || '').slice(0, 300);
    return r.result.result.value;
  };
  await send('Page.bringToFront');

  console.log('=== 工具栏按钮 ===');
  console.log(await js(`(function(){
    var out=[];
    var els=document.querySelectorAll('button,[class*="toolbar-item"],[class*="btn"],[role="button"]');
    for(var i=0;i<els.length;i++){
      var e=els[i];
      var txt=(e.innerText||e.title||e.getAttribute('aria-label')||'').trim();
      if(txt && txt.length<30) out.push(txt);
    }
    return Array.from(new Set(out)).slice(0,50).join(' | ');
  })()`));

  console.log('\n=== 未保存标记（dirty） ===');
  console.log(await js(`(function(){
    var out=[];
    var els=document.querySelectorAll('[class*="dirty"],[class*="unsaved"],[class*="modified"],[class*="dot"]');
    for(var i=0;i<els.length;i++){
      var e=els[i]; var cs=getComputedStyle(e);
      if(cs.display!=='none' && cs.visibility!=='hidden' && e.clientWidth>0){
        out.push((e.className||'').toString().slice(0,70)+' w='+e.clientWidth);
      }
    }
    return out.slice(0,20).join('\\n') || '(没有 dirty 标记)';
  })()`));

  console.log('\n=== 标签页 ===');
  console.log(await js(`(function(){
    var out=[];
    var els=document.querySelectorAll('[class*="tab-item"],[class*="tabs"] [class*="item"],[class*="editor-tab"]');
    for(var i=0;i<els.length;i++){
      var e=els[i]; var txt=(e.innerText||'').trim();
      if(txt && txt.length<40) out.push(txt.replace(/\\n/g,'~')+' ['+(e.className||'').toString().slice(0,60)+']');
    }
    return out.slice(0,15).join('\\n') || '(无)';
  })()`));

  console.log('\n=== 状态栏 / 底部文本 ===');
  console.log(await js(`(function(){
    var els=document.querySelectorAll('[class*="status"],[class*="footer"],[class*="bottom"]');
    var out=[];
    for(var i=0;i<els.length;i++){
      var txt=(els[i].innerText||'').trim();
      if(txt && txt.length<200) out.push(txt.replace(/\\n/g,' | '));
    }
    return Array.from(new Set(out)).slice(0,10).join('\\n') || '(无)';
  })()`));

  console.log('\n=== 整页文本中的关键字 ===');
  console.log(await js(`(function(){
    var t=document.body.innerText||"";
    var keys=['保存','已保存','未保存','构建','编译','成功','失败','错误'];
    return keys.map(function(k){
      var i=t.indexOf(k); return k+': '+(i>=0? JSON.stringify(t.slice(Math.max(0,i-40), i+60)) : '无');
    }).join('\\n');
  })()`));

  ws.close(); process.exit(0);
})().catch(e => { console.log('ERR ' + e.message); process.exit(1); });
