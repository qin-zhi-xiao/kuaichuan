// 直接调平台保存接口写入，不依赖编辑器粘贴
//   node tools/api-put.js <相对 src 路径> [更多...]
const http = require('http');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', 'src');
const PROJECT_ID = '4759588622381809665';
const files = process.argv.slice(2).filter(a => !a.startsWith('--'));
if (!files.length) { console.error('用法: node tools/api-put.js utils/relay.js'); process.exit(2); }

const getJson = p => new Promise((res, rej) => {
  http.get({ host: '127.0.0.1', port: 9222, path: p }, r => {
    let b = ''; r.on('data', c => b += c);
    r.on('end', () => { try { res(JSON.parse(b)); } catch (e) { rej(e); } });
  }).on('error', rej);
});
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  const list = await getJson('/json/list');
  const t = list.find(x => x.type === 'page' && x.url.includes('edu.weixin.qq.com'));
  if (!t) throw new Error('没找到 edu 页面');
  console.log('target: ' + t.url);

  const ws = new WebSocket(t.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; setTimeout(() => rej(new Error('ws timeout')), 8000); });
  let id = 0; const pend = new Map(); const resps = [];
  ws.onmessage = ev => {
    const m = JSON.parse(ev.data);
    if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); return; }
    if (m.method === 'Network.responseReceived' && /doc\/sync\/write/.test(m.params.response.url)) {
      resps.push({ url: m.params.response.url.slice(0, 100), status: m.params.response.status, rid: m.params.requestId });
    }
    if (m.method === 'Network.loadingFailed') {
      resps.push({ failed: m.params.errorText, rid: m.params.requestId });
    }
  };
  const send = (method, params = {}) => new Promise((res, rej) => {
    const i = ++id; const tm = setTimeout(() => { pend.delete(i); rej(new Error(method + ' timeout')); }, 45000);
    pend.set(i, m => { clearTimeout(tm); res(m); }); ws.send(JSON.stringify({ id: i, method, params }));
  });
  const js = async e => {
    const r = await send('Runtime.evaluate', { expression: e, returnByValue: true });
    if (r.result.exceptionDetails) return { err: ((r.result.exceptionDetails.exception || {}).description || '').slice(0, 300) };
    return r.result.result.value;
  };
  await send('Network.enable');

  for (const rel of files) {
    const abs = path.join(ROOT, rel);
    if (!fs.existsSync(abs)) { console.log(`✗ ${rel} 本地不存在`); continue; }
    const text = fs.readFileSync(abs, 'utf8');
    const b64 = Buffer.from(text, 'utf8').toString('base64');
    const cid = `projectId:${PROJECT_ID}//${rel}`;
    console.log(`\n=== ${rel} ===`);
    console.log(`本地 ${text.length} 字符 / base64 ${b64.length}`);
    console.log(`含 call: call         -> ${/call: call/.test(text)}`);
    console.log(`含 module.exports.call -> ${/module\.exports\.call/.test(text)}`);

    resps.length = 0;
    // 不 await，立即返回，靠网络事件收结果
    const fire = await js(`(function(){
      window.__kcW = 'pending';
      fetch('/api/otsync/doc/sync/write', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ connectionId: ${JSON.stringify(cid)}, content: ${JSON.stringify(b64)} })
      }).then(function(r){ return r.text().then(function(t){ window.__kcW = r.status + ' :: ' + t.slice(0,300); }); })
        .catch(function(e){ window.__kcW = 'ERR ' + e.message; });
      return 'fired';
    })()`);
    console.log('触发: ' + JSON.stringify(fire));

    for (let i = 0; i < 20; i++) {
      await sleep(1000);
      const st = await js('window.__kcW');
      if (st && st !== 'pending') { console.log('结果: ' + st); break; }
      if (i === 19) console.log('结果: 超时（可能已写入，继续验证）');
    }
    if (resps.length) console.log('网络: ' + JSON.stringify(resps));
  }

  ws.close(); process.exit(0);
})().catch(e => { console.log('ERR ' + e.message); process.exit(1); });
