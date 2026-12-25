// 展开 utils -> 点开 relay.js -> 确认打开
const http = require('http');
const getJson = p => new Promise((res, rej) => {
  http.get({ host: '127.0.0.1', port: 9222, path: p }, r => {
    let b = ''; r.on('data', c => b += c);
    r.on('end', () => { try { res(JSON.parse(b)); } catch (e) { rej(e); } });
  }).on('error', rej);
});
const sleep = ms => new Promise(r => setTimeout(r, ms));

// 找文本节点坐标
const FIND = name => `(function(){
  var all=document.querySelectorAll('*');
  for(var i=0;i<all.length;i++){
    var e=all[i]; var txt='';
    for(var j=0;j<e.childNodes.length;j++){ if(e.childNodes[j].nodeType===3) txt+=e.childNodes[j].nodeValue; }
    txt=txt.trim();
    if(txt===${JSON.stringify(name)} && e.clientWidth>0 && e.clientHeight>0){
      var r=e.getBoundingClientRect();
      if(r.left < 600) return {x:Math.round(r.left+r.width/2), y:Math.round(r.top+r.height/2), cls:String(e.className).slice(0,50)};
    }
  }
  return null;
})()`;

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
    if (r.result.exceptionDetails) return null;
    return r.result.result.value;
  };
  const click = async p => {
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: p.x, y: p.y, button: 'left', clickCount: 1 });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: p.x, y: p.y, button: 'left', clickCount: 1 });
  };
  await send('Page.bringToFront');

  let p = await js(FIND('utils'));
  console.log('utils 节点: ' + JSON.stringify(p));
  if (p) { await click(p); await sleep(2500); }

  console.log('\n展开后文件树:');
  console.log(await js(`(function(){
    var out=[];
    var els=document.querySelectorAll('*');
    for(var i=0;i<els.length;i++){
      var e=els[i]; var txt='';
      for(var j=0;j<e.childNodes.length;j++){ if(e.childNodes[j].nodeType===3) txt+=e.childNodes[j].nodeValue; }
      txt=txt.trim();
      if(txt && txt.length<30 && e.clientWidth>0){
        var r=e.getBoundingClientRect();
        if(r.left<600 && r.top>100 && r.top<700) out.push(txt);
      }
    }
    return Array.from(new Set(out)).slice(0,30).join(' | ');
  })()`));

  p = await js(FIND('relay.js'));
  console.log('\nrelay.js 节点: ' + JSON.stringify(p));
  if (p) {
    await click(p);
    await sleep(6000);
  }

  console.log('\n=== 结果 ===');
  console.log('首行: ' + await js('(function(){var a=document.querySelectorAll(".view-line");return a.length?(a[0].innerText||"").trim().slice(0,90):"(无)";})()'));
  console.log('错误面板: ' + await js('(function(){var t=document.body.innerText||"";var m=t.match(/Build server request failed[^\\n]*/);return m?m[0].slice(0,250):"(无)";})()'));
  ws.close(); process.exit(0);
})().catch(e => { console.log('ERR ' + e.message); process.exit(1); });
