#!/usr/bin/env node
/**
 * 发按键（清理输入框之类）。用法：
 *   node tools/kc-key.js Backspace 12
 *   node tools/kc-key.js Escape 1
 */
const http = require('http');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const get = p => new Promise((res, rej) => {
  http.get({ host: '127.0.0.1', port: 9222, path: p }, r => {
    let b = ''; r.on('data', c => b += c); r.on('end', () => { try { res(JSON.parse(b)); } catch { res(b); } });
  }).on('error', rej);
});

const VK = { Backspace: 8, Delete: 46, Escape: 27, Enter: 13, Tab: 9 };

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
}

(async () => {
  const [key = 'Backspace', times = '1'] = process.argv.slice(2);
  const vk = VK[key] || 8;
  const n = Number(times) || 1;
  const list = await get('/json/list');
  const page = list.find(t => t.type === 'page' && (t.url || '').includes('edu.weixin.qq.com'));
  const cdp = new CDP(page.webSocketDebuggerUrl);
  await cdp.ready;
  await cdp.send('Page.bringToFront').catch(() => {});
  for (let i = 0; i < n; i++) {
    const base = { key, code: key, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk };
    await cdp.send('Input.dispatchKeyEvent', Object.assign({ type: 'keyDown' }, base));
    await cdp.send('Input.dispatchKeyEvent', Object.assign({ type: 'keyUp' }, base));
    await sleep(40);
  }
  console.log('sent ' + key + ' x' + n);
  process.exit(0);
})().catch(e => { console.error('ERR ' + e.message); process.exit(1); });
