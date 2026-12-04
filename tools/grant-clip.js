// 给 edu 页面授予剪贴板读写权限（避免每次粘贴弹「查看剪贴板」确认框）
//   node tools/grant-clip.js
const http = require('http');

const getJson = p => new Promise((res, rej) => {
  http.get({ host: '127.0.0.1', port: 9222, path: p }, r => {
    let b = ''; r.on('data', c => b += c); r.on('end', () => { try { res(JSON.parse(b)); } catch (e) { rej(e); } });
  }).on('error', rej);
});

(async () => {
  const v = await getJson('/json/version');
  const ws = new WebSocket(v.webSocketDebuggerUrl);
  await new Promise(r => (ws.onopen = r));
  let id = 0;
  const send = (method, params = {}) => new Promise(res => {
    const i = ++id;
    const onMsg = e => { const m = JSON.parse(e.data); if (m.id === i) { ws.removeEventListener('message', onMsg); res(m); } };
    ws.addEventListener('message', onMsg);
    ws.send(JSON.stringify({ id: i, method, params }));
  });
  for (const origin of ['https://edu.weixin.qq.com']) {
    const r = await send('Browser.grantPermissions', {
      origin,
      permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite']
    });
    console.log(origin + ' → ' + (r.error ? 'ERR ' + r.error.message : 'ok'));
  }
  ws.close();
  process.exit(0);
})().catch(e => { console.log('ERR ' + e.message); process.exit(1); });
