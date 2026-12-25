#!/usr/bin/env node
// 拦截文件选择框 → 用平台自己触发的 backendNodeId 塞文件，绕开 nodeId 失效问题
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
      setTimeout(() => { if (this.pending.has(id)) { this.pending.delete(id); reject(new Error('timeout ' + method)); } }, 60000);
    });
  }
  async eval(expr) {
    const r = await this.send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true, userGesture: true });
    if (r.exceptionDetails) return { __error: r.exceptionDetails.exception?.description || 'exc' };
    return r.result.value;
  }
  waitEvent(method, ms = 8000) {
    return new Promise((resolve, reject) => {
      const t0 = Date.now();
      const iv = setInterval(() => {
        const i = this.events.findIndex(e => e.method === method);
        if (i >= 0) { const e = this.events.splice(i, 1)[0]; clearInterval(iv); resolve(e.params); }
        else if (Date.now() - t0 > ms) { clearInterval(iv); resolve(null); }
      }, 200);
    });
  }
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  const dir = process.argv[2] || path.resolve(__dirname, '..', 'src');
  const files = [];
  (function walk(d) {
    for (const n of fs.readdirSync(d)) {
      const p = path.join(d, n);
      if (fs.statSync(p).isDirectory()) walk(p);
      else if (!n.endsWith('.bak')) files.push(p);
    }
  })(dir);
  console.log('目录', dir, '文件数', files.length);

  const list = await get('/json/list');
  const t = list.find(x => x.type === 'page' && (x.url || '').includes('edu.weixin.qq.com'));
  const cdp = new CDP(t.webSocketDebuggerUrl);
  await cdp.ready;
  await cdp.send('Page.enable');
  await cdp.send('DOM.enable');
  await cdp.send('Runtime.enable').catch(() => {});
  await cdp.send('Network.enable').catch(() => {});

  await cdp.send('Page.setInterceptFileChooserDialog', { enabled: true });
  console.log('已开启文件框拦截');

  const r = await cdp.eval('(function(){var b=document.querySelector(".btn-import");if(!b)return "no-btn";b.click();return "clicked"})()');
  console.log('点导入:', r);

  const ev = await cdp.waitEvent('Page.fileChooserOpened', 8000);
  console.log('fileChooserOpened:', JSON.stringify(ev));
  if (!ev || !ev.backendNodeId) { console.log('没收到文件框事件'); process.exit(1); }

  // 先试目录，再试文件列表
  const tries = [[dir], files];
  for (const set of tries) {
    try {
      await cdp.send('DOM.setFileInputFiles', { files: set, backendNodeId: ev.backendNodeId });
      await sleep(500);
      const n = await cdp.eval('(function(){var f=document.querySelector("input[type=file]");return f&&f.files?f.files.length:-1})()');
      console.log('传', set.length, '项 → files.length =', n);
      if (n > 0) {
        console.log('样例:', await cdp.eval('JSON.stringify([].slice.call(document.querySelector("input[type=file]").files).slice(0,4).map(function(x){return x.webkitRelativePath||x.name}))'));
        break;
      }
    } catch (e) { console.log('失败:', e.message); }
  }

  await cdp.send('Page.setInterceptFileChooserDialog', { enabled: false }).catch(() => {});
  await sleep(6000);
  console.log(await cdp.eval('JSON.stringify({url:location.href,text:(document.body.innerText||"").replace(/\\s+/g," ").slice(0,700)})'));
  const reqs = cdp.events.filter(e => e.method === 'Network.requestWillBeSent').map(e => e.params.request.url).filter(u => /import|upload|project/.test(u)).slice(-8);
  console.log('相关请求:', JSON.stringify(reqs, null, 1));
  process.exit(0);
})().catch(e => { console.log('ERR', e.message); process.exit(1); });
