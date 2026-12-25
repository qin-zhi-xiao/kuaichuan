#!/usr/bin/env node
// webkitdirectory 属性会让 CDP 注入目录失败。绕法：
//   1. 点「导入」拿到平台新建的 input，先去掉 webkitdirectory（保留 multiple）
//   2. 捕获阶段挡住第一次 change，别让平台读到空 relativePath
//   3. setFileInputFiles 传文件列表 → 补上每个文件的 webkitRelativePath
//   4. 再手动 dispatch change，平台此时才处理
const fs = require('fs'); const path = require('path'); const http = require('http');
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

(async () => {
  const root = process.argv[2] || path.resolve(__dirname, '..', 'src');
  const files = [], rels = [];
  (function walk(d) {
    for (const n of fs.readdirSync(d)) {
      const p = path.join(d, n);
      if (fs.statSync(p).isDirectory()) walk(p);
      else if (!n.endsWith('.bak')) { files.push(p); rels.push(path.relative(root, p).replace(/\\/g, '/')); }
    }
  })(root);
  console.log('文件', files.length, '个，示例相对路径', rels[0], rels[5]);

  const list = await get('/json/list');
  const t = list.find(x => x.type === 'page' && (x.url || '').includes('edu.weixin.qq.com'));
  const cdp = new CDP(t.webSocketDebuggerUrl);
  await cdp.ready;
  await cdp.send('DOM.enable'); await cdp.send('Runtime.enable'); await cdp.send('Page.enable');

  // 让平台新建一个 input：先开拦截避免原生对话框阻塞
  await cdp.send('Page.setInterceptFileChooserDialog', { enabled: true });
  await cdp.eval('document.querySelector(".btn-import").click()');
  await sleep(900);

  // 1. 找最新的 input，去 webkitdirectory，挂捕获拦截
  console.log('准备:', await cdp.eval(`(function(){
    var all=[].slice.call(document.querySelectorAll('input[type=file]'));
    if(!all.length) return 'no-input';
    var el=all[all.length-1];
    window.__kcEl=el;
    el.removeAttribute('webkitdirectory');
    el.removeAttribute('directory');
    el.multiple=true;
    window.__kcBlocked=0;
    window.__kcBlock=function(e){ if(e.target===window.__kcEl){ window.__kcBlocked++; e.stopImmediatePropagation(); } };
    document.addEventListener('change', window.__kcBlock, true);
    return 'ok, inputs='+all.length;
  })()`));

  const doc = await cdp.send('DOM.getDocument', { depth: -1 });
  // 用 name 标记拿到 nodeId（临时加 id 属性）
  await cdp.eval('window.__kcEl.setAttribute("data-kc","2")');
  const q = await cdp.send('DOM.querySelector', { nodeId: doc.root.nodeId, selector: 'input[type=file][data-kc="2"]' });
  console.log('目标 nodeId', q.nodeId);

  await cdp.send('DOM.setFileInputFiles', { files, nodeId: q.nodeId });
  await sleep(400);
  console.log('注入后 files =', await cdp.eval('window.__kcEl.files.length'), '被拦截的 change 次数 =', await cdp.eval('window.__kcBlocked'));

  // 2. 补 webkitRelativePath
  console.log('补相对路径:', await cdp.eval(`(function(){
    var rels=${JSON.stringify(rels)};
    var fs=window.__kcEl.files; if(!fs||fs.length!==rels.length) return 'count-mismatch:'+(fs?fs.length:-1)+'/'+rels.length;
    for(var i=0;i<fs.length;i++){
      try{ Object.defineProperty(fs[i],'webkitRelativePath',{value:rels[i],configurable:true,enumerable:true}); }catch(e){ return 'define-fail@'+i+':'+e.message; }
    }
    return 'patched:'+fs[0].webkitRelativePath+' | '+fs[fs.length-1].webkitRelativePath;
  })()`));

  // 3. 解除拦截，手动触发 change
  console.log('放行:', await cdp.eval(`(function(){
    document.removeEventListener('change', window.__kcBlock, true);
    window.__kcEl.dispatchEvent(new Event('change',{bubbles:true}));
    return 'dispatched';
  })()`));

  await sleep(7000);
  console.log('结果:', await cdp.eval('JSON.stringify({url:location.href,text:(document.body.innerText||"").replace(/\\s+/g," ").slice(0,700)})'));
  const reqs = cdp.events.filter(e => e.method === 'Network.requestWillBeSent').map(e => e.params.request.url).filter(u => /import|upload|create|project|api/.test(u)).slice(-12);
  console.log('请求:', JSON.stringify(reqs, null, 1));
  await cdp.send('Page.setInterceptFileChooserDialog', { enabled: false }).catch(() => {});
  process.exit(0);
})().catch(e => { console.log('ERR', e.message); process.exit(1); });
