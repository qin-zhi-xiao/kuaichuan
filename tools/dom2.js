const http = require('http');
const fs = require('fs');
const path = require('path');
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

  console.log('=== #editor-wrapper 内容 ===');
  console.log(await js('(function(){var e=document.querySelector("#editor-wrapper");return e?e.innerHTML.slice(0,1200):"(无)";})()'));
  console.log('\n=== 整页 innerText（重取） ===');
  console.log(await js('(document.body.innerText||"").slice(0,900)'));
  console.log('\n=== 有没有 loading 遮罩 ===');
  console.log(await js('(function(){var out=[];var els=document.querySelectorAll("[class*=loading],[class*=Loading],[class*=spin],[class*=skeleton]");for(var i=0;i<els.length;i++){var e=els[i];var cs=getComputedStyle(e);if(cs.display!=="none"&&e.clientWidth>0)out.push(String(e.className).slice(0,70)+" ["+e.clientWidth+"x"+e.clientHeight+"]");}return out.slice(0,15).join("\\n")||"(无)";})()'));

  const shot = await send('Page.captureScreenshot', { format: 'png' });
  if (shot && shot.data) {
    const out = path.resolve(__dirname, 'shot-now.png');
    fs.writeFileSync(out, Buffer.from(shot.data, 'base64'));
    console.log('\n截图: ' + out);
  } else {
    console.log('\n截图失败: ' + JSON.stringify(shot).slice(0, 300));
  }
  ws.close(); process.exit(0);
})().catch(e => { console.log('ERR ' + e.message); process.exit(1); });
