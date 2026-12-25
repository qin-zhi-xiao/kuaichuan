#!/usr/bin/env node
// 列出项目卡片（含 id/更新时间），并打开指定项目看文件树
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
}
const sleep = ms => new Promise(r => setTimeout(r, ms));
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36';

(async () => {
  const openIdx = process.argv[2] === undefined ? null : Number(process.argv[2]);
  const list = await get('/json/list');
  const t = list.find(x => x.type === 'page' && (x.url || '').includes('edu.weixin.qq.com'));
  const cdp = new CDP(t.webSocketDebuggerUrl);
  await cdp.ready;
  await cdp.send('Page.enable'); await cdp.send('Runtime.enable'); await cdp.send('Network.enable');
  await cdp.send('Emulation.setUserAgentOverride', { userAgent: UA, acceptLanguage: 'zh-CN,zh;q=0.9', platform: 'Win32' });

  await cdp.send('Page.navigate', { url: 'https://edu.weixin.qq.com/project/all' });
  await sleep(6000);

  const cards = await cdp.eval(`JSON.stringify([].slice.call(document.querySelectorAll('*')).filter(function(x){
    var t=(x.textContent||'');
    return /最后更新/.test(t) && x.children.length<=4 && x.getBoundingClientRect().width>150;
  }).map(function(x){
    var r=x.getBoundingClientRect();
    return {t:(x.textContent||'').replace(/\\s+/g,' ').trim().slice(0,60),x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2),w:Math.round(r.width),href:x.getAttribute('href')||''};
  }).slice(0,8))`);
  console.log('卡片:', cards);

  if (openIdx !== null) {
    const arr = JSON.parse(cards);
    const c = arr[openIdx];
    if (!c) { console.log('没有该索引'); process.exit(1); }
    console.log('打开:', c.t);
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: c.x, y: c.y, button: 'left', clickCount: 1 });
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: c.x, y: c.y, button: 'left', clickCount: 1 });
    await sleep(12000);
    console.log('URL:', await cdp.eval('location.href'));
    console.log('页面:', await cdp.eval('(document.body.innerText||"").replace(/\\s+/g," ").slice(0,900)'));
  }
  process.exit(0);
})().catch(e => { console.log('ERR', e.message); process.exit(1); });
