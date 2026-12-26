// 发布当前项目：版本号改为指定值（默认 1.18.5），点弹窗「发布」并跟踪结果
// 用法：node pub-1181.js [版本号]（先点顶部「发布」打开弹窗）
const VER = process.argv[2] || '1.18.5';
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
  const t = list.find(x => x.type === 'page' && x.url.includes('/editor/4759588622381809665')) ||
            list.find(x => x.type === 'page' && x.url.includes('edu.weixin.qq.com'));
  if (!t) { console.log('没有编辑器标签页'); process.exit(1); }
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
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
  };
  await send('Page.bringToFront');

  // 1) 确认弹窗在，定位版本号输入框
  const box = await js(`(function(){
    var els=document.querySelectorAll('input');
    for(var i=0;i<els.length;i++){
      var e=els[i]; var ph=String(e.placeholder||'');
      if(ph.indexOf('1.0.0')>=0){ var r=e.getBoundingClientRect();
        return {x:Math.round(r.left+r.width/2),y:Math.round(r.top+r.height/2),v:String(e.value)}; }
    }
    return null;
  })()`);
  console.log('版本号输入框: ' + JSON.stringify(box));
  if (!box) { console.log('弹窗没开或没找到输入框'); ws.close(); process.exit(1); }

  await click(box.x, box.y);
  await sleep(400);
  await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, nativeVirtualKeyCode: 65, modifiers: 2, commands: ['selectAll'] });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, nativeVirtualKeyCode: 65, modifiers: 2 });
  await sleep(250);
  await send('Input.insertText', { text: VER });
  await sleep(700);
  const ver = await js(`(function(){var e=document.querySelectorAll('input');for(var i=0;i<e.length;i++)if(String(e[i].placeholder||'').indexOf('1.0.0')>=0)return String(e[i].value);return '?';})()`);
  console.log('改后版本号: ' + ver);
  if (ver !== VER) { console.log('版本号没改成，中止'); ws.close(); process.exit(1); }

  // 2) 点弹窗里的绿色「发布」按钮（取底部按钮，排除顶部工具栏同名按钮）
  const pub = await js(`(function(){
    var out=[];[...document.querySelectorAll('*')].forEach(function(e){
      if((e.innerText||'').trim()==='发布'&&e.children.length===0){
        var r=e.getBoundingClientRect();
        if(r.width>0&&r.height>0&&r.top>300) out.push({x:Math.round(r.left+r.width/2),y:Math.round(r.top+r.height/2)});
      }});
    return out.length?JSON.stringify(out[out.length-1]):null;
  })()`);
  console.log('发布按钮: ' + pub);
  if (!pub) { console.log('没找到弹窗发布按钮'); ws.close(); process.exit(1); }
  const p = JSON.parse(pub);
  await click(p.x, p.y);
  console.log('已点发布，等待…');
  await sleep(9000);

  console.log('\n=== 发布后页面文本 ===');
  console.log(await js(`(function(){var t=document.body.innerText||'';return t.slice(0,700)})()`));
  console.log('\n=== 状态判定 ===');
  console.log(await js(`(function(){var t=document.body.innerText||'';
    var hasModal=t.indexOf('发布小程序')>=0;
    var m=t.match(/(成功|失败|错误|Error|版本|审核|体验版)[^\\n]{0,60}/g);
    return (hasModal?'弹窗仍在':'弹窗已关')+' || '+(m?m.slice(0,8).join(' / '):'无提示');
  })()`));

  ws.close(); process.exit(0);
})().catch(e => { console.log('ERR ' + e.message); process.exit(1); });
