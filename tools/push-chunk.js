// 分块推送：给「一个 Insert.insertText 就 OOM」的大文件用
//   node push-chunk.js src\pages\index\index.js [每块字符数]
// 思路：全选 → 先插第一块 → 后面每块用 Ctrl+End 把光标移到文末再插，
// 每块之间歇一下，避免编辑器一次性吃下十几 KB 直接 Out of Memory。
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

function splitChunks(s, size) {
  const out = [];
  let i = 0;
  while (i < s.length) {
    let end = Math.min(i + size, s.length);
    // 不要把一个多字节字符劈开（虽然 JS 字符串按 UTF-16 切，代理对仍要小心）
    const code = s.charCodeAt(end - 1);
    if (end < s.length && code >= 0xd800 && code <= 0xdbff) end -= 1;
    out.push(s.slice(i, end));
    i = end;
  }
  return out;
}

(async () => {
  const rel = process.argv[2].replace(/\\/g, '/').replace(/^.*?src\//, '');
  const chunkSize = parseInt(process.argv[3] || '4000', 10);
  const local = path.join(SRC, rel);
  if (!fs.existsSync(local)) { console.log('本地没有 ' + local); process.exit(1); }
  const content = fs.readFileSync(local, 'utf8');
  const wantLines = content.split('\n').length;
  const chunks = splitChunks(content, chunkSize);
  console.log('→ ' + rel + '  ' + content.length + ' 字符 / 本地 ' + wantLines + ' 行 / ' + chunks.length + ' 块');

  const list = await get('/json/list');
  const page = list.find(t => (t.url || '').includes('/editor/'));
  if (!page) { console.log('没有编辑器标签'); process.exit(1); }
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; setTimeout(() => rej(new Error('ws')), 8000); });
  let id = 0; const pend = new Map();
  ws.onmessage = ev => { const m = JSON.parse(ev.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } };
  const send = (method, params = {}, timeout = 25000) => new Promise((res, rej) => {
    const i = ++id; const tm = setTimeout(() => { pend.delete(i); rej(new Error('timeout ' + method)); }, timeout);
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
    await tryClick(base, false);
    await sleep(1200);
    let cur = await js(CURPATH);
    if (cur && cur.endsWith(rel)) return true;
    await tryClick(base, true);
    await sleep(1200);
    cur = await js(CURPATH);
    return !!(cur && cur.endsWith(rel));
  };

  const rowNames = async () => {
    const s = await js(`(function(){var c=document.querySelector('.file-tree-container'); if(!c) return ''; return [].slice.call(c.querySelectorAll('div')).filter(function(e){return (e.innerText||'').trim() && e.children.length<=3}).map(function(e){return (e.innerText||'').trim().split(String.fromCharCode(10))[0].trim()}).join('|');})()`);
    return String(s || '').split('|');
  };

  // 展开一层：点一下看孩子出来没，没出来再点一下（文件夹是 toggle，点多了又会收回去）
  const ensureOpen = async (folder, childName) => {
    for (let i = 0; i < 3; i++) {
      const names = await rowNames();
      if (names.includes(childName)) return true;
      console.log('  点开 ' + folder);
      await tryClick(folder, false);
      await sleep(900);
    }
    return (await rowNames()).includes(childName);
  };

  let opened = await tryOpen();
  if (!opened) {
    for (let i = 0; i < segs.length; i++) {
      const child = i + 1 < segs.length ? segs[i + 1] : base;
      if (!(await ensureOpen(segs[i], child))) { console.log('展不开 ' + segs[i]); break; }
      if (await tryOpen()) { opened = true; break; }
    }
  }
  console.log('打开成功: ' + opened + '  当前路径: ' + await js(CURPATH));
  if (!opened) { ws.close(); process.exit(1); }

  await js(`(function(){ var ta=document.querySelector('.monaco-editor textarea'); if(ta) ta.focus(); return true; })()`);
  await sleep(300);

  // 全选，准备覆盖
  await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, nativeVirtualKeyCode: 65, modifiers: 2, commands: ['selectAll'] });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, nativeVirtualKeyCode: 65, modifiers: 2 });
  await sleep(400);

  // 再按一次 Delete，确保旧内容真的清空了（只靠 selectAll 有时没选中）
  await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Delete', code: 'Delete', windowsVirtualKeyCode: 46, nativeVirtualKeyCode: 46 });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Delete', code: 'Delete', windowsVirtualKeyCode: 46, nativeVirtualKeyCode: 46 });
  await sleep(400);

  for (let i = 0; i < chunks.length; i++) {
    if (i > 0) {
      // 光标挪到文末再追加，不然会插到最前面
      await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'End', code: 'End', windowsVirtualKeyCode: 35, nativeVirtualKeyCode: 35, modifiers: 2, commands: ['moveToEndOfDocument'] });
      await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'End', code: 'End', windowsVirtualKeyCode: 35, nativeVirtualKeyCode: 35, modifiers: 2 });
      await sleep(250);
    }
    await send('Input.insertText', { text: chunks[i] }, 30000);
    process.stdout.write('  块 ' + (i + 1) + '/' + chunks.length + ' (' + chunks[i].length + ' 字符)\n');
    await sleep(500);
  }

  await sleep(800);
  await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 's', code: 'KeyS', windowsVirtualKeyCode: 83, nativeVirtualKeyCode: 83, modifiers: 2, commands: ['save'] });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 's', code: 'KeyS', windowsVirtualKeyCode: 83, nativeVirtualKeyCode: 83, modifiers: 2 });
  await sleep(3000);

  const rows = await js(`document.querySelectorAll('.view-line').length`);
  console.log('校验: 可见行 ' + rows + ' / 期望 ' + wantLines + '（Monaco 只渲染可视区，行数仅供参考）');
  ws.close();
})().catch(e => { console.log('ERR ' + e.message); process.exit(1); });
