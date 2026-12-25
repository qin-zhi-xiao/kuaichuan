// 通用 Monaco 写入：node tools/mw.js <相对 src 的路径>   或   node tools/mw.js --probe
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
  console.log('target: ' + t.url);

  const ws = new WebSocket(t.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; setTimeout(() => rej(new Error('ws 超时')), 8000); });
  let id = 0; const pend = new Map();
  ws.onmessage = ev => {
    const m = JSON.parse(ev.data);
    if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); }
  };
  const send = (method, params = {}) => new Promise((res, rej) => {
    const i = ++id;
    const tm = setTimeout(() => { pend.delete(i); rej(new Error(method + ' timeout')); }, 40000);
    pend.set(i, m => { clearTimeout(tm); res(m); });
    ws.send(JSON.stringify({ id: i, method, params }));
  });
  const js = async expr => {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true });
    if (r.result.exceptionDetails) {
      return 'EXC:' + JSON.stringify((r.result.exceptionDetails.exception && r.result.exceptionDetails.exception.description) || '').slice(0, 300);
    }
    return r.result.result.value;
  };

  console.log('monaco: ' + await js('typeof window.monaco'));
  console.log('模型: ' + await js(`(function(){
    if(!window.monaco||!monaco.editor.getModels)return 'no monaco';
    return monaco.editor.getModels().map(function(m){
      return decodeURIComponent(m.uri.toString())+' ['+m.getValue().length+']';
    }).join(' | ');
  })()`));

  if (!probe && rel) {
    const text = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    const base = path.basename(rel);
    const set = await js(`(function(){
      if(!window.monaco||!monaco.editor.getModels)return 'no monaco';
      var ms=monaco.editor.getModels(),m=null;
      for(var i=0;i<ms.length;i++){
        var u=decodeURIComponent(ms[i].uri.toString());
        if(u.indexOf(${JSON.stringify(rel)})>=0||u.indexOf(${JSON.stringify(base)})>=0){m=ms[i];break;}
      }
      if(!m)return 'NO_MODEL 没打开该文件 -> '+ms.map(function(x){return decodeURIComponent(x.uri.toString());}).join(',');
      m.setValue(${JSON.stringify(text)});
      return 'set ok len='+m.getValue().length+' uri='+decodeURIComponent(m.uri.toString());
    })()`);
    console.log('setValue: ' + set);
    await sleep(1500);
    console.log('回读长度: ' + await js(`(function(){
      var ms=monaco.editor.getModels();
      for(var i=0;i<ms.length;i++){
        var u=decodeURIComponent(ms[i].uri.toString());
        if(u.indexOf(${JSON.stringify(base)})>=0)return ms[i].getValue().length;
      }
      return -1;
    })()`));
    await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 's', code: 'KeyS', windowsVirtualKeyCode: 83, nativeVirtualKeyCode: 83, modifiers: 2, commands: ['save'] });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 's', code: 'KeyS', windowsVirtualKeyCode: 83, nativeVirtualKeyCode: 83, modifiers: 2 });
    await sleep(5000);
    console.log('构建错误: ' + await js('(function(){var m=(document.body.innerText||"").match(/Build server request failed[^\\n]*/);return m?m[0]:"(无)";})()'));
  }
  ws.close();
  process.exit(0);
})().catch(e => { console.log('ERR ' + e.message); process.exit(1); });
