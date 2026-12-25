#!/usr/bin/env node
// 把 src/ 目录整体喂给平台的「导入」文件框（webkitdirectory），由平台自己建项目
const fs = require('fs');
const path = require('path');
const http = require('http');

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
  const root = process.argv[2] || path.resolve(__dirname, '..', 'src');
  const files = [];
  (function walk(d) {
    for (const n of fs.readdirSync(d)) {
      const p = path.join(d, n);
      const st = fs.statSync(p);
      if (st.isDirectory()) walk(p);
      else if (!n.endsWith('.bak')) files.push(p.replace(/\//g, '\\'));
    }
  })(root);
  console.log('待传文件', files.length, '来自', root);

  const list = await get('/json/list');
  const t = list.find(x => x.type === 'page' && (x.url || '').includes('edu.weixin.qq.com'));
  const cdp = new CDP(t.webSocketDebuggerUrl);
  await cdp.ready;
  await cdp.send('DOM.enable');
  await cdp.send('Runtime.enable').catch(() => {});

  const doc = await cdp.send('DOM.getDocument', { depth: -1, pierce: true });
  let nodeId = null;
  for (const sel of ['input[type=file][webkitdirectory]', 'input[type=file]']) {
    const q = await cdp.send('DOM.querySelector', { nodeId: doc.root.nodeId, selector: sel }).catch(() => null);
    if (q && q.nodeId) { nodeId = q.nodeId; console.log('用选择器', sel, 'nodeId', nodeId); break; }
  }
  if (!nodeId) { console.log('页面没有 file input，请先点「导入」'); process.exit(1); }

  await cdp.send('DOM.setFileInputFiles', { files, nodeId });
  console.log('已注入文件，等平台处理…');
  await sleep(6000);
  console.log(await cdp.eval('JSON.stringify({url:location.href,text:(document.body.innerText||"").replace(/\\s+/g," ").slice(0,800)})'));
  process.exit(0);
})().catch(e => { console.log('ERR', e.message); process.exit(1); });
