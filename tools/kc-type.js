#!/usr/bin/env node
/**
 * 往当前焦点处输入文字（模拟器里的输入框也能进）。
 *   node tools/kc-type.js "886613"
 * 可选：先点一下坐标再输入
 *   node tools/kc-type.js --click 180 377 "886613"
 */
const http = require('http');
const HOST = '127.0.0.1', PORT = 9222;
const sleep = ms => new Promise(r => setTimeout(r, ms));

const get = p => new Promise((res, rej) => {
  http.get({ host: HOST, port: PORT, path: p }, r => {
    let b = ''; r.on('data', c => b += c); r.on('end', () => { try { res(JSON.parse(b)); } catch { res(b); } });
  }).on('error', rej);
});

class CDP {
  constructor(url) {
    this.ws = new WebSocket(url); this.id = 0; this.pending = new Map();
    this.ready = new Promise((res, rej) => { this.ws.onopen = res; this.ws.onerror = () => rej(new Error('ws error')); });
    this.ws.onmessage = ev => {
      const m = JSON.parse(ev.data);
      if (m.id && this.pending.has(m.id)) {
        const { resolve, reject } = this.pending.get(m.id); this.pending.delete(m.id);
        m.error ? reject(new Error(JSON.stringify(m.error))) : resolve(m.result);
      }
    };
  }
  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
      setTimeout(() => { if (this.pending.has(id)) { this.pending.delete(id); reject(new Error('timeout ' + method)); } }, 15000);
    });
  }
  async click(x, y) {
    await this.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
    await sleep(60);
    await this.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
  }
}

(async () => {
  const args = process.argv.slice(2);
  let cx = null, cy = null;
  if (args[0] === '--click') { cx = Number(args[1]); cy = Number(args[2]); args.splice(0, 3); }
  const text = args.join(' ');
  const list = await get('/json/list');
  const page = list.find(t => t.type === 'page' && (t.url || '').includes('edu.weixin.qq.com'));
  if (!page) throw new Error('找不到平台页面');
  const cdp = new CDP(page.webSocketDebuggerUrl);
  await cdp.ready;
  await cdp.send('Page.bringToFront').catch(() => {});
  if (cx !== null) { await cdp.click(cx, cy); await sleep(500); }
  await cdp.send('Input.insertText', { text });
  console.log('typed ' + text.length + ' chars');
  process.exit(0);
})().catch(e => { console.error('ERR ' + e.message); process.exit(1); });
