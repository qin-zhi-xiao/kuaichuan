#!/usr/bin/env node
// webkitdirectory 的 file input：CDP 需传「目录路径」才会展开，传文件列表不会生效
const http = require('http');
const path = require('path');
const get = p => new Promise((res, rej) => {
  http.get({ host: '127.0.0.1', port: 9222, path: p }, r => {
    let b = ''; r.on('data', c => b += c); r.on('end', () => { try { res(JSON.parse(b)); } catch (e) { res(b); } });
  }).on('error', rej);
});
class CDP {
  constructor(url) {
    this.ws = new WebSocket(url); this.id = 0; this.pending = new Map();
    this.ready = new Promise((res, rej) => { this.ws.onopen = () => res(); this.ws.onerror = () => rej(new Error('ws error')); });
    this.ws.onmessage = ev => {
      const m = JSON.parse(ev.data);
      if (m.id && this.pending.has(m.id)) {
        const { resolve, reject } = this.pending.get(m.id);
        this.pending.delete(m.id); m.error ? reject(new Error(JSON.stringify(m.error))) : resolve(m.result);
      }
    };
  }
  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
      setTimeout(() => { if (this.pending.has(id)) { this.pending.delete(id); reject(new Error('timeout ' + method)); } }, 60000);
    });
  }
  async eval(expr) {
    const r = await this.send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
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
  await cdp.send('DOM.enable');
  await cdp.send('Runtime.enable').catch(() => {});

  const doc = await cdp.send('DOM.getDocument', { depth: -1 });
  const q = await cdp.send('DOM.querySelector', { nodeId: doc.root.nodeId, selector: 'input[type=file]' });
  console.log('input nodeId', q.nodeId, '目标目录', dir);

  const attempts = [dir, dir.replace(/\//g, '\\'), dir.replace(/\\/g, '/')];
  for (const a of attempts) {
    try {
      await cdp.send('DOM.setFileInputFiles', { files: [a], nodeId: q.nodeId });
      await sleep(300);
      const n = await cdp.eval('(function(){var f=document.querySelector("input[type=file]");return f&&f.files?f.files.length:-1})()');
      console.log('传', a, '→ files.length =', n);
      if (n > 0) {
        const s = await cdp.eval('JSON.stringify([].slice.call(document.querySelector("input[type=file]").files).slice(0,4).map(function(x){return x.webkitRelativePath||x.name}))');
        console.log('样例:', s);
        break;
      }
    } catch (e) { console.log('传', a, '失败:', e.message); }
  }

  await sleep(5000);
  console.log(await cdp.eval('JSON.stringify({url:location.href,text:(document.body.innerText||"").replace(/\\s+/g," ").slice(0,600)})'));
  process.exit(0);
})().catch(e => { console.log('ERR', e.message); process.exit(1); });
