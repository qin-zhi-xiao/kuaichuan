// 点「发布」并跟踪后续弹窗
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

  console.log('点发布 @(1208,39)');
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: 1208, y: 39, button: 'left', clickCount: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: 1208, y: 39, button: 'left', clickCount: 1 });
  await sleep(6000);

  console.log('\n=== 弹窗/页面文本 ===');
  console.log(await js(`(function(){
    var t=document.body.innerText||"";
    var i=t.indexOf('发布');
    return t.slice(Math.max(0,i-100), i+900);
  })()`));

  console.log('\n=== 可点按钮 ===');
  console.log(await js(`(function(){
    var out=[];
    var els=document.querySelectorAll('button,[role="button"],[class*="btn"],[class*="dialog"] *,[class*="modal"] *');
    for(var i=0;i<els.length;i++){
      var e=els[i];
      var txt=(e.innerText||'').trim();
      if(!txt||txt.length>24||txt.indexOf('\\n')>=0) continue;
      var r=e.getBoundingClientRect();
      if(r.width<=0||r.height<=0) continue;
      out.push('"'+txt+'" @('+Math.round(r.left+r.width/2)+','+Math.round(r.top+r.height/2)+') w='+Math.round(r.width));
    }
    return Array.from(new Set(out)).slice(0,25).join('\\n') || '(无)';
  })()`));

  ws.close(); process.exit(0);
})().catch(e => { console.log('ERR ' + e.message); process.exit(1); });
