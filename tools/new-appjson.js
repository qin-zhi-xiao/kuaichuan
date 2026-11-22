// 右键 → 新建文件 → 输入 app.json → 确定；看是否允许覆盖/报错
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
  await sleep(1300);
  await click(529, 315, 'left');   // 新建文件
  await sleep(1300);

  const hasDlg = await js('/请输入文件名/.test(document.body.innerText||"")');
  console.log('弹窗出现: ' + hasDlg);
  if (!hasDlg) { ws.close(); process.exit(1); }

  // 聚焦输入框并输入
  await js(`(function(){
    var ins = document.querySelectorAll('input');
    for (var i = 0; i < ins.length; i++) {
      var r = ins[i].getBoundingClientRect();
      if (r.width > 60 && r.height > 14) { ins[i].focus(); return 'focused'; }
    }
    return 'no input';
  })()`);
  await sleep(300);
  await send('Input.insertText', { text: 'app.json' });
  await sleep(500);
  console.log('输入框值: ' + await js(`(function(){var ins=document.querySelectorAll('input');for(var i=0;i<ins.length;i++){var r=ins[i].getBoundingClientRect();if(r.width>60&&r.height>14)return ins[i].value;}return '?';})()`));

  // 点确定
  await click(796, 402, 'left');
  await sleep(2000);

  console.log('---- 正文末尾 400 ----');
  console.log(await js('(document.body.innerText||"").slice(-400)'));

  ws.close();
  process.exit(0);
})().catch(e => { console.log('ERR ' + e.message); process.exit(1); });
