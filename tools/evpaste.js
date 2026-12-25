// 用合成 ClipboardEvent 直接给 Monaco 喂内容（不依赖系统剪贴板 / Ctrl+V）
//   node tools/evpaste.js <相对 src 的路径> [--probe]
const http = require('http');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', 'src');
const rel = process.argv[2];
const probe = process.argv.includes('--probe');

const getJson = p => new Promise((res, rej) => {
  http.get({ host: '127.0.0.1', port: 9222, path: p }, r => {
    let b = ''; r.on('data', c => b += c);
    r.on('end', () => { try { res(JSON.parse(b)); } catch (e) { rej(e); } });
  }).on('error', rej);
});
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  const list = await getJson('/json/list');
  const t = list.find(x => x.type === 'page' && x.url.includes('/editor/'));
  if (!t) throw new Error('没找到编辑器页面');

  const ws = new WebSocket(t.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; setTimeout(() => rej(new Error('ws 超时')), 8000); });
  let id = 0; const pend = new Map();
  ws.onmessage = ev => { const m = JSON.parse(ev.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } };
  const send = (method, params = {}) => new Promise((res, rej) => {
    const i = ++id; const tm = setTimeout(() => { pend.delete(i); rej(new Error(method + ' timeout')); }, 60000);
    pend.set(i, m => { clearTimeout(tm); res(m); }); ws.send(JSON.stringify({ id: i, method, params }));
  });
  const js = async expr => {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true });
    if (r.result.exceptionDetails) return 'EXC:' + JSON.stringify((r.result.exceptionDetails.exception && r.result.exceptionDetails.exception.description) || '').slice(0, 400);
    return r.result.result.value;
  };
  await send('Page.bringToFront');

  console.log('当前标签: ' + await js(`(function(){
    var a=Array.prototype.map.call(document.querySelectorAll('[class*="tab"],[class*="Tab"]'),function(e){return (e.innerText||'').trim();}).filter(function(s){return s&&s.length<40;});
    return a.slice(0,25).join(' / ');
  })()`));
  console.log('代码区首行: ' + await js(`(function(){var a=document.querySelectorAll('.view-line');return a.length?(a[0].innerText||'').trim().slice(0,80):'(无)';})()`));

  if (!probe && rel) {
    const text = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    console.log(`本地 ${rel}: ${text.length} 字符`);

    // 1) 点进代码区聚焦
    const box = await js(`(function(){
      var el=document.querySelector('.monaco-editor');
      if(!el) return null;
      var r=el.getBoundingClientRect();
      return {x: Math.round(r.left + Math.min(200, r.width/2)), y: Math.round(r.top + 30)};
    })()`);
    if (!box) throw new Error('没有 .monaco-editor');
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: box.x, y: box.y, button: 'left', clickCount: 1 });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: box.x, y: box.y, button: 'left', clickCount: 1 });
    await sleep(600);

    // 2) 全选
    await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, nativeVirtualKeyCode: 65, modifiers: 2, commands: ['editor.action.selectAll'] });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, nativeVirtualKeyCode: 65, modifiers: 2 });
    await sleep(500);
    console.log('全选后选区字符数: ' + await js(`(function(){
      var s=window.getSelection(); return s?String(s).length:-1;
    })()`));

    // 3) 合成 paste 事件
    const r = await js(`(function(){
      var el = document.querySelector('.monaco-editor');
      var ta = document.querySelector('.monaco-editor textarea.inputarea') || document.querySelector('.monaco-editor textarea');
      var target = ta || el;
      var dt = new DataTransfer();
      dt.setData('text/plain', ${JSON.stringify(text)});
      var ev = new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true });
      var notCancelled = target.dispatchEvent(ev);
      return 'target=' + (ta ? 'textarea' : 'editor') + ' dispatched=' + notCancelled + ' defaultPrevented=' + ev.defaultPrevented;
    })()`);
    console.log('paste: ' + r);
    await sleep(2500);

    // 4) 回读
    console.log('写入后行数: ' + await js('document.querySelectorAll(".view-line").length'));
    console.log('首行: ' + await js(`(function(){var a=document.querySelectorAll('.view-line');return a.length?(a[0].innerText||'').trim().slice(0,90):'(无)';})()`));
    console.log('末行: ' + await js(`(function(){var a=document.querySelectorAll('.view-line');return a.length?(a[a.length-1].innerText||'').trim().slice(0,90):'(无)';})()`));

    // 5) 保存
    await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 's', code: 'KeyS', windowsVirtualKeyCode: 83, nativeVirtualKeyCode: 83, modifiers: 2, commands: ['save'] });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 's', code: 'KeyS', windowsVirtualKeyCode: 83, nativeVirtualKeyCode: 83, modifiers: 2 });
    await sleep(6000);
    console.log('构建错误: ' + await js(`(function(){
      var t=document.body.innerText||"";
      var m=t.match(/Build server request failed[^\\n]*/); return m?m[0].slice(0,300):"(无)";
    })()`));
  }
  ws.close(); process.exit(0);
})().catch(e => { console.log('ERR ' + e.message); process.exit(1); });
