// 找「发布」按钮并列出坐标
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
    if (r.result.exceptionDetails) return 'EXC';
    return r.result.result.value;
  };
  await send('Page.bringToFront');

  console.log('=== 含「发布」的可点元素 ===');
  console.log(await js(`(function(){
    var out=[];
    var els=document.querySelectorAll('*');
    for(var i=0;i<els.length;i++){
      var e=els[i];
      var txt='';
      for(var j=0;j<e.childNodes.length;j++){ if(e.childNodes[j].nodeType===3) txt+=e.childNodes[j].nodeValue; }
      txt=txt.trim();
      if(txt!=='发布' && txt.indexOf('发布')!==0) continue;
      var r=e.getBoundingClientRect();
      if(r.width<=0||r.height<=0) continue;
      out.push('"'+txt.slice(0,20)+'" @('+Math.round(r.left+r.width/2)+','+Math.round(r.top+r.height/2)+') '+e.tagName+'.'+String(e.className).slice(0,50)+' w='+Math.round(r.width));
    }
    return out.slice(0,10).join('\\n') || '(没找到发布按钮)';
  })()`));

  console.log('\n=== 顶部区域(x<600,y<120)所有可点元素 ===');
  console.log(await js(`(function(){
    var out=[];
    var els=document.querySelectorAll('*');
    for(var i=0;i<els.length;i++){
      var e=els[i];
      var txt=(e.innerText||'').trim();
      if(!txt||txt.length>24||txt.indexOf('\\n')>=0) continue;
      var r=e.getBoundingClientRect();
      if(r.width<=0||r.height<=0||r.width>300) continue;
      if(r.top>120) continue;
      out.push('"'+txt+'" @('+Math.round(r.left+r.width/2)+','+Math.round(r.top+r.height/2)+') w='+Math.round(r.width));
    }
    return Array.from(new Set(out)).slice(0,25).join('\\n') || '(无)';
  })()`));

  ws.close(); process.exit(0);
})().catch(e => { console.log('ERR ' + e.message); process.exit(1); });
