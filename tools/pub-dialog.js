// 截图 + 扫发布弹窗内的字段和按钮
const http = require('http');
const fs = require('fs');
const path = require('path');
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
    if (r.result.exceptionDetails) return 'EXC';
    return r.result.result.value;
  };
  await send('Page.bringToFront');

  console.log('=== 弹窗文本（从「上传头像」起 700 字） ===');
  console.log(await js(`(function(){
    var t=document.body.innerText||"";
    var i=t.indexOf('上传头像');
    if(i<0) i=t.indexOf('名称');
    return i<0? '(没找到)' : t.slice(Math.max(0,i-200), i+700);
  })()`));

  console.log('\n=== 弹窗里的按钮 ===');
  console.log(await js(`(function(){
    var out=[];
    var els=document.querySelectorAll('button,[role="button"],[class*="btn"],[class*="button"]');
    for(var i=0;i<els.length;i++){
      var e=els[i];
      var txt=(e.innerText||'').trim();
      if(!txt||txt.length>24||txt.indexOf('\\n')>=0) continue;
      var r=e.getBoundingClientRect();
      if(r.width<=0||r.height<=0) continue;
      var cs=getComputedStyle(e);
      if(cs.display==='none'||cs.visibility==='hidden') continue;
      out.push('"'+txt+'" @('+Math.round(r.left+r.width/2)+','+Math.round(r.top+r.height/2)+') '+e.tagName+'.'+String(e.className).slice(0,45)+' w='+Math.round(r.width));
    }
    return Array.from(new Set(out)).slice(0,30).join('\\n') || '(无)';
  })()`));

  console.log('\n=== 输入框 ===');
  console.log(await js(`(function(){
    var out=[];
    var els=document.querySelectorAll('input,textarea');
    for(var i=0;i<els.length;i++){
      var e=els[i];
      var r=e.getBoundingClientRect();
      if(r.width<=0||r.height<=0) continue;
      out.push(e.tagName+' placeholder="'+(e.placeholder||'')+'" value="'+String(e.value||'').slice(0,40)+'" @('+Math.round(r.left+r.width/2)+','+Math.round(r.top+r.height/2)+')');
    }
    return out.slice(0,15).join('\\n') || '(无)';
  })()`));

  const shot = await send('Page.captureScreenshot', { format: 'png' });
  const data = (shot.result && shot.result.data) || shot.data;
  if (data) {
    const out = path.resolve(__dirname, 'pub-shot.png');
    fs.writeFileSync(out, Buffer.from(data, 'base64'));
    console.log('\n截图: ' + out);
  } else { console.log('\n截图无数据'); }

  ws.close(); process.exit(0);
})().catch(e => { console.log('ERR ' + e.message); process.exit(1); });
