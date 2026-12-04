#!/usr/bin/env node
/**
 * 把本地某个文件的内容，粘贴进「已经打开」的那个编辑器标签。
 * 不负责打开文件 —— 打开这一步容易把文件树点乱，交给人工/视觉确认。
 *
 *   node tools/paste-current.js pages/agent/agent.wxss
 *
 * 做三件事：
 *   1) 校验当前标签的「页面路径」就是目标文件（不是就拒绝，防止把内容糊到别的文件上）
 *   2) 走剪贴板写入 + Ctrl+A/Ctrl+V（Input.insertText 会被 Monaco 自动缩进污染）
 *   3) Ctrl+S 保存，并用 monaco.editor.getModels() 回读长度做校验
 */
const fs = require('fs');
const path = require('path');
const http = require('http');

const HOST = '127.0.0.1', PORT = 9222;
const SRC = path.resolve(__dirname, '..', 'src');
const REL = (process.argv[2] || '').replace(/\\/g, '/');
const FILE = path.join(SRC, REL);
const sleep = ms => new Promise(r => setTimeout(r, ms));

if (!REL) { console.error('用法: node tools/paste-current.js <相对 src 的路径>'); process.exit(2); }
if (!fs.existsSync(FILE)) { console.error('本地文件不存在: ' + FILE); process.exit(2); }
const CONTENT = fs.readFileSync(FILE, 'utf8');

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
      setTimeout(() => { if (this.pending.has(id)) { this.pending.delete(id); reject(new Error('timeout ' + method)); } }, 20000);
    });
  }
  async js(expr) {
    const r = await this.send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true, userGesture: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || 'js error');
    return r.result.value;
  }
  async combo(key) {
    const vk = key.toUpperCase().charCodeAt(0);
    const base = { modifiers: 2, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, key, code: 'Key' + key.toUpperCase() };
    await this.send('Input.dispatchKeyEvent', Object.assign({ type: 'keyDown' }, base));
    await this.send('Input.dispatchKeyEvent', Object.assign({ type: 'keyUp' }, base));
  }
}

(async () => {
  const list = await get('/json/list');
  const t = (Array.isArray(list) ? list : []).find(x => /\/editor\//.test(x.url || ''));
  if (!t) { console.error('没找到编辑器标签（需要 start-debug-edge.ps1 开着的那个）'); process.exit(2); }

  const c = new CDP(t.webSocketDebuggerUrl);
  await c.ready;
  await c.send('Page.bringToFront');

  // 1) 当前标签是不是目标文件
  const cur = await c.js("(()=>{const e=[...document.querySelectorAll('div,span')].find(x=>/^\u9875\u9762\u8def\u5f84\uff1a/.test((x.innerText||'').trim())); if(!e) return ''; var t=e.innerText.replace('\u9875\u9762\u8def\u5f84\uff1a','').trim(); var nl=t.indexOf(String.fromCharCode(10)); return (nl>=0?t.slice(0,nl):t).trim()})()");
  if (cur !== REL) {
    console.error('当前标签是「' + cur + '」，不是「' + REL + '」——先把它打开再跑我');
    process.exit(3);
  }

  // 2) 写剪贴板（Chrome 允许：已通过 Browser.grantPermissions 授权）
  const b64 = Buffer.from(CONTENT, 'utf8').toString('base64');
  const wrote = await c.js(`(async()=>{try{await navigator.clipboard.writeText(new TextDecoder().decode(Uint8Array.from(atob('${b64}'),c=>c.charCodeAt(0))));return 'ok'}catch(e){return 'err:'+e.message}})()`);
  if (wrote !== 'ok') { console.error('写剪贴板失败: ' + wrote); process.exit(4); }

  // 3) 聚焦编辑器 → 全选 → 粘贴 → 保存
  await c.js(`(()=>{const ta=document.querySelector('.monaco-editor textarea.inputarea'); if(ta){ta.focus(); return 'focused'} return 'no textarea'})()`);
  await sleep(200);
  await c.combo('a'); await sleep(150);
  await c.combo('v'); await sleep(900);
  await c.combo('s'); await sleep(600);

  // 4) 回读长度校验
  const got = await c.js(`(()=>{try{const m=window.monaco&&monaco.editor&&monaco.editor.getModels?monaco.editor.getModels():null; if(!m||!m.length) return 'no-model'; const rel=${JSON.stringify(REL)}; let hit=m.find(x=>String(x.uri&&x.uri.path||'').endsWith('/'+rel))||m[0]; return hit.getValue().length}catch(e){return 'err:'+e.message}})()`);
  const want = CONTENT.replace(/\r\n/g, '\n').length;
  console.log('写入 ' + REL + '：本地 ' + want + ' 字符，编辑器回读 ' + got);
  if (got === 'no-model') { console.log('（编辑器没暴露 monaco 模型，跳过长度校验，请目视确认）'); process.exit(0); }
  process.exit(got === want ? 0 : 5);
})();
