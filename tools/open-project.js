// 从「课程中心」页面继续：左侧「我的项目」→ 点项目「快传」→ 等编辑器加载完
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
  // 优先挑「课程中心」那一页
  const page = list.find(t => t.type === 'page' && t.url.includes('/project/course'))
            || list.find(t => t.type === 'page' && t.url.includes('edu.weixin.qq.com'));
  if (!page) { console.log('没有平台标签页'); process.exit(1); }
  console.log('使用标签: ' + page.url);

  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; setTimeout(() => rej(new Error('ws 超时')), 8000); });
  let id = 0; const pend = new Map();
  ws.onmessage = ev => { const m = JSON.parse(ev.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } };
  const send = (method, params = {}) => new Promise((res, rej) => {
    const i = ++id;
    const t = setTimeout(() => { pend.delete(i); rej(new Error(method + ' timeout')); }, 25000);
    pend.set(i, m => { clearTimeout(t); res(m); });
    ws.send(JSON.stringify({ id: i, method, params }));
  });
  const js = async expr => {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true });
    if (r.result.exceptionDetails) return 'EXC ' + JSON.stringify(r.result.exceptionDetails).slice(0, 200);
    return r.result.result.value;
  };
  const clickText = async text => {
    const s = await js(`JSON.stringify((function(){
      var t = ${JSON.stringify(text)};
      return [].slice.call(document.querySelectorAll('div,span,a,button,li')).filter(function(x){
        return (x.innerText||'').trim() === t;
      }).map(function(x){
        var r = x.getBoundingClientRect();
        return {x:Math.round(r.x+r.width/2), y:Math.round(r.y+r.height/2), a:Math.round(r.width*r.height)};
      }).filter(function(o){ return o.a>0; }).sort(function(x,y){ return y.a-x.a; });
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

  console.log('① 点「我的项目」: ' + (await clickText('我的项目')));
  await sleep(6000);
  console.log('   现在: ' + (await js('location.pathname')));

  console.log('② 点项目「快传」: ' + (await clickText('快传')));
  for (let i = 0; i < 18; i++) {
    await sleep(2000);
    const u = await js('location.pathname');
    const st = await js('JSON.stringify({f:/加载失败/.test(document.body.innerText||""),l:/加载中/.test(document.body.innerText||"")})');
    console.log('   ' + u + '  ' + st);
    if (u.indexOf('/editor/') >= 0) {
      const o = JSON.parse(st);
      if (!o.f && !o.l) { console.log('✓ 编辑器已就绪'); break; }
    }
  }

  ws.close();
  process.exit(0);
})().catch(e => { console.log('ERR ' + e.message); process.exit(1); });
