#!/usr/bin/env node
// 精确对照：可见 / display:none / display:none+webkitdirectory 三种 input 注入成败
const http = require('http');
const get = p => new Promise((res, rej) => {
  http.get({ host: '127.0.0.1', port: 9222, path: p }, r => {
    let b = ''; r.on('data', c => b += c); r.on('end', () => { try { res(JSON.parse(b)); } catch (e) { res(b); } });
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
      setTimeout(() => { if (this.pending.has(id)) { this.pending.delete(id); reject(new Error('timeout ' + method)); } }, 30000);
    });
  }
  async eval(expr) {
    const r = await this.send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true, userGesture: true });
    if (r.exceptionDetails) return { __error: r.exceptionDetails.exception?.description || 'exc' };
    return r.result.value;
  }
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  const dir = require('path').resolve(__dirname, '..', 'src');
  const list = await get('/json/list');
  const t = list.find(x => x.type === 'page' && (x.url || '').includes('edu.weixin.qq.com'));
  const cdp = new CDP(t.webSocketDebuggerUrl);
  await cdp.ready;
  await cdp.send('DOM.enable'); await cdp.send('Runtime.enable');

  await cdp.eval(`(function(){
    function mk(id, css, wd){
      var i=document.createElement('input'); i.type='file'; i.id=id; i.style.cssText=css;
      if(wd){i.setAttribute('webkitdirectory','');i.multiple=true;}
      document.body.appendChild(i);
    }
    mk('pA','position:fixed;left:4px;top:4px;width:140px;height:24px;z-index:999999',false);
    mk('pB','display:none',false);
    mk('pC','display:none',true);
    mk('pD','position:fixed;left:4px;top:40px;width:140px;height:24px;z-index:999999',true);
    return 'ok';
  })()`);

  const doc = await cdp.send('DOM.getDocument', { depth: -1 });
  for (const [id, files] of [['pA', ['C:\\Windows\\win.ini']], ['pB', ['C:\\Windows\\win.ini']], ['pC', [dir]], ['pD', [dir]]]) {
    const q = await cdp.send('DOM.querySelector', { nodeId: doc.root.nodeId, selector: '#' + id });
    try {
      await cdp.send('DOM.setFileInputFiles', { files, nodeId: q.nodeId });
      await sleep(250);
      const n = await cdp.eval(`(function(){var f=document.getElementById('${id}');return f&&f.files?f.files.length:-1})()`);
      console.log(id, '→ files.length =', n);
    } catch (e) { console.log(id, '→ 异常', e.message); }
  }
  await cdp.eval(`['pA','pB','pC','pD'].forEach(function(i){var e=document.getElementById(i);e&&e.remove()});'cleaned'`);
  process.exit(0);
})().catch(e => { console.log('ERR', e.message); process.exit(1); });
