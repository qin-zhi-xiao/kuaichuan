// SSE / chunked 到达时间探测客户端（一次性探针）
// 结论判据：首段到达时间 << 结束时间，且相邻段间隔接近服务端的 200ms，才算真流式。
const http = require('http');
const PORT = Number(process.argv[2] || 8788);

function probeSSE() {
  return new Promise((resolve) => {
    const t0 = Date.now();
    const gaps = [];
    let last = t0, buf = '', count = 0;
    const req = http.get({ host: '127.0.0.1', port: PORT, path: '/events' }, (res) => {
      console.log(`  headers: content-type=${res.headers['content-type']} transfer-encoding=${res.headers['transfer-encoding'] || '(none)'}`);
      res.on('data', (d) => {
        const now = Date.now();
        gaps.push(now - last); last = now;
        buf += d.toString('utf8');
        let p;
        while ((p = buf.indexOf('\n\n')) >= 0) {
          const block = buf.slice(0, p); buf = buf.slice(p + 2);
          const m = /data: (.*)/.exec(block);
          if (m) { const o = JSON.parse(m[1]); count++; lastI = o.i; }
        }
      });
      res.on('end', () => {
        const total = Date.now() - t0;
        console.log(`  段数=${count} 总耗时=${total}ms 到达批次=${gaps.length}`);
        console.log(`  每批间隔(从前到后): ${gaps.map((g) => g + 'ms').join(' ')}`);
        resolve({ count, total, gaps });
      });
    });
    req.on('error', (e) => { console.log('  失败: ' + e.message); resolve(null); });
  });
}

function probeChunked() {
  return new Promise((resolve) => {
    const t0 = Date.now();
    const gaps = [];
    let last = t0, count = 0, buf = '';
    const req = http.get({ host: '127.0.0.1', port: PORT, path: '/stream' }, (res) => {
      console.log(`  headers: content-type=${res.headers['content-type']} transfer-encoding=${res.headers['transfer-encoding'] || '(none)'}`);
      res.on('data', (d) => {
        const now = Date.now();
        gaps.push(now - last); last = now;
        buf += d.toString('utf8');
        let p;
        while ((p = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, p); buf = buf.slice(p + 1);
          if (line.trim()) { JSON.parse(line); count++; }
        }
      });
      res.on('end', () => {
        const total = Date.now() - t0;
        console.log(`  行数=${count} 总耗时=${total}ms 到达批次=${gaps.length}`);
        console.log(`  每批间隔: ${gaps.map((g) => g + 'ms').join(' ')}`);
        resolve({ count, total, gaps });
      });
    });
    req.on('error', (e) => { console.log('  失败: ' + e.message); resolve(null); });
  });
}

(async () => {
  console.log('[1] /events  (text/event-stream)');
  const a = await probeSSE();
  console.log('[2] /stream  (application/x-ndjson, chunked)');
  const b = await probeChunked();

  console.log('\n=== 判据 ===');
  for (const [name, r] of [['SSE', a], ['CHUNKED', b]]) {
    if (!r) { console.log(`${name}: 没拿到数据`); continue; }
    const first = r.gaps[0];
    const streamed = r.total > 2000 && r.gaps.length >= 5;
    console.log(`${name}: 首批到达=${first}ms 总=${r.total}ms 批次数=${r.gaps.length} → ${streamed ? '真流式（逐段到达）' : '疑似攒包（一次性到）'}`);
  }
})();
