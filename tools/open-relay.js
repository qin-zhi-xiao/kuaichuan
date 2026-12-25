// 在文件树里点开 relay.js，然后确认 Monaco 起来了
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

  console.log('=== 找 relay.js 节点 ===');
  const info = await js(`(function(){
    var all = document.querySelectorAll('*');
    var hits = [];
    for (var i = 0; i < all.length; i++) {
      var e = all[i];
      var txt = '';
      for (var j = 0; j < e.childNodes.length; j++) {
        if (e.childNodes[j].nodeType === 3) txt += e.childNodes[j].nodeValue;
      }
      txt = txt.trim();
      if (txt === 'relay.js' && e.clientWidth > 0) {
        var r = e.getBoundingClientRect();
        hits.push({ tag: e.tagName, cls: String(e.className).slice(0, 60), x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), w: e.clientWidth, h: e.clientHeight });
      }
    }
    return JSON.stringify(hits.slice(0, 8));
  })()`);
  console.log(info);

  let hits = [];
  try { hits = JSON.parse(info); } catch (e) {}
  if (!hits.length) { console.log('没找到 relay.js 节点'); ws.close(); process.exit(1); }

  // 逐个点，看哪个能唤起 Monaco
  for (const h of hits) {
    console.log(`点击 ${h.tag}.${h.cls} @ (${h.x},${h.y})`);
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: h.x, y: h.y, button: 'left', clickCount: 1 });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: h.x, y: h.y, button: 'left', clickCount: 1 });
    await sleep(5000);
    const has = await js('!!document.querySelector(".monaco-editor")');
    const first = await js('(function(){var a=document.querySelectorAll(".view-line");return a.length?(a[0].innerText||"").trim().slice(0,80):"(无)";})()');
    console.log('  monaco=' + has + ' 首行=' + first);
    if (has && first.indexOf('快传') >= 0) { console.log('  ✓ 打开成功'); break; }
  }

  console.log('\n=== 最终状态 ===');
  console.log('monaco: ' + await js('!!document.querySelector(".monaco-editor")'));
  console.log('view-line 数: ' + await js('document.querySelectorAll(".view-line").length'));
  console.log('错误面板: ' + await js('(function(){var t=document.body.innerText||"";var m=t.match(/Build server request failed[^\\n]*/);return m?m[0].slice(0,250):"(无)";})()'));
  ws.close(); process.exit(0);
})().catch(e => { console.log('ERR ' + e.message); process.exit(1); });
