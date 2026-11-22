// 看「我的项目」页的「导入」到底能做什么（是否能覆盖当前项目）
const http = require('http');

function getJson(p) {
  return new Promise((res, rej) => {
    http.get({ host: '127.0.0.1', port: 9222, path: p }, r => {
      let b = ''; r.on('data', c => b += c);
      r.on('end', () => { try { res(JSON.parse(b)); } catch (e) { rej(e); } });
    }).on('error', rej);
  });
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  const list = await getJson('/json/list');
  const t = list.find(x => x.url.includes('/project/all'))
         || list.find(x => x.url.includes('edu.weixin.qq.com'));
  const ws = new WebSocket(t.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; setTimeout(() => rej(new Error('ws 超时')), 8000); });
  let id = 0; const pend = new Map();
  ws.onmessage = ev => { const m = JSON.parse(ev.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } };
  const send = (method, params = {}) => new Promise((res, rej) => {
    const i = ++id;
    const timer = setTimeout(() => { pend.delete(i); rej(new Error(method + ' timeout')); }, 20000);
    pend.set(i, m => { clearTimeout(timer); res(m); });
    ws.send(JSON.stringify({ id: i, method, params }));
  });
  const js = async expr => {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true });
    if (r.result.exceptionDetails) return 'EXC';
    return r.result.result.value;
  };
  const clickText = async text => {
    const s = await js(`JSON.stringify((function(){
      var t=${JSON.stringify(text)};
      return [].slice.call(document.querySelectorAll('div,span,a,button')).filter(function(x){return (x.innerText||'').trim()===t})
      .map(function(x){var r=x.getBoundingClientRect();return {x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2),a:r.width*r.height}})
      .filter(function(o){return o.a>0}).sort(function(p,q){return p.a-q.a});
    })())`);
    const arr = JSON.parse(s);
    if (!arr.length) return false;
    const o = arr[0];
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: o.x, y: o.y });
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: o.x, y: o.y, button: 'left', clickCount: 1 });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: o.x, y: o.y, button: 'left', clickCount: 1 });
    return true;
  };

  await send('Page.enable');
  await send('Page.navigate', { url: 'https://edu.weixin.qq.com/project/all' });
  await sleep(8000);
  console.log('当前: ' + (await js('location.pathname')));
  console.log('页面文本: ' + (await js('(document.body.innerText||"").slice(0,500)')));

  console.log('点「导入」: ' + (await clickText('导入')));
  await sleep(3000);
  console.log('点后文本: ' + (await js('(document.body.innerText||"").slice(0,800)')));

  ws.close();
  process.exit(0);
})().catch(e => { console.log('ERR ' + e.message); process.exit(1); });
