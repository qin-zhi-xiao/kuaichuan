#!/usr/bin/env node
// 诊断：平台「导入」真正用的那个 file input 到底收到了什么
const fs = require('fs'); const path = require('path'); const http = require('http');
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
      setTimeout(() => { if (this.pending.has(id)) { this.pending.delete(id); reject(new Error('timeout ' + method)); } }, 30000);
    });
  }
  async eval(expr) {
    const r = await this.send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true, userGesture: true });
    if (r.exceptionDetails) return { __error: r.exceptionDetails.exception?.description || 'exc' };
    return r.result.value;
  }
  waitEvent(method, ms = 8000) {
    return new Promise(resolve => {
      const t0 = Date.now();
      const iv = setInterval(() => {
        const i = this.events.findIndex(e => e.method === method);
        if (i >= 0) { const e = this.events.splice(i, 1)[0]; clearInterval(iv); resolve(e.params); }
        else if (Date.now() - t0 > ms) { clearInterval(iv); resolve(null); }
      }, 150);
    });
  }
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  const dir = path.resolve(__dirname, '..', 'src');
  const list = await get('/json/list');
  const t = list.find(x => x.type === 'page' && (x.url || '').includes('edu.weixin.qq.com'));
  const cdp = new CDP(t.webSocketDebuggerUrl);
  await cdp.ready;
  await cdp.send('Page.enable'); await cdp.send('DOM.enable'); await cdp.send('Runtime.enable');

  // 先埋一个 change 监听，记录 handler 收到的东西
  await cdp.eval(`(function(){
    window.__KC=[];
    document.addEventListener('change',function(e){
      var f=e.target;
      if(f&&f.tagName==='INPUT'&&f.type==='file'){
        window.__KC.push({n:(f.files||[]).length, rel:(f.files&&f.files[0])?f.files[0].webkitRelativePath:'', first:(f.files&&f.files[0])?f.files[0].name:'', t:Date.now()});
      }
    },true);
    return 'watch ok, inputs='+document.querySelectorAll('input[type=file]').length;
  })()`).then(v => console.log('埋点:', v));

  await cdp.send('Page.setInterceptFileChooserDialog', { enabled: true });
  await cdp.eval('document.querySelector(".btn-import").click()');
  const ev = await cdp.waitEvent('Page.fileChooserOpened', 8000);
  console.log('事件:', JSON.stringify(ev));
  if (!ev) process.exit(1);

  // 用 backendNodeId 解析出真实节点，读它的 files
  const res = await cdp.send('DOM.resolveNode', { backendNodeId: ev.backendNodeId });
  const oid = res.object.objectId;
  const readLen = async () => {
    const r = await cdp.send('Runtime.callFunctionOn', {
      objectId: oid, returnByValue: true,
      functionDeclaration: 'function(){return {n:this.files?this.files.length:-1, wd:this.hasAttribute("webkitdirectory"), multi:this.multiple, outer:this.outerHTML.slice(0,120)}}',
    });
    return r.result.value;
  };
  console.log('注入前:', JSON.stringify(await readLen()));

  await cdp.send('DOM.setFileInputFiles', { files: [dir], backendNodeId: ev.backendNodeId });
  await sleep(300);
  console.log('注入后:', JSON.stringify(await readLen()).slice(0, 300));
  console.log('监听记录:', await cdp.eval('JSON.stringify(window.__KC)'));

  await sleep(4000);
  console.log('监听记录(4s后):', await cdp.eval('JSON.stringify(window.__KC)'));
  console.log('页面:', await cdp.eval('JSON.stringify({url:location.href,text:(document.body.innerText||"").replace(/\\s+/g," ").slice(0,500)})'));
  await cdp.send('Page.setInterceptFileChooserDialog', { enabled: false }).catch(() => {});
  process.exit(0);
})().catch(e => { console.log('ERR', e.message); process.exit(1); });
