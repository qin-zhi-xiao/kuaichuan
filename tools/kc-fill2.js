#!/usr/bin/env node
// 平台每次点「导入」都新建一个 display:none 的 input。先让它可见，再按 nodeId 注入目录。
const path = require('path'); const http = require('http');
const get = p => new Promise((res, rej) => {
  http.get({ host: '127.0.0.1', port: 9222, path: p }, r => {
    let b = ''; r.on('data', c => b += c); r.on('end', () => { try { res(JSON.parse(b)); } catch (e) { res(b); } });
  }).on('error', rej);
});
class CDP {
  constructor(url) {
    this.ws = new WebSocket(url); this.id = 0; this.pending = new Map(); this.events = [];
    this.ready = new Promise((res, rej) => { this.ws.onopen = () => res(); this.ws.onerror = () => rej(new Error('ws error')); });
    this.ws.onmessage = ev => {
      const m = JSON.parse(ev.data);
      if (m.id && this.pending.has(m.id)) {
        const { resolve, reject } = this.pending.get(m.id);
        this.pending.delete(m.id); m.error ? reject(new Error(JSON.stringify(m.error))) : resolve(m.result);
      } else if (m.method) this.events.push(m);
    };
  }
  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
      setTimeout(() => { if (this.pending.has(id)) { this.pending.delete(id); reject(new Error('timeout ' + method)); } }, 40000);
    });
  }
  async eval(expr) {
    const r = await this.send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true, userGesture: true });
    if (r.exceptionDetails) return { __error: r.exceptionDetails.exception?.description || 'exc' };
    return r.result.value;
  }
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  const dir = process.argv[2] || path.resolve(__dirname, '..', 'src');
  const list = await get('/json/list');
  const t = list.find(x => x.type === 'page' && (x.url || '').includes('edu.weixin.qq.com'));
  const cdp = new CDP(t.webSocketDebuggerUrl);
  await cdp.ready;
  await cdp.send('DOM.enable'); await cdp.send('Runtime.enable'); await cdp.send('Page.enable');
  // 后台标签的 input 可能不响应注入，先切到前台
  await cdp.send('Page.bringToFront').catch(() => {});
  await sleep(300);

  // 让所有 file input 可见，并给最后一个加标记
  console.log('显示:', await cdp.eval(`(function(){
    var all=[].slice.call(document.querySelectorAll('input[type=file]'));
    all.forEach(function(x){x.style.display='inline-block';x.style.width='1px';x.style.height='1px';x.style.opacity='0.01'});
    var last=all[all.length-1]; if(last) last.setAttribute('data-kc','1');
    return all.length;
  })()`));

  const doc = await cdp.send('DOM.getDocument', { depth: -1 });
  const q = await cdp.send('DOM.querySelectorAll', { nodeId: doc.root.nodeId, selector: 'input[type=file][data-kc="1"]' });
  const ids = q.nodeIds || [];
  console.log('带标记的 nodeId:', JSON.stringify(ids));
  if (!ids.length) process.exit(1);

  // 埋 change 监听
  await cdp.eval(`(function(){window.__KC=[];document.addEventListener('change',function(e){var f=e.target;if(f&&f.type==='file'){window.__KC.push({n:(f.files||[]).length,rel:(f.files&&f.files[0])?f.files[0].webkitRelativePath:''})}},true);return 'ok'})()`);

  // 先用一个简单文件探一下这个页面到底收不收注入
  await cdp.send('DOM.setFileInputFiles', { files: ['C:\\Windows\\win.ini'], nodeId: ids[ids.length - 1] });
  await sleep(400);
  console.log('单文件探测 files:', await cdp.eval(`(function(){var f=document.querySelector('input[type=file][data-kc="1"]');return f&&f.files?f.files.length:-1})()`));

  await cdp.send('DOM.setFileInputFiles', { files: [dir], nodeId: ids[ids.length - 1] });
  await sleep(600);
  console.log('注入后 files:', await cdp.eval(`(function(){var f=document.querySelector('input[type=file][data-kc="1"]');return f&&f.files?f.files.length:-1})()`));
  console.log('change 记录:', await cdp.eval('JSON.stringify(window.__KC)'));

  await sleep(5000);
  console.log('页面:', await cdp.eval('JSON.stringify({url:location.href,text:(document.body.innerText||"").replace(/\\s+/g," ").slice(0,600)})'));
  const reqs = cdp.events.filter(e => e.method === 'Network.requestWillBeSent').map(e => e.params.request.url).slice(-6);
  console.log('最近请求:', JSON.stringify(reqs, null, 1));
  process.exit(0);
})().catch(e => { console.log('ERR', e.message); process.exit(1); });
