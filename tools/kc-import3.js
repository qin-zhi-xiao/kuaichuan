#!/usr/bin/env node
// 全新标签跑导入：新 target 的 DOM agent 是干净的，避免旧 target 的 nodeId 失效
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
        this.pending.delete(m.id); m.error ? reject(new Error(method0 + JSON.stringify(m.error))) : resolve(m.result);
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
let method0 = '';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36';

(async () => {
  const dir = process.argv[2] || path.resolve(__dirname, '..', 'src');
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
  const t = tl.find(x => x.id === targetId);
  const cdp = new CDP(t.webSocketDebuggerUrl);
  await cdp.ready;
  await cdp.send('Page.enable'); await cdp.send('DOM.enable'); await cdp.send('Runtime.enable'); await cdp.send('Network.enable');
  await cdp.send('Emulation.setUserAgentOverride', {
    userAgent: UA, acceptLanguage: 'zh-CN,zh;q=0.9', platform: 'Win32',
    userAgentMetadata: {
      brands: [{ brand: 'Chromium', version: '158' }, { brand: 'Google Chrome', version: '158' }],
      fullVersion: '158.0.0.0', platform: 'Windows', platformVersion: '15.0.0', architecture: 'x86', model: '', mobile: false, bitness: '64', wow64: false,
    },
  });
  await cdp.send('Page.navigate', { url: 'https://edu.weixin.qq.com/project/all' });
  await sleep(6000);
  console.log('页面:', await cdp.eval('JSON.stringify({url:location.href,inputs:document.querySelectorAll("input[type=file]").length})'));

  // 点导入
  const ok = await cdp.eval('(function(){var b=document.querySelector(".btn-import");if(!b)return "no-btn";b.click();return "clicked"})()');
  console.log('点导入:', ok);
  await sleep(1200);

  const doc = await cdp.send('DOM.getDocument', { depth: -1 });
  const q = await cdp.send('DOM.querySelectorAll', { nodeId: doc.root.nodeId, selector: 'input[type=file]' });
  const ids = q.nodeIds || [];
  console.log('file input nodeIds:', JSON.stringify(ids));
  if (!ids.length) process.exit(1);

  const target = ids[ids.length - 1];
  try {
    await cdp.send('DOM.setFileInputFiles', { files: [dir], nodeId: target });
  } catch (e) { console.log('注入异常:', e.message); }
  await sleep(800);
  console.log('files.length:', await cdp.eval('(function(){var a=[].slice.call(document.querySelectorAll("input[type=file]"));return a.map(function(f){return (f.files||[]).length})})()'));

  await sleep(6000);
  console.log('结果:', await cdp.eval('JSON.stringify({url:location.href,text:(document.body.innerText||"").replace(/\\s+/g," ").slice(0,600)})'));
  const reqs = cdp.events.filter(e => e.method === 'Network.requestWillBeSent').map(e => e.params.request.url).filter(u => /import|upload|template|project/.test(u)).slice(-10);
  console.log('请求:', JSON.stringify(reqs, null, 1));
  process.exit(0);
})().catch(e => { console.log('ERR', e.message); process.exit(1); });
