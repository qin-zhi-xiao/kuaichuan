// 按坐标定位 kctabs 文件夹的子行，点第 2 个（应为 kctabs.json），写入正确内容并保存
const http = require('http');
const get = p => new Promise((res, rej) => {
  http.get({ host: '127.0.0.1', port: 9222, path: p }, r => {
    let b = ''; r.on('data', c => b += c); r.on('end', () => { try { res(JSON.parse(b)); } catch { res(b); } });
  }).on('error', rej);
});
const sleep = ms => new Promise(r => setTimeout(r, ms));
const CONTENT = '{\n  "component": true\n}\n';

(async () => {
  const list = await get('/json/list');
  const page = list.find(t => (t.url || '').includes('/editor/'));
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; setTimeout(() => rej(new Error('ws')), 8000); });
  let id = 0; const pend = new Map();
  ws.onmessage = ev => { const m = JSON.parse(ev.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } };
  const send = (method, params = {}) => new Promise((res, rej) => {
    const i = ++id; const tm = setTimeout(() => { pend.delete(i); rej(new Error('timeout ' + method)); }, 20000);
    pend.set(i, m => { clearTimeout(tm); res(m); });
    ws.send(JSON.stringify({ id: i, method, params }));
  });
  const js = async expr => {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.result.exceptionDetails) return 'EXC ' + String(r.result.exceptionDetails.text || '');
    return r.result.result.value;
  };

  // 列出所有行的 文本 + 坐标 + 缩进层级
  const rows = await js(`(function(){
    var c = document.querySelector('.file-tree-container');
    var out = [];
    [].slice.call(c.querySelectorAll('div')).forEach(function(e){
      var t = (e.innerText||'').trim().split(String.fromCharCode(10))[0].trim();
      if (!t || t.length > 40) return;
      var r = e.getBoundingClientRect();
      if (r.width < 50) return;
      out.push({ t: t, x: Math.round(r.x), y: Math.round(r.y), h: Math.round(r.height), n: e.children.length });
    });
    return JSON.stringify(out);
  })()`);
  const list2 = JSON.parse(rows);
  console.log('---- 行清单 ----');
  list2.forEach(r => console.log(`  y=${r.y} x=${r.x} "${r.t}"`));

  // 找 kctabs 文件夹行（文本 kctabs，且下面紧跟的子行 x 更大）
  const folder = list2.filter(r => r.t === 'kctabs').sort((a, b) => a.x - b.x)[0];
  if (!folder) { console.log('找不到 kctabs 文件夹'); process.exit(1); }
  console.log('kctabs 文件夹: y=' + folder.y + ' x=' + folder.x);

  const kids = list2.filter(r => r.y > folder.y && r.x > folder.x).sort((a, b) => a.y - b.y);
  console.log('子行: ' + kids.map(k => k.t + '@' + k.y).join(', '));
  if (kids.length < 2) { console.log('子行不足'); process.exit(1); }

  const target = kids[1];
  console.log('点第 2 个子行: "' + target.t + '" y=' + target.y);

  console.log(await js(`(function(){
    var c = document.querySelector('.file-tree-container');
    var all = [].slice.call(c.querySelectorAll('div'));
    var best = null;
    all.forEach(function(e){
      var r = e.getBoundingClientRect();
      if (Math.round(r.y) === ${target.y} && Math.round(r.x) === ${target.x} && e.children.length <= 3) best = e;
    });
    if (!best) return 'no el';
    var r = best.getBoundingClientRect();
    var o = { bubbles:true, cancelable:true, clientX:r.x+30, clientY:r.y+r.height/2, button:0 };
    ['mousedown','mouseup','click'].forEach(function(t){ best.dispatchEvent(new MouseEvent(t,o)); });
    return 'clicked';
  })()`));
  await sleep(1500);

  console.log('路径: ' + await js(`(function(){
    var els = [].slice.call(document.querySelectorAll('div,span'));
    for (var i=0;i<els.length;i++){ var t=(els[i].innerText||'').trim();
      if (/^页面路径：/.test(t)) return t.split(String.fromCharCode(10))[0]; }
    return '(无)';
  })()`));
  console.log('首行: ' + await js(`(function(){var a=document.querySelectorAll('.view-line');return a.length?(a[0].innerText||'').trim():'(空)';})()`));

  ws.close(); process.exit(0);
})().catch(e => { console.log('ERR ' + e.message); process.exit(1); });
