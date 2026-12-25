#!/usr/bin/env node
// 把 Edge 的 UA 伪装成 Chrome（平台会拦 Edg/），随后重新导航
const http = require('http');
const get = p => new Promise((res, rej) => {
  http.get({ host: '127.0.0.1', port: 9222, path: p }, r => {
    let b = ''; r.on('data', c => b += c);
    r.on('end', () => { try { res(JSON.parse(b)); } catch (e) { res(b); } });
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
      setTimeout(() => { if (this.pending.has(id)) { this.pending.delete(id); reject(new Error('timeout ' + method)); } }, 20000);
    });
  }
  async eval(expr) {
    const r = await this.send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) return { __error: r.exceptionDetails.exception?.description || 'exc' };
    return r.result.value;
  }
}

const sleep = ms => new Promise(r => setTimeout(r, ms));
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36';

(async () => {
  const url = process.argv[2] || 'https://edu.weixin.qq.com/project/all';
  const list = await get('/json/list');
  if (new URL(url).origin !== 'https://edu.weixin.qq.com') throw new Error('仅允许教育平台');
  const pages = list.filter(x => x.type === 'page');
  const t = pages.find(x => (x.url || '').startsWith('https://edu.weixin.qq.com/')) ||
    (pages.length === 1 && pages[0].url === 'about:blank' ? pages[0] : null);
  if (!t) { console.log('没找到平台页面'); process.exit(1); }
  const cdp = new CDP(t.webSocketDebuggerUrl);
  await cdp.ready;
  await cdp.send('Emulation.setUserAgentOverride', {
    userAgent: UA, acceptLanguage: 'zh-CN,zh;q=0.9', platform: 'Win32',
    userAgentMetadata: {
      brands: [{ brand: 'Chromium', version: '158' }, { brand: 'Google Chrome', version: '158' }, { brand: 'Not?A_Brand', version: '24' }],
      fullVersionList: [{ brand: 'Chromium', version: '158.0.0.0' }, { brand: 'Google Chrome', version: '158.0.0.0' }],
      fullVersion: '158.0.0.0', platform: 'Windows', platformVersion: '15.0.0', architecture: 'x86',
      model: '', mobile: false, bitness: '64', wow64: false,
    },
  });
  await cdp.send('Page.enable');
  await cdp.send('Page.navigate', { url });
  await sleep(5000);
  console.log('页面:', await cdp.eval(`({path:location.pathname, projects:document.body.innerText.includes('我的项目'),
    match:Array.from(document.querySelectorAll('.project-card')).filter(c=>c.innerText.split('\\n').some(s=>s.trim()==='快传')).length,
    login:document.body.innerText.includes('登录')})`));
  process.exit(0);
})().catch(e => { console.log('ERR', e.message); process.exit(1); });
