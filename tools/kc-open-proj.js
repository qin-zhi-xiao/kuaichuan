#!/usr/bin/env node
// 点开「快传」项目，dump 编辑器里的文件树文本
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
      setTimeout(() => { if (this.pending.has(id)) { this.pending.delete(id); reject(new Error('timeout ' + method)); } }, 90000);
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
  const name = process.argv[2] || '快传';
  const list = await get('/json/list');
  const t = list.find(x => x.type === 'page' && (x.url || '').includes('edu.weixin.qq.com'));
  const cdp = new CDP(t.webSocketDebuggerUrl);
  await cdp.ready;
  await cdp.send('Page.enable'); await cdp.send('Runtime.enable'); await cdp.send('Network.enable');
  await cdp.send('Emulation.setUserAgentOverride', { userAgent: UA, acceptLanguage: 'zh-CN,zh;q=0.9', platform: 'Win32' });

  if (!(await t.url).includes('/project/all')) {
    await cdp.send('Page.navigate', { url: 'https://edu.weixin.qq.com/project/all' });
    await sleep(6000);
  }
  if (await cdp.eval('location.pathname') !== '/project/all') {
    await cdp.send('Page.navigate', { url: 'https://edu.weixin.qq.com/project/all' });
    await sleep(6500);
  }

  const pos = await cdp.eval(`(function(){
    var cards=[].slice.call(document.querySelectorAll('.project-card'));
    var hit=cards.filter(function(c){return (c.textContent||'').indexOf(${JSON.stringify(name)})>=0});
    if(!hit.length) return null;
    var r=hit[0].getBoundingClientRect();
    return JSON.stringify({x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)});
  })()`);
  console.log('卡片位置:', pos);
  if (!pos || pos === 'null') process.exit(1);
  const p = JSON.parse(pos);
  // React 只认真实鼠标事件
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x, y: p.y });
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: p.x, y: p.y, button: 'left', clickCount: 1 });
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: p.x, y: p.y, button: 'left', clickCount: 1 });
  console.log('已点击');
  await sleep(14000);
  console.log('URL:', await cdp.eval('location.href'));
  console.log('标题:', await cdp.eval('document.title'));
  console.log('页面文本:', await cdp.eval('(document.body.innerText||"").replace(/\\s+/g," ").slice(0,1200)'));
  process.exit(0);
})().catch(e => { console.log('ERR', e.message); process.exit(1); });
