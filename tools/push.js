#!/usr/bin/env node
/**
 * 把本地 src/ 写进小程序教育平台 web IDE（CDP 驱动）。
 *   node push.js --only app.json        # 只推某个文件（名字匹配 basename 或完整相对路径）
 *   node push.js                        # 全推
 * 前提：Edge 以 --remote-debugging-port=9222 启动，已登录，停在项目编辑器代码视图。
 */
const fs = require('fs');
const path = require('path');
const http = require('http');

const HOST = '127.0.0.1', PORT = 9222;
const SRC = path.resolve(__dirname, '..', 'src');
const ARGS = process.argv.slice(2);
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
      setTimeout(() => { if (this.pending.has(id)) { this.pending.delete(id); reject(new Error('timeout ' + method)); } }, 20000);
    });
  }
  async js(expr) {
    const r = await this.send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true, userGesture: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || 'js error');
    return r.result.value;
  }
  async click(x, y, button = 'left') {
    await this.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button, clickCount: 1 });
    await this.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button, clickCount: 1 });
  }
  async combo(key, ctrl = true) {
    const vk = key.toUpperCase().charCodeAt(0), mod = ctrl ? 2 : 0;
    const base = { modifiers: mod, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, key, code: 'Key' + key.toUpperCase() };
    await this.send('Input.dispatchKeyEvent', Object.assign({ type: 'keyDown' }, base));
    await this.send('Input.dispatchKeyEvent', Object.assign({ type: 'keyUp' }, base));
  }
  // 带 commands 的按键才会真正执行编辑命令（selectAll / paste / undo）。
  // 光发 Ctrl+V 的 keyDown，Monaco 收不到 paste —— 剪贴板写成功、日志打 done，
  // 但编辑器里一个字都没变，只能靠事后导出代码才发现。
  async editCmd(key, command) {
    const vk = key.toUpperCase().charCodeAt(0);
    const base = { modifiers: 2, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, key, code: 'Key' + key.toUpperCase(), commands: [command] };
    await this.send('Input.dispatchKeyEvent', Object.assign({ type: 'keyDown' }, base));
    await this.send('Input.dispatchKeyEvent', Object.assign({ type: 'keyUp' }, base));
  }
  async plainKey(key, vk) {
    const base = { key, code: key, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk };
    await this.send('Input.dispatchKeyEvent', Object.assign({ type: 'keyDown' }, base));
    await this.send('Input.dispatchKeyEvent', Object.assign({ type: 'keyUp' }, base));
  }
  insertText(text) { return this.send('Input.insertText', { text }); }
}

const H = `
window.__q = {
  rect(el){ const r = el.getBoundingClientRect(); return { x: Math.round(r.x+r.width/2), y: Math.round(r.y+r.height/2), w: Math.round(r.width), h: Math.round(r.height), top: Math.round(r.y), bottom: Math.round(r.y+r.height) }; },
  matchRow(name){
    const c = document.querySelector('.file-tree-container');
    if (!c) return null;
    const find = () => {
      const cands = [...c.querySelectorAll('div')]
        .filter(e => ((e.innerText || '').trim().split(String.fromCharCode(10))[0] || '').trim() === name);
      if (!cands.length) return null;
      cands.sort((a, b) => (a.innerText || '').length - (b.innerText || '').length);
      return cands[0];
    };
    let el = find();
    if (el) return el;
    const orig = c.scrollTop;
    const spots = [0, c.scrollHeight * 0.35, c.scrollHeight * 0.7, c.scrollHeight];
    for (const top of spots) {
      c.scrollTop = top;
      el = find();
      if (el) return el;
    }
    c.scrollTop = orig;
    return null;
  },
  treeRow(name){
    const el = this.matchRow(name);
    if (!el) return null;
    el.scrollIntoView({ block: 'center' });
    return this.rect(el);
  },
  folderState(name){
    const row = this.matchRow(name);
    if (!row) return null;
    row.scrollIntoView({ block: 'center' });
    const arrow = row.querySelector('.arrow-span');
    const ar = arrow ? arrow.getBoundingClientRect() : row.getBoundingClientRect();
    const rr = row.getBoundingClientRect();
    return {
      x: Math.round(ar.x + (ar.width || 16) / 2),
      y: Math.round(ar.y + (ar.height || rr.height) / 2),
      rowX: Math.round(rr.x + rr.width / 2),
      rowY: Math.round(rr.y + rr.height / 2),
      open: arrow ? arrow.getAttribute('data-open') === 'true' : false
    };
  },
  treeBottom(){
    const c = document.querySelector('.file-tree-container');
    const cr = c.getBoundingClientRect();
    const rows = [...c.querySelectorAll('div')].map(e => e.getBoundingClientRect()).filter(r => r.height > 0 && r.height < 40);
    const maxBottom = rows.length ? Math.max(...rows.map(r => r.bottom)) : cr.top + 40;
    let y = Math.min(maxBottom + 30, cr.bottom - 30);
    if (y <= maxBottom + 6 && c.scrollHeight > c.clientHeight) {
      c.scrollTop = c.scrollHeight;
      const rows2 = [...c.querySelectorAll('div')].map(e => e.getBoundingClientRect()).filter(r => r.height > 0 && r.height < 40);
      const mb2 = rows2.length ? Math.max(...rows2.map(r => r.bottom)) : cr.top + 40;
      y = Math.min(mb2 + 30, cr.bottom - 30);
    }
    return { x: Math.round(cr.x + 90), y: Math.round(y) };
  },
  menu(t){
    const els = [...document.querySelectorAll('div,li,span')].filter(e => (e.innerText||'').trim() === t);
    const el = els.find(e => { const r = e.getBoundingClientRect(); return r.width > 40 && r.width < 320 && r.height < 60 && r.height > 10; });
    return el ? this.rect(el) : null;
  },
  focusModal(){
    const i = document.querySelector('.common-dialog-container input');
    if (!i) return false;
    i.focus(); i.select(); return true;
  },
  okBtn(){
    const els = [...document.querySelectorAll('.common-dialog-container div,.common-dialog-container button,.common-dialog-container span')]
      .filter(e => (e.innerText || '').trim() === '确定');
    const el = els[els.length - 1];
    return el ? this.rect(el) : null;
  },
  hasDialog(){ return !!document.querySelector('.common-dialog-overlay'); },
  dialogBtn(){
    const box = document.querySelector('.common-dialog-container');
    if (!box) return null;
    const all = [...box.querySelectorAll('div,button,span')].filter(e => ['取消', '确定', '知道了', '好的'].includes((e.innerText || '').trim()));
    if (!all.length) return null;
    const cancel = all.find(e => (e.innerText || '').trim() === '取消');
    const el = cancel || all[all.length - 1];
    const r = el.getBoundingClientRect();
    return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2), label: (el.innerText || '').trim() };
  },
  editor(){
    const e = document.querySelector('.monaco-editor');
    return e ? this.rect(e) : null;
  },
  lines(){
    const e = document.querySelector('.monaco-editor');
    if (!e) return [];
    return [...e.querySelectorAll('.view-line')].map(l => l.innerText);
  }
};
'ok'
`;

let cdp;
async function q(expr) { return JSON.parse(await cdp.js(`JSON.stringify(__q.${expr})`)); }

async function ensureFolderOpen(name) {
  const jsClick = target => cdp.js(`(()=>{const c=document.querySelector('.file-tree-container'); if(!c) return 'no-tree';
    const rows=[...c.querySelectorAll('div')].filter(e=>((e.innerText||'').trim().split(String.fromCharCode(10))[0]||'').trim()===${JSON.stringify(name)});
    if(!rows.length) return 'no-row';
    rows.sort((a,b)=>(a.innerText||'').length-(b.innerText||'').length);
    const row=rows[0];
    const el = ${JSON.stringify(target)} === 'arrow' ? row.querySelector('.arrow-span') : row;
    if(!el) return 'no-arrow';
    el.dispatchEvent(new MouseEvent('click', {bubbles:true, cancelable:true, view:window}));
    return 'clicked';
  })()`);

  for (let i = 0; i < 4; i++) {
    const st = await q(`folderState(${JSON.stringify(name)})`);
    if (!st) return false;
    if (st.open) return true;
    await jsClick(i % 2 === 0 ? 'arrow' : 'row');
    await sleep(1000);
  }
  const st = await q(`folderState(${JSON.stringify(name)})`);
  return !!(st && st.open);
}

async function createItem(parentName, name, isDir) {
  const base = path.basename(name);
  const parentRowName = parentName ? path.basename(parentName) : null;
  if (await cdp.js('__q.hasDialog()')) {
    const b = await q('dialogBtn()');
    if (b) { await cdp.click(b.x, b.y); await sleep(700); }
  }
  if (parentRowName) await ensureFolderOpen(parentRowName);
  const existing = await q(`treeRow(${JSON.stringify(base)})`);
  if (existing && isDir) { console.log('  = dir 已存在 ' + name); return; }
  if (existing && !isDir) { console.log('  ~ file 已存在，直接打开 ' + name); return; }

  // 开跑前先清掉可能残留的弹窗
  if (await cdp.js('__q.hasDialog()')) {
    const b = await q('dialogBtn()');
    if (b) { await cdp.click(b.x, b.y); await sleep(700); }
  }
  if (parentRowName) {
    const row = await q(`treeRow(${JSON.stringify(parentRowName)})`);
    if (!row) throw new Error('树里找不到节点 ' + parentRowName + '（' + parentName + '）');
    await sleep(600);
    await cdp.click(row.x, row.y, 'right');
  } else {
    const pt = await q('treeBottom()');
    await cdp.click(pt.x, pt.y, 'right');
  }
  await sleep(700);
  let item = await q(`menu(${JSON.stringify(isDir ? '新建文件夹' : '新建文件')})`);
  if (!item) {
    // 菜单没出来，重试一次右键
    if (parentRowName) {
      const row2 = await q(`treeRow(${JSON.stringify(parentRowName)})`);
      if (row2) await cdp.click(row2.x, row2.y, 'right');
    } else {
      const pt2 = await q('treeBottom()');
      await cdp.click(pt2.x, pt2.y, 'right');
    }
    await sleep(900);
    item = await q(`menu(${JSON.stringify(isDir ? '新建文件夹' : '新建文件')})`);
  }
  if (!item) {
    const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(__dirname, 'debug-menu-fail.png'), Buffer.from(shot.data, 'base64'));
    throw new Error('右键菜单没出现: ' + (isDir ? '新建文件夹' : '新建文件') + '（截图 debug-menu-fail.png）');
  }
  await cdp.click(item.x, item.y);
  await sleep(1200);

  let focused = await cdp.js('__q.focusModal()');
  if (!focused) {
    await cdp.click(item.x, item.y);
    await sleep(1200);
    focused = await cdp.js('__q.focusModal()');
  }
  if (!focused) throw new Error('文件名弹窗没出现');
  await cdp.insertText(name);
  await sleep(300);
  const ok = await q('okBtn()');
  if (!ok) throw new Error('确定按钮没找到');
  await cdp.click(ok.x, ok.y);
  for (let i = 0; i < 10; i++) { await sleep(300); if (!(await cdp.js('__q.hasDialog()'))) break; }
  await sleep(700);
  console.log('  + ' + (isDir ? 'dir ' : 'file') + ' ' + (parentName ? parentName + '/' : '') + name);
}

async function expandPath(dirPath) {
  if (!dirPath) return;
  const segs = dirPath.split('/').filter(Boolean);
  for (const s of segs) await ensureFolderOpen(s);
}

async function openFile(basename, parentDir) {
  // 已经开着就别再去点文件树（双击偶尔打不开，白白报「打不开文件」）
  const cur0 = await currentPath();
  if (cur0 && cur0.endsWith(basename)) return;
  let ok = false;
  let last = '';
  for (let i = 0; i < 3; i++) {
    // 先直接找这一行：ensureFolderOpen 靠箭头的 data-open 判断展开状态，
    // 平台不给这个属性时它会把「已经展开」的目录再点一下 = 折叠回去，于是永远打不开。
    let row = await q(`treeRow(${JSON.stringify(basename)})`);
    if (!row && parentDir) {
      await expandPath(parentDir);
      row = await q(`treeRow(${JSON.stringify(basename)})`);
    }
    if (row) {
      await sleep(250);
      await cdp.click(row.x, row.y);            // 第一次点：选中
      await sleep(180);
      await cdp.click(row.x, row.y);            // 第二次点：打开
    }
    await sleep(1200);
    last = await currentPath();
    if (last && last.endsWith(basename)) { ok = true; break; }
  }
  if (!ok) throw new Error('打不开文件 ' + basename + '（最后一次路径 ' + last + '）');
  await sleep(300);
}

async function currentPath() {
  const t = await cdp.js("(()=>{const e=[...document.querySelectorAll('div,span')].find(x=>/^页面路径：/.test((x.innerText||'').trim())); return e ? e.innerText.trim() : ''})()");
  if (!t) return '';
  const first = t.split(String.fromCharCode(10))[0].trim();
  return first.replace(/^页面路径：/, '').trim();
}

// 页面里没有全局 monaco（typeof monaco === 'undefined'），只能读可见行做校验。
// 校验前先 Ctrl+Home 把视图滚到文首，否则首行不在可见区会误判成失败。
async function readTopLines() {
  return cdp.js("(()=>{const e=document.querySelector('.monaco-editor');return e?[...e.querySelectorAll('.view-line')].map(function(l){return l.innerText}).join(String.fromCharCode(10)):''})()");
}

// 查找框开着的时候，Ctrl+A / Ctrl+V 全都作用在查找框上，编辑器内容纹丝不动
// （表现就是「重写 xxx」打了、校验失败）。所以写之前必须先把它关掉。
async function closeFindWidget() {
  const visible = () => cdp.js(`(()=>{const w=document.querySelector('.monaco-find-widget');if(!w)return false;const cs=getComputedStyle(w);return cs.display!=='none'&&w.offsetHeight>0})()`);
  if (!(await visible())) return;
  await cdp.js(`(()=>{const w=document.querySelector('.monaco-find-widget');if(!w)return 'none';
    const btn=w.querySelector('.codicon-widget-close')||w.querySelector('[aria-label="Close"]')||w.querySelector('.codicon-close');
    if(!btn)return 'no-btn';
    btn.dispatchEvent(new MouseEvent('click',{bubbles:true,cancelable:true,view:window}));return 'clicked'})()`);
  await sleep(500);
  if (await visible()) {
    await cdp.plainKey('Escape', 27);
    await sleep(400);
  }
  if (await visible()) throw new Error('查找框关不掉，先手动按一下 Esc');
}

// Monaco 是虚拟滚动：.view-line 只渲染可见区，粘贴后视图常常还没重绘（读回来是 0 行）。
// 所以读不到就多点几次、滚一滚再读，别急着判失败。
async function readVisible() {
  for (let i = 0; i < 4; i++) {
    const lines = await cdp.js("(()=>{const e=document.querySelector('.monaco-editor');return e?[...e.querySelectorAll('.view-line')].map(function(l){return (l.innerText||'').trim()}).filter(Boolean):[]})()");
    if (lines.length) return lines;
    await sleep(500);
  }
  return [];
}

async function writeEditor(content) {
  const ed = await q('editor()');
  if (!ed) throw new Error('编辑器不可见');
  if (!content.trim()) throw new Error('空内容，拒绝覆盖平台文件');

  const focusEditor = async () => {
    // 真实点击拿焦点：只调 textarea.focus() 时 Monaco 未必进入编辑态，粘贴/注入会静默落空
    await cdp.click(ed.x, ed.top + 80);
    await sleep(350);
  };

  // 唯一通道：剪贴板 + Ctrl+A（Monaco 自己处理）+ 带 commands 的 paste。
  // 光发 Ctrl+V 的 keyDown，Monaco 收不到 paste —— 剪贴板写成功、日志打 done，内容一个字没变。
  // 整文件一次性粘贴（14KB）实测进不去，小文本可以 → 所以分块：第一块全选替换，其余块在文末追加。
  // Input.insertText 也试过：14KB 会把页面主线程卡死（连 Page.enable 都超时），不划算。
  // 读完就粘贴回去，别把剪贴板留在「编辑器里拷出来的内容」上
  const verifyClip = async () => {
    try {
      await focusEditor();
      await cdp.combo('a');
      await sleep(400);
      await cdp.js(`navigator.clipboard.writeText(${JSON.stringify('__KC_VERIFY_' + Date.now() + '_' + Math.random())})`);
      await cdp.editCmd('c', 'copy');
      await sleep(700);
      const got = await cdp.js("navigator.clipboard.readText().then(function(t){return t}).catch(function(e){return 'ERR:'+e.message})");
      if (typeof got !== 'string' || got.indexOf('ERR:') === 0) return false;
      const norm = s => s.replace(/\r\n/g, '\n');
      return norm(got) === norm(content);
    } catch (e) { return false; }
  };

  let via = '';
  // 分块大小与是否跳过回读校验无关：整文件一次性粘贴在 Monaco 里会静默落空。
  const CH = 3500;
  const chunks = [];
  for (let i = 0; i < content.length; i += CH) chunks.push(content.slice(i, i + CH));
  const writeClip = t => cdp.js(`navigator.clipboard.writeText(${JSON.stringify(t)}).then(function(){return 'ok'}).catch(function(e){return 'fail:'+e.message})`);

  for (let attempt = 1; attempt <= 2 && !via; attempt++) {
    await closeFindWidget();
    await focusEditor();
    await cdp.combo('a');
    await sleep(500);
    let clip = await writeClip(chunks[0]);
    if (clip !== 'ok') throw new Error('写剪贴板失败: ' + clip);
    await cdp.editCmd('v', 'paste');
    await sleep(2500);
    for (const c of chunks.slice(1)) {
      await cdp.editCmd('End', 'cursorBottom');
      await sleep(350);
      clip = await writeClip(c);
      if (clip !== 'ok') throw new Error('写剪贴板失败: ' + clip);
      await cdp.editCmd('v', 'paste');
      await sleep(2500);
    }
    await cdp.combo('s');            // 平台的保存快捷键：不带 commands，才能触发它自己的监听
    await sleep(2000);
    if (ARGS.includes('--export-check')) return null;
    if (await verifyClip()) via = '剪贴板回读';
  }

  // 不能把未验证的写入报告为成功；调用方会汇总失败并返回非零退出码。
  if (!via) {
    throw new Error('写入后无法验证内容，请导出代码核对');
  }
  return via;
}

async function main() {
  const onlyIdx = ARGS.indexOf('--only');
  if (onlyIdx >= 0 && (!ARGS[onlyIdx + 1] || ARGS[onlyIdx + 1].startsWith('--'))) {
    throw new Error('--only 后必须提供相对文件路径');
  }
  const only = onlyIdx >= 0 ? ARGS[onlyIdx + 1].split(',') : null;
  const contentOnly = ARGS.includes('--content-only');
  const m = JSON.parse(fs.readFileSync(path.join(__dirname, 'manifest.json'), 'utf8'));
  const pick = f => !only || only.includes(f.name) || only.includes(path.basename(f.name));
  if (only) {
    for (const name of only) {
      const matches = m.files.filter(f => f.type === 'file' && (f.name === name || path.basename(f.name) === name));
      const dirMatch = m.files.some(f => f.type === 'dir' && f.name === name);
      if (dirMatch) continue; // 显式点名的目录：只用于先建文件夹
      if (matches.length !== 1) throw new Error('文件选择必须唯一，请用完整相对路径：' + name);
    }
  }
  const selected = m.files.filter(f => f.type === 'file' && pick(f));
  if (!selected.length) throw new Error('没有选中文件');
  for (const f of selected) {
    const local = path.resolve(SRC, f.name);
    if (!local.startsWith(SRC + path.sep)) throw new Error('文件路径超出 src：' + f.name);
    if (!fs.existsSync(local)) throw new Error('本地缺文件：' + f.name);
  }
  if (ARGS.includes('--check-local')) {
    console.log('本地预检通过：' + selected.map(f => f.name).join(', '));
    return;
  }
  const list = await get('/json/list');
  const page = list.find(t => t.type === 'page' && t.url === 'https://edu.weixin.qq.com/editor/4759588622381809665');
  if (!page) throw new Error('找不到平台页面');
  cdp = new CDP(page.webSocketDebuggerUrl);
  await cdp.ready;
  await cdp.send('Emulation.setUserAgentOverride',{userAgent:'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36',platform:'Win32'});
  if (!await cdp.js(`document.querySelector('.title-text')?.textContent.trim()==='快传'`)) throw new Error('项目不匹配');
  // 页面必须在最前面：navigator.clipboard.writeText 在失焦的标签页里会一直挂着不返回，
  // 表现就是「重写 xxx」之后 timeout Runtime.evaluate。
  await cdp.send('Page.bringToFront').catch(() => {});
  // 窗口被其他程序挡住时 document 会失焦，clipboard.writeText 直接抛
  // "Document is not focused"；焦点模拟让编辑器在后台也能正常收粘贴。
  await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => {});
  await cdp.send('Runtime.enable');
  await cdp.js(`if(!document.querySelector('.file-tree-container')?.offsetWidth) document.querySelector('.editor-header-icon')?.click()`);
  await sleep(900);
  await cdp.js(H);

  if (contentOnly) {
    for (const f of m.files.filter(f => f.type === 'file' && pick(f))) {
      const local = path.join(SRC, f.name);
      if (!fs.existsSync(local)) { console.log('  ! 本地缺文件 ' + f.name); continue; }
      const content = fs.readFileSync(local, 'utf8');
      console.log('重写 ' + f.name + ' (' + content.length + ' 字符)');
      await openFile(path.basename(f.name), f.name.indexOf('/') > 0 ? f.name.slice(0, f.name.lastIndexOf('/')) : '');
      const showed = await currentPath();
      if (!showed || !showed.endsWith(f.name)) throw new Error('打开的文件不对：期望 ' + f.name + '，实际 ' + showed);
      await writeEditor(content).then(v => console.log(v ? '  ✓ 已写入并校验（' + v + '）' : '已请求保存，待导出核验'));
    }
    console.log('done (content-only)');
    process.exit(0);
  }

  for (const f of m.files.filter(f => f.type === 'dir' && pick(f))) {
    await createItem(f.parent || null, path.basename(f.name), true);
  }
  const fails = [];
  for (const f of m.files.filter(f => f.type === 'file' && pick(f))) {
    const local = path.join(SRC, f.name);
    if (!fs.existsSync(local)) { console.log('  ! 本地缺文件 ' + f.name); continue; }
    const content = fs.readFileSync(local, 'utf8');
    console.log('推送 ' + f.name + ' (' + content.length + ' 字符)');
    try {
      if (f.parent !== 'open') {
        await createItem(f.parent, path.basename(f.name), false);
      }
      // 关键：无论新建还是已存在，都显式打开这个文件，再核对底部路径，避免写错文件
      await openFile(path.basename(f.name), f.name.indexOf('/') > 0 ? f.name.slice(0, f.name.lastIndexOf('/')) : '');
      const showed = await currentPath();
      if (!showed || !showed.endsWith(f.name)) {
        throw new Error('打开的文件不对：期望 ' + f.name + '，实际 ' + showed);
      }
      await writeEditor(content).then(v => console.log('  ✓ 已写入并校验（' + v + '）'));
    } catch (e) {
      // 单个文件失败不再中断整批，最后统一汇报重跑
      console.log('  ✗ ' + f.name + ' 失败：' + e.message);
      fails.push(f.name);
    }
  }
  console.log(fails.length ? 'done (失败 ' + fails.length + '): ' + fails.join(',') : 'done (全部成功)');
  process.exit(fails.length ? 2 : 0);
}
main().catch(e => { console.error('ERR ' + e.message); process.exit(1); });

