// 直接调平台保存 API 写文件（绕开 Monaco / 剪贴板）
//   node tools/api-write.js <相对 src 的路径> [更多路径...]
const http = require('http');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', 'src');
const PROJECT_ID = '4759588622381809665';
const files = process.argv.slice(2).filter(a => !a.startsWith('--'));
if (!files.length) { console.error('用法: node tools/api-write.js utils/relay.js [utils/net.js ...]'); process.exit(2); }

const getJson = p => new Promise((res, rej) => {
  http.get({ host: '127.0.0.1', port: 9222, path: p }, r => {
    let b = ''; r.on('data', c => b += c);
    r.on('end', () => { try { res(JSON.parse(b)); } catch (e) { rej(e); } });
  }).on('error', rej);
});
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  const list = await getJson('/json/list');
  const t = list.find(x => x.type === 'page' && x.url === `https://edu.weixin.qq.com/editor/${PROJECT_ID}`);
  if (!t) throw new Error('没找到 edu.weixin.qq.com 页面');
  console.log('target: ' + t.url);

  const ws = new WebSocket(t.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; setTimeout(() => rej(new Error('ws timeout')), 8000); });
  let id = 0; const pend = new Map();
  ws.onmessage = ev => { const m = JSON.parse(ev.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } };
  const send = (method, params = {}) => new Promise((res, rej) => {
    const i = ++id; const tm = setTimeout(() => { pend.delete(i); rej(new Error(method + ' timeout')); }, 60000);
    pend.set(i, m => { clearTimeout(tm); res(m); }); ws.send(JSON.stringify({ id: i, method, params }));
  });
  const js = async e => {
    const r = await send('Runtime.evaluate', { expression: e, returnByValue: true, awaitPromise: true, userGesture: true });
    if (r.result.exceptionDetails) return { __err: JSON.stringify((r.result.exceptionDetails.exception && r.result.exceptionDetails.exception.description) || '').slice(0, 400) };
    return r.result.result.value;
  };

  await send('Emulation.setUserAgentOverride', { userAgent:'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36', platform:'Win32' });
  for (const rel of files) {
    if (await js('location.href === ' + JSON.stringify(t.url) + ' && document.body.innerText.split("\\n")[0].trim()==="快传"') !== true) throw new Error('项目不匹配');
    const abs = path.join(ROOT, rel);
    if (!fs.existsSync(abs)) { console.log(`✗ ${rel}: 本地不存在`); continue; }
    const text = fs.readFileSync(abs, 'utf8');
    const b64 = Buffer.from(text, 'utf8').toString('base64');
    const connectionId = `projectId:${PROJECT_ID}//${rel}`;

    console.log(`\n=== ${rel} ===`);
    console.log(`本地 ${text.length} 字符 -> base64 ${b64.length}`);
    console.log(`connectionId: ${connectionId}`);

    const r = await js(`(async function(){
      try {
        var res = await fetch('/api/otsync/doc/sync/write', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'include',
          body: JSON.stringify({
            connectionId: ${JSON.stringify(connectionId)},
            content: ${JSON.stringify(b64)}
          })
        });
        var txt = await res.text();
        return { status: res.status, ok: res.ok, body: txt.slice(0, 600) };
      } catch (e) { return { __err: e.message }; }
    })()`);
    if (r && r.__err) { console.log('  ✗ 异常: ' + r.__err); continue; }
    console.log(`  HTTP ${r.status} ${r.ok ? 'OK' : 'FAIL'}`);
    console.log(`  响应: ${r.body}`);
    await sleep(1500);
  }

  // 写完读回验证
  console.log('\n\n=== 读回验证 ===');
  for (const rel of files) {
    const connectionId = `projectId:${PROJECT_ID}//${rel}`;
    const r = await js(`(async function(){
      try {
        var res = await fetch('/api/otsync/doc/sync/read?connectionId=' + encodeURIComponent(${JSON.stringify(connectionId)}), { credentials: 'include' });
        var txt = await res.text();
        return { status: res.status, body: txt.slice(0, 800) };
      } catch (e) { return { __err: e.message }; }
    })()`);
    console.log(`${rel}: HTTP ${r.status}`);
    console.log('  回读长度（截取上限800）:', (r.body || '').length);
  }

  ws.close(); process.exit(0);
})().catch(e => { console.log('ERR ' + e.message); process.exit(1); });
