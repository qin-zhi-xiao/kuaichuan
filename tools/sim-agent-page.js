// node tools/sim-agent-page.js
// 不打开小程序，直接在 Node 里跑 agent 页「接管屏幕」那条逻辑：
//   /input 起命令 → 轮询 /screen → toLines/newLines 切消息 → detectPending 认确认项
//   → 按编号回键（这就是点按钮干的事）
// 目的：把「界面点击」换成「同一组接口同样顺序」，验证 P2 的链路本身成立。
var http = require('http');
var v = require('../src/utils/ptyview.js');

var HOST = '127.0.0.1', PORT = 8765, TOKEN = '886613';

function req(method, path, body) {
  return new Promise(function (resolve, reject) {
    var data = body ? JSON.stringify(body) : null;
    var r = http.request({
      host: HOST, port: PORT, path: path + (path.indexOf('?') >= 0 ? '&' : '?') + 't=' + TOKEN,
      method: method,
      headers: data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}
    }, function (res) {
      var b = '';
      res.setEncoding('utf8');
      res.on('data', function (c) { b += c; });
      res.on('end', function () { try { resolve(JSON.parse(b)); } catch (e) { resolve({ raw: b }); } });
    });
    r.on('error', reject);
    if (data) r.write(data);
    r.end();
  });
}

function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

(async function () {
  // 1) 起一条会「问问题」的命令（等同页面上打字发出去）
  await req('POST', '/input', { text: 'cat /c/kcdeploy/fx.txt\r' });
  await sleep(1500);

  // 2) 轮询屏幕，按页面同样的规则切消息 / 认确认项
  var prev = [], msgs = [], pending = null;
  for (var i = 0; i < 12; i++) {
    var s = await req('GET', '/screen');
    var lines = v.toLines(s.screen);
    var add = v.newLines(prev, lines);
    prev = lines;
    if (add.length) msgs = msgs.concat(add);
    pending = v.detectPending(lines);
    if (pending) break;
    await sleep(300);
  }

  console.log('新增消息行数 = ' + msgs.length);
  console.log('最后一条气泡 = ' + JSON.stringify(msgs.slice(-1)[0] || ''));
  console.log('识别到的确认项 = ' + JSON.stringify(pending));

  if (!pending || !pending.opts.length) { console.log('FAIL: 没认出确认项'); process.exit(1); }

  // 3) 点「1 → Yes」：页面里 tapOpt 干的就是这一下
  var opt = pending.opts[0];
  await req('POST', '/input', { text: opt.n + '\r' });
  await sleep(1200);

  // 4) 回答之后再读屏：确认项应当消失
  var s2 = await req('GET', '/screen');
  var l2 = v.toLines(s2.screen);
  var p2 = v.detectPending(l2);
  // 页面里刚点过的问题 45 秒内不再弹（回答后终端未必会擦掉问句）
  if (p2 && p2.q === pending.q) p2 = null;
  console.log('回答后 pending = ' + JSON.stringify(p2));
  console.log('回答后屏幕尾行 = ' + JSON.stringify(l2.slice(-2)));
  console.log(p2 ? 'FAIL: 回答后还认得出确认项（可能误判）' : 'PASS: 全链路成立');
  process.exit(p2 ? 2 : 0);
})();
