// SSE / chunked 流式探测服务器（一次性探针，不属于产品代码）
// 目的：验证「服务端真的会一段一段推，而不是攒完再发」，
//      并且给手机浏览器一个可视化页面，量出局域网下的到达间隔。
// 用法：node probe-sse.js [port]
const http = require('http');
const os = require('os');

const PORT = Number(process.argv[2] || 8788);
const STEP_MS = 200;   // 每段间隔
const COUNT = 20;      // 段数

const PAGE = `<!doctype html><meta charset="utf-8">
<title>SSE 探针</title>
<style>body{font:14px/1.6 ui-monospace,Consolas,monospace;background:#111;color:#ddd;padding:16px}
#log{white-space:pre-wrap} .t{color:#7fd1ff} .g{color:#8f8} .e{color:#f88}</style>
<h3>SSE / chunked 到达间隔</h3>
<div id="log"></div>
<script>
var t0 = 0, last = 0, buf = '';
function log(s, cls) { document.getElementById('log').innerHTML +=
  '<span class="' + (cls||'') + '">' + s + '</span>\\n'; }
function mark(tag, n) {
  var now = performance.now();
  if (!t0) { t0 = now; last = now; }
  var gap = Math.round(now - last); last = now;
  log('[t=' + Math.round(now - t0) + 'ms] +' + gap + 'ms  ' + tag + ' ' + n);
}
// 1) EventSource（SSE）
var es = new EventSource('/events');
es.onmessage = function (e) {
  var d = JSON.parse(e.data);
  mark('SSE', d.i + ' len=' + d.n);
  if (d.i >= ${COUNT} - 1) es.close();
};
es.onerror = function () { log('SSE onerror（连接被掐或服务端关闭）', 'e'); };
// 2) fetch + ReadableStream（等价于 wx.request 的 enableChunked）
fetch('/stream').then(function (res) {
  var rd = res.body.getReader(), dec = new TextDecoder();
  function pump() {
    rd.read().then(function (r) {
      if (r.done) { log('--- chunked 结束 ---'); return; }
      buf += dec.decode(r.value, { stream: true });
      var lines = buf.split('\\n'); buf = lines.pop();
      lines.forEach(function (l) { if (l.trim()) { var d = JSON.parse(l); mark('CHUNK', d.i + ' len=' + d.n); } });
      pump();
    });
  }
  pump();
}).catch(function (e) { log('chunked 失败: ' + e, 'e'); });
</script>`;

function stamp() { return Date.now(); }

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  const path = url.pathname;

  if (path === '/') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    return res.end(PAGE);
  }

  // ---- SSE：text/event-stream，逐段 flush ----
  if (path === '/events') {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      'Connection': 'keep-alive',
      'X-Accel-Buffering': 'no',
      'Access-Control-Allow-Origin': '*'
    });
    res.flushHeaders && res.flushHeaders();
    let i = 0;
    const timer = setInterval(() => {
      // 末尾一段故意做大（60KB），看大块会不会被攒住
      const n = (i === COUNT - 1) ? 60000 : ('chunk-' + i).length;
      const data = JSON.stringify({ i: i, n: n, t: stamp(), pad: i === COUNT - 1 ? 'x'.repeat(60000) : '' });
      const ok = res.write('id: ' + i + '\ndata: ' + data + '\n\n');
      if (!ok) console.log(`[warn] i=${i} 背压：write 返回 false`);
      if (i++ >= COUNT - 1) { clearInterval(timer); res.end(); }
    }, STEP_MS);
    req.on('close', () => clearInterval(timer));
    console.log(`[sse] ${req.socket.remoteAddress} connected`);
    return;
  }

  // ---- chunked JSON 行：模拟未来 /events 的另一种形态 ----
  if (path === '/stream') {
    res.writeHead(200, {
      'Content-Type': 'application/x-ndjson; charset=utf-8',
      'Transfer-Encoding': 'chunked',
      'Cache-Control': 'no-cache, no-transform',
      'Access-Control-Allow-Origin': '*'
    });
    if (res.flushHeaders) res.flushHeaders();
    let i = 0;
    const timer = setInterval(() => {
      const n = (i === COUNT - 1) ? 60000 : 8;
      const line = JSON.stringify({ i: i, n: n, t: stamp(), pad: i === COUNT - 1 ? 'x'.repeat(60000) : '' }) + '\n';
      res.write(line);
      if (i++ >= COUNT - 1) { clearInterval(timer); res.end(); }
    }, STEP_MS);
    req.on('close', () => clearInterval(timer));
    return;
  }

  res.writeHead(404); res.end('no');
});

server.listen(PORT, '0.0.0.0', () => {
  const ips = [];
  const ifs = os.networkInterfaces();
  for (const k of Object.keys(ifs)) for (const a of ifs[k] || []) {
    if (a.family === 'IPv4' && !a.internal) ips.push(a.address);
  }
  console.log(`探针已起：http://127.0.0.1:${PORT}/`);
  for (const ip of ips) console.log(`手机可试：http://${ip}:${PORT}/`);
});
