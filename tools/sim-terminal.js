// 模拟小程序终端页的取帧逻辑，直接打 exe 的 /screen + /events，
// 用来在没有真机的情况下验证「快照 → 长连接 → 输入 → 输出回流」这条链路。
// 用法: node tools\sim-terminal.js <port> <token> [要执行的命令]
const http = require('http');

const port = Number(process.argv[2] || 8765);
const token = process.argv[3] || '';
const cmd = process.argv[4] || 'echo sim-ok';

function get(path, method, body) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port, path, method, headers: { 'X-KC-Token': token, 'Content-Type': 'application/json' } },
      (res) => {
        let buf = '';
        res.setEncoding('utf8');
        res.on('data', (c) => (buf += c));
        res.on('end', () => {
          try { resolve(JSON.parse(buf)); } catch (e) { reject(new Error(path + ' 非 JSON: ' + buf.slice(0, 120))); }
        });
      }
    );
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  // 1) 首屏快照
  const snap = await get('/screen', 'GET');
  console.log('[1] /screen seq=%d cols=%d rows=%d', snap.seq, snap.cols, snap.rows);
  console.log('    首帧文本=%j', String(snap.screen || '').slice(0, 120));

  // 2) 长连接：和小程序一样按 \n\n 切帧
  let rx = '';
  let frames = 0;
  let hit = false;
  const t0 = Date.now();
  const req = http.get(
    { host: '127.0.0.1', port, path: '/events?since=' + snap.seq, headers: { 'X-KC-Token': token } },
    (res) => {
      console.log('[2] /events %d %s', res.statusCode, res.headers['content-type']);
      res.setEncoding('utf8');
      res.on('data', (chunk) => {
        rx += chunk;
        let i;
        while ((i = rx.indexOf('\n\n')) >= 0) {
          const block = rx.slice(0, i);
          rx = rx.slice(i + 2);
          let id = 0;
          let data = '';
          for (const ln of block.split('\n')) {
            if (ln.startsWith('id: ')) id = parseInt(ln.slice(4), 10) || 0;
            else if (ln.startsWith('data: ')) data += ln.slice(6);
          }
          if (!data) continue; // 心跳
          frames++;
          const obj = JSON.parse(data);
          if (frames <= 3) console.log('    帧%s seq=%d +%dms 屏=%j', id, obj.seq, Date.now() - t0, String(obj.screen).slice(0, 90));
          if (String(obj.screen).includes('sim-ok') && !hit) {
            hit = true;
            console.log('    ✓ 找到输出: %j', String(obj.screen).split('\n').filter((l) => l.includes('sim-ok')).join(' | '));
          }
        }
      });
    }
  );
  req.on('error', (e) => console.log('    /events 错误: ' + e.message));

  // 3) 输入
  await sleep(300);
  const w = await get('/input', 'POST', JSON.stringify({ text: cmd + '\r' }));
  console.log('[3] /input %j', w);

  await sleep(2500);
  req.destroy();
  console.log('[4] 收到帧数=%d 命中输出=%s', frames, hit ? '是' : '否');
  process.exit(hit ? 0 : 1);
})().catch((e) => {
  console.log('失败: ' + (e && e.message));
  process.exit(2);
});
