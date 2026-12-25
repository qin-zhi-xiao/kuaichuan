#!/usr/bin/env node
// 教育平台登录：账号密码从环境变量 KC_USER / KC_PW 读，不落盘
const http = require('http');
const HOST = '127.0.0.1', PORT = 9222;

const get = p => new Promise((res, rej) => {
  http.get({ host: HOST, port: PORT, path: p }, r => {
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
        this.pending.delete(m.id);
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
  async eval(expr) {
    const r = await this.send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true, userGesture: true });
    if (r.exceptionDetails) return { __error: r.exceptionDetails.exception?.description || JSON.stringify(r.exceptionDetails) };
    return r.result.value;
  }
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  const USER = process.env.KC_USER, PW = process.env.KC_PW;
  if (!USER || !PW) { console.log('缺少 KC_USER / KC_PW'); process.exit(1); }
  const list = await get('/json/list');
  const t = list.find(x => x.type === 'page' && (x.url || '').includes('edu.weixin.qq.com'));
  if (!t) { console.log('没找到平台页面'); process.exit(1); }
  const cdp = new CDP(t.webSocketDebuggerUrl);
  await cdp.ready;
  await cdp.send('Runtime.enable').catch(() => {});

  // 1. 填账号密码：用原生 setter + input 事件，Vue/React 才认
  const fill = await cdp.eval(`(function(){
    var U=${JSON.stringify(USER)}, P=${JSON.stringify(PW)};
    function setv(el,v){
      var proto = el.tagName==='TEXTAREA'?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto,'value').set.call(el,v);
      el.dispatchEvent(new Event('input',{bubbles:true}));
      el.dispatchEvent(new Event('change',{bubbles:true}));
      el.dispatchEvent(new Event('blur',{bubbles:true}));
    }
    var ta=document.querySelector('input[type=text]'), pw=document.querySelector('input[type=password]');
    if(!ta||!pw) return 'no-input:'+document.body.innerText.slice(0,80);
    ta.focus(); setv(ta,U); pw.focus(); setv(pw,P);
    return 'filled:'+ta.value.length+'/'+pw.value.length;
  })()`);
  console.log('填表:', fill);
  await sleep(500);

  // 2. 点弹窗里的「登录」按钮（跳过顶部导航那个）
  const clicked = await cdp.eval(`(function(){
    var cands=[].slice.call(document.querySelectorAll('button,div,span,a')).filter(function(x){
      var s=(x.innerText||'').trim();
      if(s.length>4) return false;
      if(!/登\\s*录/.test(s)) return false;
      var r=x.getBoundingClientRect();
      if(r.width<20||r.height<14||r.top<80) return false;
      var st=getComputedStyle(x);
      if(st.display==='none'||st.visibility==='hidden') return false;
      return true;
    }).map(function(x){var r=x.getBoundingClientRect();return {el:x,a:r.width*r.height,x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)}})
      .sort(function(p,q){return p.a-q.a});
    if(!cands.length) return 'no-btn';
    var o=cands[0];
    o.el.click();
    return 'clicked@'+o.x+','+o.y+' size='+Math.round(o.a);
  })()`);
  console.log('点登录:', clicked);
  await sleep(6000);

  const st = await cdp.eval(`JSON.stringify({url:location.href,text:(document.body.innerText||'').replace(/\\s+/g,' ').slice(0,300)})`);
  console.log('状态:', st);
  process.exit(0);
})().catch(e => { console.log('ERR', e.message); process.exit(1); });
