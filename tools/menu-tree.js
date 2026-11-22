// 右键 app.json 后，把菜单容器整棵树打出来（文本 + 相对位置），用于区分「删除文件」「新建文件」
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
  const t = list.find(x => x.url.includes('/editor/'));
  const ws = new WebSocket(t.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; setTimeout(() => rej(new Error('ws 超时')), 8000); });
  let id = 0; const pend = new Map();
  ws.onmessage = ev => { const m = JSON.parse(ev.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } };
  const send = (method, params = {}) => new Promise((res, rej) => {
    const i = ++id;
    const timer = setTimeout(() => { pend.delete(i); rej(new Error('timeout')); }, 20000);
    pend.set(i, m => { clearTimeout(timer); res(m); });
    ws.send(JSON.stringify({ id: i, method, params }));
  });
  const js = async expr => {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true });
    if (r.result.exceptionDetails) return 'EXC';
    return r.result.result.value;
  };
  const click = async (x, y, btn) => {
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: btn, clickCount: 1 });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: btn, clickCount: 1 });
  };

  await click(454, 300, 'right');
  await sleep(1500);

  // 找到「删除文件」所在的最内层元素，然后打印它的兄弟节点
  const dump = await js(`(function(){
    var all = [].slice.call(document.querySelectorAll('*'));
    var leaf = null;
    for (var i = 0; i < all.length; i++) {
      var t = (all[i].innerText || '').trim();
      if (t === '删除文件' && all[i].children.length === 0) { leaf = all[i]; break; }
    }
    if (!leaf) {
      for (var j = 0; j < all.length; j++) {
        if ((all[j].innerText || '').trim() === '删除文件') { leaf = all[j]; }
      }
    }
    if (!leaf) return 'NO_LEAF:' + document.body.innerText.slice(0,200);
    var box = leaf;
    for (var k = 0; k < 4 && box.parentElement; k++) box = box.parentElement;
    var kids = [].slice.call(box.children).map(function(c){
      var r = c.getBoundingClientRect();
      return (c.innerText || '').trim() + '@' + Math.round(r.x) + ',' + Math.round(r.y) + ' ' + Math.round(r.width) + 'x' + Math.round(r.height);
    });
    return 'BOX ' + box.tagName + '.' + box.className + ' | kids=' + box.children.length + ' :: ' + kids.join(' || ');
  })()`);
  console.log(dump);

  ws.close();
  process.exit(0);
})().catch(e => { console.log('ERR ' + e.message); process.exit(1); });
