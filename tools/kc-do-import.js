#!/usr/bin/env node
// 一条连接内完成：伪装UA → 进项目页 → 点导入 → 注入 src 目录 → 填名称 → 确认
// （UA override 是 session 级的，连接一断就失效，所以必须一气呵成）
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
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36';

async function setUA(cdp) {
  await cdp.send('Emulation.setUserAgentOverride', {
    userAgent: UA, acceptLanguage: 'zh-CN,zh;q=0.9', platform: 'Win32',
    userAgentMetadata: {
      brands: [{ brand: 'Chromium', version: '158' }, { brand: 'Google Chrome', version: '158' }, { brand: 'Not?A_Brand', version: '24' }],
      fullVersionList: [{ brand: 'Chromium', version: '158.0.0.0' }, { brand: 'Google Chrome', version: '158.0.0.0' }],
      fullVersion: '158.0.0.0', platform: 'Windows', platformVersion: '15.0.0', architecture: 'x86', model: '', mobile: false, bitness: '64', wow64: false,
    },
  });
}

(async () => {
  const root = path.resolve(process.argv[2] || path.join(__dirname, '..', 'src'));
  const projName = process.argv[3] || '快传';
  const files = [], rels = [];
  (function walk(d) {
    for (const n of fs.readdirSync(d)) {
      const p = path.join(d, n);
      if (fs.statSync(p).isDirectory()) walk(p);
      else if (!n.endsWith('.bak')) { files.push(p); rels.push(path.relative(root, p).replace(/\\/g, '/')); }
    }
  })(root);
  console.log(`源目录 ${root}\n文件 ${files.length} 个，项目名「${projName}」`);

  const list = await get('/json/list');
  const t = list.find(x => x.type === 'page' && (x.url || '').includes('edu.weixin.qq.com'));
  const cdp = new CDP(t.webSocketDebuggerUrl);
  await cdp.ready;
  await cdp.send('Page.enable'); await cdp.send('DOM.enable'); await cdp.send('Runtime.enable'); await cdp.send('Network.enable');
  await setUA(cdp);

  // 进项目页
  await cdp.send('Page.navigate', { url: 'https://edu.weixin.qq.com/project/all' });
  await sleep(6500);
  let st = await cdp.eval('location.pathname');
  if (st !== '/project/all') { console.log('没进项目页:', st); await setUA(cdp); await cdp.send('Page.navigate', { url: 'https://edu.weixin.qq.com/project/all' }); await sleep(6000); }
  console.log('就位:', await cdp.eval('location.pathname + " inputs=" + document.querySelectorAll("input[type=file]").length'));

  // 点导入（拦截原生框）
  await cdp.send('Page.setInterceptFileChooserDialog', { enabled: true });
  await cdp.eval('document.querySelector(".btn-import").click()');
  await sleep(900);

  // 去 webkitdirectory + 挂 change 拦截
  const prep = await cdp.eval(`(function(){
    var all=[].slice.call(document.querySelectorAll('input[type=file]'));
    if(!all.length) return 'no-input';
    var el=all[all.length-1];
    el.removeAttribute('webkitdirectory'); el.removeAttribute('directory'); el.multiple=true;
    el.setAttribute('data-kc','2');
    window.__kcEl=el; window.__kcBlocked=0;
    window.__kcBlock=function(e){ if(e.target===el){ window.__kcBlocked++; e.stopImmediatePropagation(); } };
    document.addEventListener('change', window.__kcBlock, true);
    return 'ok inputs='+all.length;
  })()`);
  console.log('准备:', prep);
  if (prep === 'no-input') process.exit(1);

  const doc = await cdp.send('DOM.getDocument', { depth: -1 });
  const q = await cdp.send('DOM.querySelector', { nodeId: doc.root.nodeId, selector: 'input[type=file][data-kc="2"]' });
  await cdp.send('DOM.setFileInputFiles', { files, nodeId: q.nodeId });
  await sleep(500);
  console.log('注入:', await cdp.eval('window.__kcEl.files.length'), '个文件，拦截change', await cdp.eval('window.__kcBlocked'));

  console.log('补路径:', await cdp.eval(`(function(){
    var rels=${JSON.stringify(rels)}, fs=window.__kcEl.files;
    if(!fs||fs.length!==rels.length) return 'count-mismatch '+(fs?fs.length:-1)+' vs '+rels.length;
    for(var i=0;i<fs.length;i++){
      try{ Object.defineProperty(fs[i],'webkitRelativePath',{value:rels[i],configurable:true,enumerable:true}); }catch(e){ return 'define-fail@'+i; }
    }
    return 'patched '+fs[0].webkitRelativePath+' … '+fs[fs.length-1].webkitRelativePath;
  })()`));

  // 放行 change → 平台弹导入框
  await cdp.eval(`(function(){document.removeEventListener('change', window.__kcBlock, true); window.__kcEl.dispatchEvent(new Event('change',{bubbles:true})); return 1})()`);
  await sleep(2500);
  await cdp.send('Page.setInterceptFileChooserDialog', { enabled: false }).catch(() => {});

  console.log('弹窗:', await cdp.eval('(document.body.innerText||"").replace(/\\s+/g," ").slice(-140)'));

  // 填项目名
  console.log('填名:', await cdp.eval(`(function(){
    var els=[].slice.call(document.querySelectorAll('input.t-input__inner'));
    if(!els.length) return 'no-name-input';
    var el=els[els.length-1];
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,${JSON.stringify(projName)});
    el.dispatchEvent(new Event('input',{bubbles:true}));
    el.dispatchEvent(new Event('change',{bubbles:true}));
    return 'name='+el.value;
  })()`));
  await sleep(400);

  // 点「导入」确认
  console.log('点导入:', await cdp.eval(`(function(){
    var bs=[].slice.call(document.querySelectorAll('button')).filter(function(x){
      return (x.innerText||'').trim()==='导入' && !x.className.includes('btn-import') && x.getBoundingClientRect().width>20 && x.getBoundingClientRect().top>150;
    });
    if(!bs.length) return 'no-confirm-btn';
    bs[bs.length-1].click(); return 'clicked '+(bs[bs.length-1].innerText||'').trim();
  })()`));

  await sleep(9000);
  console.log('结果:', await cdp.eval('JSON.stringify({url:location.href,text:(document.body.innerText||"").replace(/\\s+/g," ").slice(0,600)})'));
  const reqs = cdp.events.filter(e => e.method === 'Network.requestWillBeSent').map(e => e.params.request.url).filter(u => /import|upload|create|project\?|api/.test(u)).slice(-10);
  console.log('请求:', JSON.stringify(reqs, null, 1));
  process.exit(0);
})().catch(e => { console.log('ERR', e.message); process.exit(1); });
