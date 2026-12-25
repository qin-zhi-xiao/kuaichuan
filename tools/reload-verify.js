// 重载编辑器页，验证保存是否真的落到服务端（重载后内容还在 = 存住了）
const http = require('http');
const { execSync } = require('child_process');
const getJson = p => new Promise((res, rej) => {
  http.get({ host: '127.0.0.1', port: 9222, path: p }, r => {
    let b = ''; r.on('data', c => b += c);
    r.on('end', () => { try { res(JSON.parse(b)); } catch (e) { rej(e); } });
  }).on('error', rej);
});
const sleep = ms => new Promise(r => setTimeout(r, ms));
(async () => {
  const v = await getJson('/json/version');
  const bws = new WebSocket(v.webSocketDebuggerUrl);
  await new Promise(r => (bws.onopen = r));
  let bid = 0;
  const bsend = (method, params = {}) => new Promise(res => {
    const i = ++bid;
    const onMsg = e => { const m = JSON.parse(e.data); if (m.id === i) { bws.removeEventListener('message', onMsg); res(m); } };
    bws.addEventListener('message', onMsg);
    bws.send(JSON.stringify({ id: i, method, params }));
  });
  await bsend('Browser.grantPermissions', { origin: 'https://edu.weixin.qq.com', permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite'] });
  bws.close();

  const list = await getJson('/json/list');
  const t = list.find(x => x.type === 'page' && x.url.includes('/editor/'));
  const ws = new WebSocket(t.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; setTimeout(() => rej(new Error('ws 超时')), 8000); });
  let id = 0; const pend = new Map();
  ws.onmessage = ev => { const m = JSON.parse(ev.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } };
  const send = (method, params = {}) => new Promise((res, rej) => {
    const i = ++id; const tm = setTimeout(() => { pend.delete(i); rej(new Error(method + ' timeout')); }, 40000);
    pend.set(i, m => { clearTimeout(tm); res(m); }); ws.send(JSON.stringify({ id: i, method, params }));
  });
  const js = async expr => {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true });
    if (r.result.exceptionDetails) return 'EXC:' + JSON.stringify((r.result.exceptionDetails.exception && r.result.exceptionDetails.exception.description) || '').slice(0, 300);
    return r.result.result.value;
  };

  console.log('重载中…');
  await send('Page.reload', { ignoreCache: true });
  await sleep(15000);

  console.log('页面就绪: ' + await js('document.readyState'));
  console.log('有代码区: ' + await js('!!document.querySelector(".monaco-editor")'));
  console.log('首行: ' + await js(`(function(){var a=document.querySelectorAll('.view-line');return a.length?(a[0].innerText||'').trim().slice(0,90):'(无)';})()`));
  console.log('错误面板: ' + await js(`(function(){
    var t=document.body.innerText||"";
    var m=t.match(/Build server request failed[^\\n]*/);
    return m? m[0].slice(0,300) : '(无构建错误)';
  })()`));

  // 打开 relay.js（若重载后回到别的文件）
  const box = await js(`(function(){
    var el=document.querySelector('.monaco-editor'); if(!el) return null;
    var r=el.getBoundingClientRect();
    return {x: Math.round(r.left+Math.min(200,r.width/2)), y: Math.round(r.top+30)};
  })()`);
  if (box) {
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: box.x, y: box.y, button: 'left', clickCount: 1 });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: box.x, y: box.y, button: 'left', clickCount: 1 });
    await sleep(600);
    await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, nativeVirtualKeyCode: 65, modifiers: 2, commands: ['editor.action.selectAll'] });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, nativeVirtualKeyCode: 65, modifiers: 2 });
    await sleep(400);
    await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'c', code: 'KeyC', windowsVirtualKeyCode: 67, nativeVirtualKeyCode: 67, modifiers: 2, commands: ['editor.action.clipboardCopyAction'] });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'c', code: 'KeyC', windowsVirtualKeyCode: 67, nativeVirtualKeyCode: 67, modifiers: 2 });
    await sleep(1500);
    const clip = execSync('powershell -NoProfile -Command "[Console]::OutputEncoding=[System.Text.Encoding]::UTF8; Get-Clipboard -Raw"', { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).replace(/\r\n/g, '\n');
    console.log('\n=== 重载后内容长度: ' + clip.length + ' ===');
    console.log('首行: ' + clip.split('\n')[0]);
    console.log('含损坏行 module.exports.call: ' + /module\.exports\.call/.test(clip));
    console.log('含 call: call 导出: ' + /call: call/.test(clip));
    console.log('module.exports 行:');
    clip.split('\n').forEach((l, i) => { if (/module\.exports/.test(l)) console.log(`  L${i + 1}: ${l}`); });
    console.log('--- 末 200 ---');
    console.log(clip.slice(-200));
  }
  ws.close(); process.exit(0);
})().catch(e => { console.log('ERR ' + e.message); process.exit(1); });
