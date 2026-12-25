// 检查发布结果：成功提示 / 二维码 / 版本号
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

  console.log('=== 成功/失败提示 ===');
  console.log(await js(`(function(){
    var t=document.body.innerText||"";
    var keys=['发布成功','成功','失败','审核','提交','二维码','版本','体验版','错误'];
    return keys.map(function(k){
      var i=t.indexOf(k);
      return k+': '+(i>=0? JSON.stringify(t.slice(Math.max(0,i-45), i+75)) : '无');
    }).join('\\n');
  })()`));

  console.log('\n=== 有没有二维码/图片 ===');
  console.log(await js(`(function(){
    var out=[];
    var els=document.querySelectorAll('img,canvas');
    for(var i=0;i<els.length;i++){
      var e=els[i]; var r=e.getBoundingClientRect();
      if(r.width>60&&r.height>60) out.push(e.tagName+' '+Math.round(r.width)+'x'+Math.round(r.height)+' @('+Math.round(r.left+r.width/2)+','+Math.round(r.top+r.height/2)+')');
    }
    return out.slice(0,10).join('\\n')||'(无大图)';
  })()`));

  console.log('\n=== 当前 URL ===');
  console.log(await js('location.href'));

  const shot = await send('Page.captureScreenshot', { format: 'png' });
  const data = (shot.result && shot.result.data) || shot.data;
  if (data) {
    const out = path.resolve(__dirname, 'pub-result.png');
    fs.writeFileSync(out, Buffer.from(data, 'base64'));
    console.log('\n截图: ' + out);
  }
  ws.close(); process.exit(0);
})().catch(e => { console.log('ERR ' + e.message); process.exit(1); });
