// 单文件推送：DOM 点击打开文件（不依赖坐标）＋ 剪贴板粘贴写入（不被 Monaco 自动缩进污染）
//   node tools/push-one.js pages/login/login.js [pages/index/index.js ...]
// 为什么不用 push.js：它靠 __q.treeRow(name) 的坐标点行，树滚动/重名时会点空；
// 为什么不用 push-chunk.js：它用 Input.insertText，Monaco 会自动缩进，远端文件被污染。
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

const ROWS = `(function(){
  var c = document.querySelector('.file-tree-container'); if(!c) return '';
  return [].slice.call(c.querySelectorAll('div')).filter(function(e){
    return (e.innerText||'').trim() && e.children.length<=3;
  }).map(function(e){ return (e.innerText||'').trim().split(String.fromCharCode(10))[0].trim(); }).join('|');
})()`;

(async () => {
  const targets = process.argv.slice(2).map(s => s.replace(/\\/g, '/').replace(/^.*?src\//, ''));
  if (!targets.length) { console.log('用法: node tools/push-one.js pages/login/login.js'); process.exit(1); }

  const list = await get('/json/list');
  const page = list.find(t => (t.url || '').includes('/editor/'));
  if (!page) { console.log('没有编辑器标签'); process.exit(1); }
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; setTimeout(() => rej(new Error('ws timeout')), 8000); });
  let id = 0;
  const send = (method, params = {}, timeout = 20000) => new Promise((res, rej) => {
    const i = ++id;
    const onMsg = e => {
      const m = JSON.parse(e.data);
      if (m.id === i) { ws.removeEventListener('message', onMsg); clearTimeout(tm); res(m.result); }
    };
    const tm = setTimeout(() => { ws.removeEventListener('message', onMsg); rej(new Error('timeout ' + method)); }, timeout);
    ws.addEventListener('message', onMsg);
    ws.send(JSON.stringify({ id: i, method, params }));
  });
  const js = async expr => {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true, userGesture: true });
    if (r && r.exceptionDetails) return 'EXC:' + ((r.exceptionDetails.exception && r.exceptionDetails.exception.description) || r.exceptionDetails.text || '');
    return r && r.result ? r.result.value : undefined;
  };
  const combo = async key => {
    const code = key.toUpperCase().charCodeAt(0);
    const params = { key, code: 'Key' + key.toUpperCase(), windowsVirtualKeyCode: code, nativeVirtualKeyCode: code, modifiers: 2 };
    await send('Input.dispatchKeyEvent', Object.assign({ type: 'rawKeyDown' }, params));
    await send('Input.dispatchKeyEvent', Object.assign({ type: 'keyUp' }, params));
  };

  await js(CLICK);

  const rowNames = async () => String(await js(ROWS) || '').split('|');
  const ensureOpen = async (folder, childName) => {
    for (let i = 0; i < 3; i++) {
      if ((await rowNames()).includes(childName)) return true;
      await js(`(${CLICK})(${JSON.stringify(folder)}, false)`);
      await sleep(800);
    }
    return (await rowNames()).includes(childName);
  };

  let ok = 0, fail = 0;
  for (const rel of targets) {
    const local = path.join(SRC, rel);
    if (!fs.existsSync(local)) { console.log('! 本地缺 ' + rel); fail++; continue; }
    const content = fs.readFileSync(local, 'utf8');
    const segs = rel.split('/'); const base = segs.pop();
    console.log('→ ' + rel + '  (' + content.length + ' 字符)');

    let opened = false;
    for (const s of segs) {
      if (!(await ensureOpen(s, segs[segs.indexOf(s) + 1] || base))) { console.log('  展不开 ' + s); break; }
      await js(`(${CLICK})(${JSON.stringify(base)}, false)`); await sleep(700);
      let cur = await js(CURPATH);
      if (cur && cur.endsWith(rel)) { opened = true; break; }
      await js(`(${CLICK})(${JSON.stringify(base)}, true)`); await sleep(700);
      cur = await js(CURPATH);
      if (cur && cur.endsWith(rel)) { opened = true; break; }
    }
    if (!opened) { console.log('  ✗ 打不开，当前 ' + await js(CURPATH)); fail++; continue; }

    await send('Page.bringToFront');
    const hasFocus = await js('document.hasFocus()');
    if (!hasFocus) await send('Page.bringToFront');
    await sleep(300);
    const okClip = await js(`navigator.clipboard.writeText(${JSON.stringify(content)}).then(function(){return 'ok'}).catch(function(e){return 'fail:'+e.message})`);
    if (okClip !== 'ok') { console.log('  ✗ 写剪贴板失败: ' + okClip); fail++; continue; }
    const focused = await js("(()=>{const ta=document.querySelector('.monaco-editor textarea.inputarea'); if(!ta) return false; ta.focus(); return document.activeElement===ta;})()");
    if (!focused) { console.log('  ✗ 聚焦编辑器失败'); fail++; continue; }
    await sleep(200);
    await combo('a'); await sleep(250);
    await combo('v'); await sleep(1200);
    await combo('s'); await sleep(1500);
    const cur2 = await js(CURPATH);
    console.log('  ✓ 已写入 ' + cur2);
    ok++;
  }
  console.log(`完成: ${ok} 成功, ${fail} 失败`);
  ws.close();
  process.exit(fail ? 1 : 0);
})().catch(e => { console.log('ERR ' + e.message); process.exit(1); });
