#!/usr/bin/env node
// 对照实验：同页面自建 input 能否注入；平台 input 到底什么状态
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
      setTimeout(() => { if (this.pending.has(id)) { this.pending.delete(id); reject(new Error('timeout ' + method)); } }, 30000);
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
  const list = await get('/json/list');
  const t = list.find(x => x.type === 'page' && (x.url || '').includes('edu.weixin.qq.com'));
  const cdp = new CDP(t.webSocketDebuggerUrl);
  await cdp.ready;
  await cdp.send('DOM.enable'); await cdp.send('Runtime.enable');

  // 1. 自建 input
  console.log('建探针:', await cdp.eval(`(function(){
    var i=document.createElement('input'); i.type='file'; i.id='kcprobe';
    i.style.cssText='position:fixed;left:2px;top:2px;width:120px;height:22px;z-index:999999';
    document.body.appendChild(i); return !!document.getElementById('kcprobe');
  })()`));
  const doc = await cdp.send('DOM.getDocument', { depth: -1 });
  const p1 = await cdp.send('DOM.querySelector', { nodeId: doc.root.nodeId, selector: '#kcprobe' });
  console.log('探针 nodeId', p1.nodeId);
  try {
    await cdp.send('DOM.setFileInputFiles', { files: ['C:\\Windows\\win.ini'], nodeId: p1.nodeId });
    await sleep(300);
    console.log('探针 files.length =', await cdp.eval('document.getElementById("kcprobe").files.length'));
  } catch (e) { console.log('探针注入异常:', e.message); }

  // 2. 平台 input 的详情
  const p2 = await cdp.send('DOM.querySelectorAll', { nodeId: doc.root.nodeId, selector: 'input[type=file]:not(#kcprobe)' });
  console.log('平台 input nodeIds', JSON.stringify(p2.nodeIds));
  for (const nid of (p2.nodeIds || [])) {
    try {
      const d = await cdp.send('DOM.describeNode', { nodeId: nid, depth: 1 });
      console.log('  ', nid, '→', JSON.stringify(d.node).slice(0, 260));
    } catch (e) { console.log('  ', nid, 'describe 失败', e.message); }
  }
  // 3. 试着注入平台的第一个 input
  if (p2.nodeIds && p2.nodeIds.length) {
    try {
      await cdp.send('DOM.setFileInputFiles', { files: ['C:\\Windows\\win.ini'], nodeId: p2.nodeIds[0] });
      await sleep(300);
      console.log('平台 input 注入后各 files:', await cdp.eval('[].slice.call(document.querySelectorAll("input[type=file]")).map(function(f){return (f.files||[]).length})'));
    } catch (e) { console.log('平台注入异常:', e.message); }
  }
  await cdp.eval('var e=document.getElementById("kcprobe"); e&&e.remove(); "cleaned"');
  process.exit(0);
})().catch(e => { console.log('ERR', e.message); process.exit(1); });
