// 改版本号为 1.17.1，然后点发布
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
  const t = list.find(x => x.type === 'page' && x.url.includes('edu.weixin.qq.com'));
  const ws = new WebSocket(t.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; setTimeout(() => rej(new Error('ws timeout')), 8000); });
  let id = 0; const pend = new Map();
  ws.onmessage = ev => { const m = JSON.parse(ev.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } };
  const send = (method, params = {}) => new Promise((res, rej) => {
    const i = ++id; const tm = setTimeout(() => { pend.delete(i); rej(new Error(method + ' timeout')); }, 45000);
    pend.set(i, m => { clearTimeout(tm); res(m); }); ws.send(JSON.stringify({ id: i, method, params }));
  });
  const js = async e => {
    const r = await send('Runtime.evaluate', { expression: e, returnByValue: true });
    if (r.result.exceptionDetails) return 'EXC';
    return r.result.result.value;
  };
  const click = async (x, y) => {
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
  };
  await send('Page.bringToFront');

  // 1) 版本号输入框
  const box = await js(`(function(){
    var els=document.querySelectorAll('input');
    for(var i=0;i<els.length;i++){
      var e=els[i];
      var ph=String(e.placeholder||'');
      if(ph.indexOf('1.0.0')>=0 || ph.indexOf('版本')>=0){
        var r=e.getBoundingClientRect();
        if(r.width>0) return {x:Math.round(r.left+r.width/2), y:Math.round(r.top+r.height/2), v:String(e.value)};
      }
    }
    return null;
  })()`);
  console.log('版本号输入框: ' + JSON.stringify(box));
  if (!box) { console.log('没找到版本号输入框'); ws.close(); process.exit(1); }

  await click(box.x, box.y);
  await sleep(500);
  await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, nativeVirtualKeyCode: 65, modifiers: 2, commands: ['selectAll'] });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, nativeVirtualKeyCode: 65, modifiers: 2 });
  await sleep(300);
  await send('Input.insertText', { text: '1.17.1' });
  await sleep(800);

  console.log('改后版本号: ' + await js(`(function(){
    var els=document.querySelectorAll('input');
    for(var i=0;i<els.length;i++){
      var ph=String(els[i].placeholder||'');
      if(ph.indexOf('1.0.0')>=0) return String(els[i].value);
    }
    return '(没读到)';
  })()`));

  // 2) 点发布
  console.log('\n点「发布」@(812,562)');
  await click(812, 562);
  await sleep(4000);

  console.log('\n=== 点击后页面文本 ===');
  console.log(await js(`(function(){
    var t=document.body.innerText||"";
    var i=t.indexOf('发布小程序');
    return i<0 ? t.slice(0,600) : t.slice(Math.max(0,i-100), i+600);
  })()`));

  console.log('\n=== 是否还在弹窗 / 有无错误 ===');
  console.log(await js(`(function(){
    var t=document.body.innerText||"";
    var badge=[];
    if(t.indexOf('发布小程序')>=0) badge.push('弹窗还在');
    var m=t.match(/(失败|错误|Error|请[^\\n]{0,20})[^\\n]{0,60}/g);
    return (badge.join(',')||'弹窗已关') + ' || 提示: ' + (m? m.slice(0,5).join(' / ') : '无');
  })()`));

  ws.close(); process.exit(0);
})().catch(e => { console.log('ERR ' + e.message); process.exit(1); });
