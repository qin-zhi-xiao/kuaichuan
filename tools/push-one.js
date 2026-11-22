// 推送单个文件：打开 → 全选 → 写入 → 保存 → 校验行数
//   node push-one.js src\app.wxss             （本地路径，自动取相对 src 的部分）
const fs = require('fs');
const path = require('path');
const http = require('http');

const SRC = path.resolve(__dirname, '..', 'src');
const get = p => new Promise((res, rej) => {
  http.get({ host: '127.0.0.1', port: 9222, path: p }, r => {
    let b = ''; r.on('data', c => b += c); r.on('end', () => { try { res(JSON.parse(b)); } catch { res(b); } });
  }).on('error', rej);
});
const sleep = ms => new Promise(r => setTimeout(r, ms));

const CLICK = `function(name, dbl){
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
  if (dbl) ['mousedown','mouseup','click','dblclick'].forEach(function(t){ row.dispatchEvent(new MouseEvent(t,o)); });
  return 'ok';
}`;

const CURPATH = `(function(){
  var els = [].slice.call(document.querySelectorAll('div,span'));
  for (var i=0;i<els.length;i++){ var t=(els[i].innerText||'').trim();
    if (/^页面路径：/.test(t)) return t.split(String.fromCharCode(10))[0].replace('页面路径：','').trim(); }
  return '';
})()`;

(async () => {
  const rel = process.argv[2].replace(/\\/g, '/').replace(/^.*?src\//, '');
  const local = path.join(SRC, rel);
  if (!fs.existsSync(local)) { console.log('本地没有 ' + local); process.exit(1); }
  const content = fs.readFileSync(local, 'utf8');
  const wantLines = content.split('\n').length;
  console.log('→ ' + rel + '  ' + content.length + ' 字符 / 本地 ' + wantLines + ' 行');

  const list = await get('/json/list');
  const page = list.find(t => (t.url || '').includes('/editor/'));
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; setTimeout(() => rej(new Error('ws')), 8000); });
  let id = 0; const pend = new Map();
  ws.onmessage = ev => { const m = JSON.parse(ev.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } };
  const send = (method, params = {}) => new Promise((res, rej) => {
    const i = ++id; const tm = setTimeout(() => { pend.delete(i); rej(new Error('timeout ' + method)); }, 25000);
    pend.set(i, m => { clearTimeout(tm); res(m); });
    ws.send(JSON.stringify({ id: i, method, params }));
  });
  const js = async expr => {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.result.exceptionDetails) return 'EXC';
    return r.result.result.value;
  };

  const segs = rel.split('/');
  const base = segs.pop();

  const tryClick = async (name, dbl) => await js(`(${CLICK})(${JSON.stringify(name)}, ${dbl ? 'true' : 'false'})`);

  const tryOpen = async () => {
    const r = await tryClick(base, false);
    await sleep(1200);
    let cur = await js(CURPATH);
    if (cur && cur.endsWith(rel)) return true;
    const r2 = await tryClick(base, true);
    await sleep(1200);
    cur = await js(CURPATH);
    return !!(cur && cur.endsWith(rel));
  };

  let opened = await tryOpen();
  if (!opened) {
    for (const s of segs) {
      console.log('展开 ' + s + ': ' + await tryClick(s, false));
      await sleep(900);
      if (await tryOpen()) { opened = true; break; }
    }
  }
  console.log('打开成功: ' + opened + '  当前路径: ' + await js(CURPATH));
  if (!opened) { ws.close(); process.exit(1); }

  console.log('聚焦编辑器: ' + await js(`(function(){
    var ta = document.querySelector('.monaco-editor textarea');
    if (!ta) return false;
    ta.focus();
    return document.activeElement === ta;
  })()`));
  await sleep(300);

  await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, nativeVirtualKeyCode: 65, modifiers: 2, commands: ['selectAll'] });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, nativeVirtualKeyCode: 65, modifiers: 2 });
  await sleep(400);
  await send('Input.insertText', { text: content });
  await sleep(800);
  await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 's', code: 'KeyS', windowsVirtualKeyCode: 83, nativeVirtualKeyCode: 83, modifiers: 2, commands: ['save'] });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 's', code: 'KeyS', windowsVirtualKeyCode: 83, nativeVirtualKeyCode: 83, modifiers: 2 });
  await sleep(3000);

  const got = await js('document.querySelectorAll(".view-line").length');
  console.log('校验: 编辑器可见行 ' + got + ' / 期望 ' + wantLines);
  console.log('构建错误: ' + await js(`(()=>{var m=(document.body.innerText||"").match(/Build server request failed[^\\n]*/);return m?m[0].slice(0,200):"(无)"})()`));

  ws.close(); process.exit(0);
})().catch(e => { console.log('ERR ' + e.message); process.exit(1); });
