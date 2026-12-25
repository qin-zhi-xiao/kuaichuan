#!/usr/bin/env node
/**
 * 从平台 web IDE 导出代码（点「导出代码」），把 zip 落到 chk/plat/export/。
 * 用于推送后的地面真相复核：解压后与本地 src/ 逐文件比对。
 *   node tools/kc-export.js
 */
const fs = require('fs');
const path = require('path');
const http = require('http');

const HOST = '127.0.0.1', PORT = 9222;
const OUT = path.resolve(__dirname, '..', 'chk', 'plat', 'sync-' + Date.now());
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
      setTimeout(() => { if (this.pending.has(id)) { this.pending.delete(id); reject(new Error('timeout ' + method)); } }, 30000);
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
}

async function main() {
  fs.mkdirSync(OUT, { recursive: true });

  const list = await get('/json/list');
  const editor = 'https://edu.weixin.qq.com/editor/4759588622381809665';
  const page = list.find(t => t.type === 'page' && t.url === editor) ||
    list.find(t => t.type === 'page' && t.url === 'https://edu.weixin.qq.com/upgrade');
  if (!page) throw new Error('找不到编辑器页面');
  const cdp = new CDP(page.webSocketDebuggerUrl);
  await cdp.ready;
  await cdp.send('Emulation.setUserAgentOverride', {userAgent:'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36',platform:'Win32'});
  if (page.url !== editor) await cdp.send('Page.navigate', {url:editor});
  for(let i=0;i<30;i++){
    await sleep(1000);
    if(await cdp.js(`location.href===${JSON.stringify(editor)} && document.body.innerText.includes('快传') && document.body.innerText.includes('导出')`)) break;
    if(i===29) throw new Error('编辑器项目或导出入口未确认');
  }
  console.log('已核实快传项目', editor);
  await cdp.send('Page.bringToFront').catch(() => {});
  await cdp.send('Runtime.enable');

  await cdp.send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: OUT }).catch(() => {});

  const btn = await cdp.js(`(()=>{
    const cands=[...document.querySelectorAll('div,button,span,a')].filter(function(e){
      const t=(e.innerText||'').trim(); return t==='导出代码'||t==='导出源码';
    });
    if(!cands.length) return JSON.stringify({ok:false});
    const el=cands[cands.length-1]; const r=el.getBoundingClientRect();
    return JSON.stringify({ok:true,label:(el.innerText||'').trim(),x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2),w:Math.round(r.width),h:Math.round(r.height)});
  })()`);
  const b = JSON.parse(btn);
  if (!b.ok) throw new Error('找不到「导出代码」按钮');
  console.log('点 ' + b.label + ' @ ' + b.x + ',' + b.y);
  await cdp.click(b.x, b.y);

  // 等 zip 落盘（浏览器可能先弹对话框，截个图便于排查）
  let zip = null;
  for (let i = 0; i < 40; i++) {
    await sleep(1000);
    const files = fs.readdirSync(OUT).filter(f => /\.(zip|tgz|tar)$/i.test(f) && fs.statSync(path.join(OUT, f)).size > 0);
    if (files.length) { zip = path.join(OUT, files[0]); break; }
  }
  if (!zip) {
    const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(OUT, 'export-fail.png'), Buffer.from(shot.data, 'base64'));
    const txt = await cdp.js("(document.body.innerText||'').replace(/\\s+/g,' ').slice(-300)");
    console.log('未拿到压缩包；页面尾部文字：' + txt);
    process.exit(3);
  }
  console.log('ZIP ' + zip + '  ' + fs.statSync(zip).size + ' 字节');
  process.exit(0);
}
main().catch(e => { console.error('ERR ' + e.message); process.exit(1); });
