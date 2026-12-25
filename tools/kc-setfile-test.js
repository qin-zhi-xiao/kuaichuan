#!/usr/bin/env node
// 最小验证：一个空白页 + input[type=file]，setFileInputFiles 到底能不能塞进文件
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
    const r = await this.send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) return { __error: r.exceptionDetails.exception?.description || 'exc' };
    return r.result.value;
  }
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  // 建新标签
  const ver = await get('/json/version');
  const bws = new WebSocket(ver.webSocketDebuggerUrl);
  await new Promise((res, rej) => { bws.onopen = res; bws.onerror = () => rej(new Error('bws fail')); });
  let id = 0; const pend = new Map();
  bws.onmessage = ev => { const m = JSON.parse(ev.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } };
  const bsend = (method, params = {}) => new Promise((res, rej) => {
    const i = ++id; pend.set(i, m => m.error ? rej(new Error(JSON.stringify(m.error))) : res(m.result));
    bws.send(JSON.stringify({ id: i, method, params }));
    setTimeout(() => { if (pend.has(i)) { pend.delete(i); rej(new Error('timeout ' + method)); } }, 20000);
  });
  const { targetId } = await bsend('Target.createTarget', { url: 'about:blank' });
  const tl = await get('/json/list');
  const t = tl.find(x => x.id === targetId) || tl.find(x => x.url === 'about:blank');
  await sleep(600);
  const cdp = new CDP(t.webSocketDebuggerUrl);
  await cdp.ready;
  await cdp.send('Page.enable'); await cdp.send('DOM.enable'); await cdp.send('Runtime.enable');

  await cdp.send('Page.navigate', { url: 'data:text/html,<input id=f type=file><input id=g type=file webkitdirectory multiple>' });
  await sleep(1200);

  const doc = await cdp.send('DOM.getDocument', { depth: -1 });
  const q1 = await cdp.send('DOM.querySelector', { nodeId: doc.root.nodeId, selector: '#f' });
  const q2 = await cdp.send('DOM.querySelector', { nodeId: doc.root.nodeId, selector: '#g' });
  console.log('nodeId #f', q1.nodeId, '#g', q2.nodeId);

  // 测试1：普通 input + 单个简单文件
  await cdp.send('DOM.setFileInputFiles', { files: ['C:\\Windows\\win.ini'], nodeId: q1.nodeId });
  await sleep(400);
  console.log('普通input + 简单路径 →', await cdp.eval('document.getElementById("f").files.length'));

  // 测试2：带中文/空格路径
  const cn = 'C:\\Users\\覃庆培\\Documents\\SCP_欧米茄协议\\工作区\\快传\\src\\app.json';
  await cdp.send('DOM.setFileInputFiles', { files: [cn], nodeId: q1.nodeId });
  await sleep(400);
  console.log('普通input + 中文路径 →', await cdp.eval('document.getElementById("f").files.length'));

  // 测试3：webkitdirectory + 目录
  const dir = 'C:\\Users\\覃庆培\\Documents\\SCP_欧米茄协议\\工作区\\快传\\src';
  await cdp.send('DOM.setFileInputFiles', { files: [dir], nodeId: q2.nodeId });
  await sleep(400);
  console.log('目录input + 目录路径 →', await cdp.eval('document.getElementById("g").files.length'));

  // 测试4：webkitdirectory + 文件列表
  const fl = ['C:\\Windows\\win.ini', 'C:\\Windows\\system.ini'];
  await cdp.send('DOM.setFileInputFiles', { files: fl, nodeId: q2.nodeId });
  await sleep(400);
  console.log('目录input + 文件列表 →', await cdp.eval('document.getElementById("g").files.length'));

  await bsend('Target.closeTarget', { targetId });
  process.exit(0);
})().catch(e => { console.log('ERR', e.message); process.exit(1); });
