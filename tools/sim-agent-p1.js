// P1 全链路仿真：完全按小程序 agent 页的顺序打接口
//   /agent/start 起一条独立的智能体会话（不和终端抢屏）
//   /agent/screen 轮询 → 切消息 → 认确认项
//   /agent/input 回按键
// 用法：node tools/sim-agent-p1.js [host] [token]
var http = require('http');
var v = require('../src/utils/ptyview.js');

var HOST = process.argv[2] || '127.0.0.1:8765';
var TOKEN = process.argv[3] || '886613';
var CMD = process.env.KC_SIM_CMD || 'cmd.exe /K type C:\\kcdeploy\\fx.txt';

function req(method, path, body) {
  return new Promise(function (resolve, reject) {
    var data = body === undefined ? null : Buffer.from(JSON.stringify(body));
    var r = http.request({
      host: HOST.split(':')[0], port: Number(HOST.split(':')[1] || 80),
      method: method, path: path + (path.indexOf('?') >= 0 ? '&' : '?') + 't=' + TOKEN,
      headers: data ? { 'Content-Type': 'application/json', 'Content-Length': data.length } : {}
    }, function (res) {
      var b = '';
      res.on('data', function (c) { b += c; });
      res.on('end', function () {
        try { resolve(JSON.parse(b)); } catch (e) { reject(new Error('非 JSON: ' + b.slice(0, 120))); }
      });
    });
    r.on('error', reject);
    if (data) r.write(data);
    r.end();
  });
}

function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

(async function () {
  var t0 = Date.now();

  // 0) 终端那块屏先记一笔，最后对比，证明没被智能体顶掉
  var termBefore = (await req('GET', '/screen')).screen;

  // 1) 起会话
  var st = await req('POST', '/agent/start', { cmd: CMD });
  if (!st.ok) throw new Error('start 失败: ' + JSON.stringify(st));
  console.log('start ok  cmd=' + CMD);

  // 2) 轮询，等到认出确认项（最多 12 秒）
  var prev = [], pending = null, added = 0, r = null;
  for (var i = 0; i < 30; i++) {
    await sleep(400);
    r = await req('GET', '/agent/screen');
    if (!r.ok) continue;
    var lines = v.toLines(r.screen);
    var add = v.newLines(prev, lines);
    prev = lines;
    added += add.length;
    pending = v.detectPending(lines);
    if (pending) break;
  }
  console.log('state=' + r.state + '  新增行数=' + added);
  console.log('识别到的确认项=' + JSON.stringify(pending));
  if (!pending) throw new Error('没认出确认项');

  // 3) 点第 1 个选项
  var ans = pending.opts.length ? pending.opts[0].n : 'y';
  await req('POST', '/agent/input', { text: ans + '\r' });
  await sleep(1200);
  var after = await req('GET', '/agent/screen');
  var al = v.toLines(after.screen);
  console.log('回答后尾行=' + JSON.stringify(al.slice(-2)));

  // 4) 终端那块屏必须还活着（这就是 P1 的意义）
  var termAfter = (await req('GET', '/screen')).screen;
  var same = v.toLines(termBefore).slice(-1)[0] === v.toLines(termAfter).slice(-1)[0];
  console.log('终端屏未被顶掉=' + same + '  尾行=' + JSON.stringify(v.toLines(termAfter).slice(-1)));

  await req('POST', '/agent/stop', {});
  if (!same) throw new Error('终端屏被智能体会话顶掉了');
  console.log('PASS 用时 ' + ((Date.now() - t0) / 1000).toFixed(1) + 's');
})().catch(function (e) { console.error('FAIL: ' + e.message); process.exit(1); });
