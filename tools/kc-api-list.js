#!/usr/bin/env node
// 抓项目列表接口，拿到每个项目的 id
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
  const list = await get('/json/list');
  const t = list.find(x => x.type === 'page' && (x.url || '').includes('edu.weixin.qq.com'));
  const cdp = new CDP(t.webSocketDebuggerUrl);
  await cdp.ready;
  await cdp.send('Page.enable'); await cdp.send('Network.enable'); await cdp.send('Runtime.enable');

  await cdp.send('Page.reload', {});
  await sleep(7000);

  const xhrs = cdp.events.filter(e => e.method === 'Network.responseReceived')
    .map(e => ({ id: e.params.requestId, url: e.params.response.url, type: e.params.type, mime: e.params.response.mimeType }))
    .filter(o => /edu\.weixin\.qq\.com\/api/.test(o.url));
  console.log('接口请求:', JSON.stringify(xhrs.map(o => o.url), null, 1).slice(0, 1200));

  for (const o of xhrs) {
    if (!/project/i.test(o.url)) continue;
    try {
      const r = await cdp.send('Network.getResponseBody', { requestId: o.id });
      let body = r.body;
      if (r.base64Encoded) body = Buffer.from(body, 'base64').toString('utf8');
      if (body.length < 3000) console.log('\n==', o.url, '\n', body.slice(0, 1500));
      else console.log('\n==', o.url, '\n(长)', body.slice(0, 800));
    } catch (e) { console.log('取 body 失败', o.url, e.message); }
  }
  process.exit(0);
})().catch(e => { console.log('ERR', e.message); process.exit(1); });
