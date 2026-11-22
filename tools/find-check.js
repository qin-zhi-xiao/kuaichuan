// 用编辑器自带的查找框判断文件里有没有某个串（不依赖虚拟化渲染）
const http = require('http');
const get = p => new Promise(res => {
  http.get({ host: '127.0.0.1', port: 9222, path: p }, r => {
    let b = ''; r.on('data', c => b += c); r.on('end', () => { try { res(JSON.parse(b)); } catch { res(b); } });
  }).on('error', () => res(null));
});
const sleep = ms => new Promise(r => setTimeout(r, ms));

const [file, marker] = process.argv.slice(2);

const CLICK = `function(name){
  var c = document.querySelector('.file-tree-container');
  if (!c) return 'no tree';
  var all = [].slice.call(c.querySelectorAll('div'));
  var cands = all.filter(function(e){
    var t = (e.innerText || '').trim().split(String.fromCharCode(10))[0].trim();
    return t === name && e.children.length <= 3;
  }).sort(function(a,b){ return (a.innerText||'').length - (b.innerText||'').length; });
  if (!cands.length) return 'no row';
  var row = cands[0], r = row.getBoundingClientRect();
  var o = { bubbles:true, cancelable:true, clientX:r.x+30, clientY:r.y+r.height/2, button:0 };
  ['mousedown','mouseup','click'].forEach(function(t){ row.dispatchEvent(new MouseEvent(t,o)); });
  return 'ok';
}`;

const CURPATH = `(function(){
  var els = [].slice.call(document.querySelectorAll('div,span'));
  for (var i=0;i<els.length;i++){ var t=(els[i].innerText||'').trim();
    if (/^页面路径：/.test(t)) return t.split(String.fromCharCode(10))[0].replace('页面路径：','').trim(); }
  return '';
})()`;

(async () => {
  const list = await get('/json/list');
  const page = (list || []).find(t => (t.url || '').includes('/editor/'));
  if (!page) { console.log('没有编辑器标签'); process.exit(1); }
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; setTimeout(() => rej(new Error('ws')), 8000); });
  let id = 0; const pend = new Map();
  ws.onmessage = ev => { const m = JSON.parse(ev.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } };
  const send = (method, params = {}) => new Promise((res, rej) => {
    const i = ++id; const tm = setTimeout(() => { pend.delete(i); rej(new Error('timeout')); }, 25000);
    pend.set(i, m => { clearTimeout(tm); res(m); });
    ws.send(JSON.stringify({ id: i, method, params }));
  });
  const js = async e => {
    const r = await send('Runtime.evaluate', { expression: e, returnByValue: true, awaitPromise: true });
    return r.result && r.result.result ? r.result.result.value : null;
  };

  // 1. 打开目标文件
  const segs = file.split('/'); const base = segs.pop();
  let cur = await js(CURPATH);
  if (!cur || !cur.endsWith(file)) {
    await js(`(${CLICK})(${JSON.stringify(base)})`); await sleep(1000);
    cur = await js(CURPATH);
    if (!cur || !cur.endsWith(file)) {
      for (const s of segs) { await js(`(${CLICK})(${JSON.stringify(s)})`); await sleep(700); }
      await js(`(${CLICK})(${JSON.stringify(base)})`); await sleep(1200);
      cur = await js(CURPATH);
    }
  }
  console.log('当前文件: ' + cur);
  if (!cur || !cur.endsWith(file)) { console.log('没打开目标文件，中止'); process.exit(1); }

  // 2. 在编辑器里点一下，拿焦点
  await js(`(function(){
    var e = document.querySelector('.monaco-editor .view-lines') || document.querySelector('.monaco-editor');
    if (e) { var r = e.getBoundingClientRect();
      var o = { bubbles:true, cancelable:true, clientX:r.x+40, clientY:r.y+30, button:0 };
      ['mousedown','mouseup','click'].forEach(function(t){ e.dispatchEvent(new MouseEvent(t,o)); }); }
    return 1;
  })()`);
  await sleep(400);

  // 3. Ctrl+F 打开查找，填入标记串
  await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', modifiers: 2, windowsVirtualKeyCode: 70, code: 'KeyF', key: 'f' });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', modifiers: 2, windowsVirtualKeyCode: 70, code: 'KeyF', key: 'f' });
  await sleep(700);
  await send('Input.insertText', { text: marker });
  await sleep(900);

  // 4. 读查找框结果
  const res = await js(`(function(){
    var w = document.querySelector('.find-widget');
    if (!w) return 'NO_FIND_WIDGET';
    var t = (w.innerText || '').replace(/[\\r\\n]+/g, ' | ');
    return t;
  })()`);
  console.log('查找框: ' + res);

  // 5. 关掉查找框，别留痕迹
  await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', windowsVirtualKeyCode: 27, code: 'Escape', key: 'Escape' });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', windowsVirtualKeyCode: 27, code: 'Escape', key: 'Escape' });

  ws.close(); process.exit(0);
})().catch(e => { console.log('ERR ' + e.message); process.exit(1); });
