#!/usr/bin/env node
// 用 CDP 直接把本地 src/ 写进教育平台 web IDE。
// 不依赖窗口焦点、不依赖鼠标坐标 —— 走 Monaco 的 textarea + Input.insertText。
//
//   node push-cdp.js --only pages/index/index.js
//   node push-cdp.js app.wxss
//   node push-cdp.js                 # 推整棵 src/（跳过 tools/node_modules 等）
//
// 前提：Edge 以 --remote-debugging-port=9222 启动，且已登录、停在编辑器页面。
const fs = require('fs');
const path = require('path');
const http = require('http');

const HOST = '127.0.0.1', PORT = 9222;
const SRC = path.resolve(__dirname, '..', 'src');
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
      setTimeout(() => { if (this.pending.has(id)) { this.pending.delete(id); reject(new Error('timeout ' + method)); } }, 25000);
    });
  }
  async js(expr) {
    const r = await this.send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true, userGesture: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || 'js error');
    return r.result.value;
  }
  async click(x, y) {
    await this.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
    await this.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
  }
  async dblclick(x, y) {
    await this.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
    await this.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
    await this.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 2 });
    await this.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 2 });
  }
  async key(k, mods = 0) {
    const vk = k.toUpperCase().charCodeAt(0);
    const base = { modifiers: mods, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, key: k, code: 'Key' + k.toUpperCase() };
    await this.send('Input.dispatchKeyEvent', Object.assign({ type: 'keyDown' }, base));
    await this.send('Input.dispatchKeyEvent', Object.assign({ type: 'keyUp' }, base));
  }
  insertText(text) { return this.send('Input.insertText', { text }); }
}

// 页面内工具
const H = `window.__kc = {
  // 找到某名字的行（file-tree 里第一段文本等于 name）
  rows(name) {
    const c = document.querySelector('.file-tree-container') || document.body;
    const all = [...c.querySelectorAll('div,li')];
    return all.filter(e => {
      const t = (e.innerText || '').trim().split(String.fromCharCode(10))[0].trim();
      return t === name;
    }).sort((a, b) => (a.innerText || '').length - (b.innerText || '').length);
  },
  rect(el) {
    const r = el.getBoundingClientRect();
    return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2), w: Math.round(r.width), h: Math.round(r.height) };
  },
  arrowOf(row) {
    return row.querySelector('[class*=arrow]') || row.querySelector('svg') || row.firstElementChild;
  },
  expanded(row) {
    const a = this.arrowOf(row);
    if (!a) return false;
    const cls = String(a.className || '');
    return /open/i.test(cls) || a.getAttribute('data-open') === 'true';
  },
  // 当前打开的文件路径（底部状态栏）
  curPath() {
    const els = [...document.querySelectorAll('div,span')];
    const e = els.find(x => /^页面路径：/.test((x.innerText || '').trim()));
    if (!e) return '';
    return e.innerText.trim().split(String.fromCharCode(10))[0].replace(/^页面路径：/, '').trim();
  },
  // 找 Monaco 的隐藏 textarea 并聚焦
  focusEditor() {
    const ta = document.querySelector('.monaco-editor textarea.inputarea') || document.querySelector('.monaco-editor textarea');
    if (!ta) return false;
    ta.focus();
    return document.activeElement === ta;
  },
  // 编辑器里实际内容的前 200 字（用来核对写没写进去）
  head() {
    const lines = [...document.querySelectorAll('.monaco-editor .view-line')];
    return lines.slice(0, 3).map(l => l.innerText).join(String.fromCharCode(10)).slice(0, 200);
  }
};
'ok'`;

let cdp;
async function q(expr) { return JSON.parse(await cdp.js(`JSON.stringify(__kc.${expr})`)); }

async function findRow(name) {
  const r = await q(`rows(${JSON.stringify(name)}).map(e => __kc.rect(e))`);
  return r.length ? r[0] : null;
}

// 这个编辑器的文件树不认 CDP 的 Input.dispatchMouseEvent（点了没反应），
// 但认页面内派发的 MouseEvent。所以点树一律走 DOM。
const CLICK_FN = `window.__kcClick = function(name, withDbl){
  var c = document.querySelector('.file-tree-container');
  if (!c) return 'no tree';
  var all = [].slice.call(c.querySelectorAll('div'));
  var cands = all.filter(function(e){
    var t = (e.innerText || '').trim().split(String.fromCharCode(10))[0].trim();
    return t === name && e.children.length <= 3;
  }).sort(function(a, b){ return (a.innerText || '').length - (b.innerText || '').length; });
  if (!cands.length) return 'no row';
  var row = cands[0];
  var r = row.getBoundingClientRect();
  var x = r.x + 10, y = r.y + r.height / 2;
  var o = { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 };
  ['mousedown', 'mouseup', 'click'].forEach(function(t){ row.dispatchEvent(new MouseEvent(t, o)); });
  if (withDbl) {
    ['mousedown', 'mouseup', 'click', 'dblclick'].forEach(function(t){ row.dispatchEvent(new MouseEvent(t, o)); });
  }
  return 'ok';
};
'ok'`;

async function clickName(name, withDbl) {
  const r = await cdp.js(`__kcClick(${JSON.stringify(name)}, ${withDbl ? 'true' : 'false'})`);
  await sleep(700);
  return r === 'ok';
}

async function openFile(relPath) {
  const segs = relPath.split('/');
  const base = segs.pop();

  const tryOpen = async (withDbl) => {
    await clickName(base, withDbl);
    for (let i = 0; i < 10; i++) {
      await sleep(250);
      const cur = await cdp.js('__kc.curPath()');
      if (cur && cur.replace(/\\/g, '/').endsWith(relPath)) return true;
    }
    return false;
  };

  // 1. 文件行已经可见
  if (await tryOpen(false)) return true;
  if (await tryOpen(true)) return true;

  // 2. 逐层展开文件夹
  for (const s of segs) {
    await clickName(s, false);
    await sleep(400);
    if (await tryOpen(false)) return true;
    if (await tryOpen(true)) return true;
  }

  const cur = await cdp.js('__kc.curPath()');
  throw new Error('打开的不是 ' + relPath + '，当前是 ' + cur);
}

async function writeFile(content) {
  const ok = await cdp.js('__kc.focusEditor()');
  if (!ok) throw new Error('聚焦编辑器失败');
  await sleep(150);
  await cdp.key('a', 2);          // ctrl+a
  await sleep(200);
  // 用 insertText 代替剪贴板：不碰系统剪贴板，也没焦点问题
  await cdp.insertText(content);
  await sleep(500);
  await cdp.key('s', 2);          // ctrl+s
  await sleep(600);
}

function walk(dir, acc = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name.startsWith('.')) continue;
    if (e.name === 'node_modules') continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, acc);
    else acc.push(path.relative(SRC, p).replace(/\\/g, '/'));
  }
  return acc;
}

async function main() {
  const list = await get('/json/list');
  // 必须挑编辑器那个标签页。平台上还开着「我的项目」「首页」等标签，
  // 只按域名匹配会连错页面（编辑器里才有 file-tree-container）。
  const pages = list.filter(t => t.type === 'page' && (t.url || '').includes('edu.weixin.qq.com'));
  const page = pages.find(t => t.url.includes('/editor/')) || pages[0];
  if (!page) throw new Error('CDP 里找不到 edu.weixin.qq.com 页面');
  if (!page.url.includes('/editor/')) throw new Error('当前标签不是编辑器，是 ' + page.url + '，请先打开项目编辑器');
  cdp = new CDP(page.webSocketDebuggerUrl);
  await cdp.ready;
  await cdp.send('Runtime.enable');
  await cdp.js(H);
  await cdp.js(CLICK_FN);

  const title = await cdp.js('document.title');
  console.log('页面: ' + page.url + '  (' + title + ')');

  let targets = process.argv.slice(2).filter(a => !a.startsWith('--'));
  if (!targets.length) targets = walk(SRC);
  else {
    // 容错：只给 basename 时从全量里匹配
    const all = walk(SRC);
    targets = targets.map(t => {
      if (all.includes(t)) return t;
      const hit = all.filter(f => f.endsWith('/' + t) || path.basename(f) === t);
      if (hit.length === 1) return hit[0];
      if (!hit.length) throw new Error('本地没有这个文件: ' + t);
      throw new Error('匹配到多个: ' + hit.join(', '));
    });
  }

  let ok = 0, fail = 0;
  for (const rel of targets) {
    const local = path.join(SRC, rel);
    if (!fs.existsSync(local)) { console.log('  ! 本地缺 ' + rel); fail++; continue; }
    const content = fs.readFileSync(local, 'utf8');
    try {
      console.log('→ ' + rel + '  (' + content.length + ' 字符)');
      await openFile(rel);
      await writeFile(content);
      ok++;
    } catch (e) {
      console.log('  ✗ ' + e.message);
      fail++;
    }
  }
  console.log(`完成: ${ok} 成功, ${fail} 失败`);
  process.exit(fail ? 1 : 0);
}
main().catch(e => { console.error('ERR ' + e.message); process.exit(1); });
