// 点「运行」触发编译，检查错误面板是否还有 relay.js 语法错误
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
  let id = 0; const pend = new Map(); const reqs = [];
  ws.onmessage = ev => {
    const m = JSON.parse(ev.data);
    if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); return; }
    if (m.method === 'Network.requestWillBeSent') {
      const r = m.params.request;
      if (/write|read|compile|build|sync/.test(r.url)) reqs.push(r.method + ' ' + r.url.slice(0, 130));
    }
  };
  const send = (method, params = {}) => new Promise((res, rej) => {
    const i = ++id; const tm = setTimeout(() => { pend.delete(i); rej(new Error(method + ' timeout')); }, 60000);
    pend.set(i, m => { clearTimeout(tm); res(m); }); ws.send(JSON.stringify({ id: i, method, params }));
  });
  const js = async e => {
    const r = await send('Runtime.evaluate', { expression: e, returnByValue: true });
    if (r.result.exceptionDetails) return null;
    return r.result.result.value;
  };
  await send('Page.bringToFront');
  await send('Network.enable');

  // 找「运行」按钮
  const p = await js(`(function(){
    var all=document.querySelectorAll('*');
    for(var i=0;i<all.length;i++){
      var e=all[i]; var txt='';
      for(var j=0;j<e.childNodes.length;j++){ if(e.childNodes[j].nodeType===3) txt+=e.childNodes[j].nodeValue; }
      if(txt.trim()==='运行' && e.clientWidth>0 && e.clientHeight>0){
        var r=e.getBoundingClientRect();
        if(r.top < 100) return {x:Math.round(r.left+r.width/2), y:Math.round(r.top+r.height/2), cls:String(e.className).slice(0,50)};
      }
    }
    return null;
  })()`);
  console.log('运行按钮: ' + JSON.stringify(p));
  if (!p) { console.log('没找到运行按钮'); ws.close(); process.exit(1); }

  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: p.x, y: p.y, button: 'left', clickCount: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: p.x, y: p.y, button: 'left', clickCount: 1 });
  console.log('已点击，等待编译…');
  await sleep(25000);

  console.log('\n=== 错误面板 ===');
  console.log(await js(`(function(){
    var t=document.body.innerText||"";
    var m=t.match(/Build server request failed[\\s\\S]{0,400}/);
    if(m) return 'BUILD ERR: '+m[0].replace(/\\n+/g,' | ').slice(0,450);
    var e=t.match(/错误信息[\\s\\S]{0,200}/);
    return e ? '错误信息区: '+e[0].replace(/\\n+/g,' | ').slice(0,300) : '(无错误面板)';
  })()`));

  console.log('\n=== 相关网络请求 ===');
  console.log(reqs.slice(-15).join('\n') || '(无)');

  console.log('\n=== 页面文本关键词 ===');
  console.log(await js(`(function(){
    var t=document.body.innerText||"";
    return ['编译','成功','失败','出错','加载中','构建'].map(function(k){
      var i=t.indexOf(k); return k+': '+(i>=0? JSON.stringify(t.slice(Math.max(0,i-30),i+50)) : '无');
    }).join('\\n');
  })()`));

  ws.close(); process.exit(0);
})().catch(e => { console.log('ERR ' + e.message); process.exit(1); });
