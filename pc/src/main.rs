#![cfg_attr(all(windows, not(test)), windows_subsystem = "windows")]
// 快传 · 电脑控制端 (kuaichuan.exe)
// 零依赖实现：HTTP 服务 + 命令执行 + 多品牌 Agent 探测
//
// 用法：
//   kuaichuan.exe                 # 默认 127.0.0.1:8765，自动生成配对码
//   kuaichuan.exe --lan           # 监听 0.0.0.0，供手机/局域网访问
//   kuaichuan.exe --port 9000 --token 123456
//   kuaichuan.exe --unsafe        # 关闭危险命令拦截（默认拦截）
//
// 接口（除 /ping 外都需要请求头 X-KC-Token）：
//   GET  /ping                连通性探测
//   GET  /info                机器信息 + 已安装 Agent 列表
//   GET  /agents              只取 Agent 列表
//   POST /exec                {"cmd":"whoami","cwd":"C:\\\\","timeoutMs":60000}
//   POST /agent               {"agent":"claude","prompt":"..."}  (v0.2 预留，当前返回 not-implemented)

use std::env;
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::Path;
use std::process::{Command, Stdio};
use std::sync::{Arc, Mutex};
use std::sync::atomic::{AtomicU64, Ordering};
use std::thread;
use std::time::{Duration, Instant};
mod terminal_sessions;
mod console_lifetime;
mod codex_cli;
mod agent_profiles;
#[cfg(windows)]
mod console_reopen;
#[cfg(windows)]
mod native_console;
#[cfg(test)]
mod integration_tests;

#[cfg(windows)]
use std::os::windows::process::CommandExt;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

const VERSION: &str = env!("CARGO_PKG_VERSION");

/// 项目自带的云函数网关（教育版环境）。用户不传 --gw 时用它，开箱即用。
const DEFAULT_GW: &str = "https://relay-356645-10-1544826374.sh.run.tcloudbase.com";

// ---- 云端轮询的额度控制 ----
// 教育体验版是按「云函数调用次数 + 数据库读写次数」扣资源点的，一个 sync 就是
// 一次调用外加若干次读写。所以默认走省额度节奏，只有真发现云端有活儿才快跑几轮。
/// 空闲时一次 sync 的最长等待（云函数执行超时 3 秒，留 1 秒余量）
const KC_WAKE_HOLD: u64 = 2000;
/// 空闲时两次 sync 之间的额外间隔
const KC_WAKE_GAP_MS: u64 = 5000;
/// 空闲心跳间隔（上报在线状态、正在跑的智能体、绑定确认码）
/// 配合手机端 link.js 的 75 秒过期窗口：30 秒一跳，退出后最多 75 秒掉线。
const KC_WAKE_HEARTBEAT_MS: u128 = 30_000;
/// 发现云端有活儿后，连续快轮询多少轮
const KC_WAKE_BURST: u64 = 8;

/// 进程启动时间（毫秒时间戳），控制台用来算运行时长
static START_MS: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

/// 非 Windows 平台的兼容控制台。
#[cfg(not(windows))]
const BIND_HTML: &str = r####"<!doctype html><html lang="zh-CN"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>快传 · 绑定这台电脑</title>
<style>
  :root{color-scheme:dark}
  *{box-sizing:border-box}
  body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;
       background:#0b0c0e;color:#c6cad0;
       font:15px/1.6 -apple-system,"Segoe UI","Microsoft YaHei",sans-serif}
  .card{width:min(560px,92vw);padding:46px 40px;background:#0f1114;
        border:1px solid #1d2027;border-radius:20px;text-align:center}
  h1{margin:0;font-size:26px;color:#e8eaed;letter-spacing:1px}
  .sub{margin-top:10px;font-size:13px;color:#6b7178}
  .block{margin-top:30px;padding:24px 20px;background:#121418;
         border:1px solid #23272e;border-radius:14px}
  .lab{font-size:12px;color:#7d858d;letter-spacing:2px}
  .val{margin-top:10px;font:700 46px/1 ui-monospace,Consolas,monospace;letter-spacing:10px}
  .pair{color:#e8eaed}
  .dyn{color:#5fd08a}
  .tip{margin-top:12px;font-size:12px;color:#4d535a;letter-spacing:0}
  .foot{margin-top:26px;font-size:12px;color:#4d535a}
  .dot{display:inline-block;width:7px;height:7px;border-radius:50%;
       background:#5fd08a;margin-right:7px;vertical-align:middle}
</style></head><body>
<div class="card">
  <h1>绑定这台电脑</h1>
  <div class="sub">在微信里打开「云上蓬莱（教育版）」，选择「云端添加」，输入配对码和动态确认码</div>

  <div class="block">
    <div class="lab">配对码</div>
    <div class="val pair" id="pair">------</div>
    <div class="tip">手机连的是哪台电脑</div>
  </div>

  <div class="block">
    <div class="lab">动态码</div>
    <div class="val dyn" id="dyn">------</div>
    <div class="tip" id="left">读取中…</div>
  </div>

  <div class="foot"><span class="dot"></span><span id="st">等待绑定…</span></div>
  <!--window-lifetime-->
</div>
<script>
var Q = new URLSearchParams(location.search);
var T = Q.get('t') || '';
function api(p){ return fetch(p + (p.indexOf('?') >= 0 ? '&' : '?') + 't=' + encodeURIComponent(T)).then(function(r){ return r.json(); }); }
function tick(){
  // 不要让云端冷启动阻塞本机配对码显示。后台同步会刷新绑定状态。
  api('/status').then(function(s){
    if (!s || !s.ok) throw new Error('status');
    if (s.bound) { location.reload(); return; }
    document.getElementById('pair').textContent = s.code || '------';
    document.getElementById('dyn').textContent = s.confirmCode || '------';
    var sec = s.confirmLeftSec || 0;
    document.getElementById('left').textContent =
      sec > 0 ? ('还剩 ' + Math.floor(sec/60) + ' 分 ' + (sec%60) + ' 秒，过期自动换新') : '';
    document.getElementById('st').textContent = '等待绑定…';
  }).catch(function(){
    document.getElementById('st').textContent = '连不上本地服务';
  });
}
// First load can precede the gateway's first sync. Check ownership in
// parallel so the browser can register its window without waiting for it.
if (T) api('/owner').catch(function(){});
tick(); setInterval(tick, 2000);
</script>
</body></html>"####;

#[cfg(not(windows))]
const CONSOLE_HTML: &str = r####"<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>快传 · 电脑端控制台</title>
<style>
*{box-sizing:border-box}
body{margin:0;background:#0b0c0e;color:#c6cad0;font:14px/1.6 -apple-system,"Segoe UI",system-ui,sans-serif}
header{display:flex;align-items:center;gap:12px;padding:18px 24px;border-bottom:1px solid #1d2027;position:sticky;top:0;background:#0b0c0e;z-index:9}
h1{font-size:17px;margin:0;color:#e8eaed;font-weight:600}
.ver{font-size:12px;color:#5a6068}
.pill{margin-left:auto;font-size:12px;padding:4px 12px;border-radius:99px;border:1px solid #23272e;color:#8b9199}
.pill.on{color:#5fd08a;border-color:#1e3a2a;background:#0f1a14}
.pill.off{color:#e0846f;border-color:#3a2226;background:#1a0f10}
main{padding:20px 24px;max-width:1100px}
.cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:12px;margin-bottom:24px}
.card{background:#121418;border:1px solid #1d2027;border-radius:10px;padding:14px 16px}
.card label{display:block;font-size:12px;color:#5a6068;margin-bottom:6px}
.card b{font-size:20px;color:#e8eaed;font-weight:600;word-break:break-all}
.card b.mono{font-family:ui-monospace,Consolas,monospace;font-size:16px}
h2{font-size:14px;color:#8b9199;margin:26px 0 10px;font-weight:600}
.row{display:flex;align-items:center;gap:10px;padding:10px 14px;background:#121418;border:1px solid #1d2027;border-radius:8px;margin-bottom:8px}
.row .n{color:#e8eaed}
.row .p{font-size:12px;color:#4d535a;font-family:ui-monospace,monospace;margin-left:auto;max-width:55%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.tag{font-size:11px;color:#8fb4d9;background:#151a21;border:1px solid #232b36;border-radius:5px;padding:1px 7px}
pre{background:#0e1013;border:1px solid #1d2027;border-radius:8px;padding:14px;font-family:ui-monospace,Consolas,monospace;font-size:12px;line-height:1.7;color:#8b9199;max-height:320px;overflow:auto;margin:0;white-space:pre-wrap}
button{background:#1a1f26;color:#c6cad0;border:1px solid #2c3138;border-radius:8px;padding:8px 16px;font-size:13px;cursor:pointer}
button:hover{background:#222832}
button.primary{background:#e8eaed;color:#0b0c0e;border-color:#e8eaed}
.empty{color:#4d535a;font-size:13px;padding:14px}
</style></head><body>
<header>
  <h1>快传 · 电脑控制端</h1><span class="ver" id="ver"></span>
  <span class="pill" id="state">连接中…</span>
</header>
<main>
  <!--window-lifetime-->
  <div class="cards">
    <div class="card"><label>配对码</label><b class="mono" id="code">-</b></div>
    <div class="card"><label>运行模式</label><b id="mode">-</b></div>
    <div class="card"><label>运行时长</label><b id="up">-</b></div>
    <div class="card"><label>已识别智能体</label><b id="agc">-</b></div>
  </div>

  <h2>智能体</h2>
  <div id="agents"><div class="empty">读取中…</div></div>

  <h2>设备归属</h2>
  <div class="row">
    <span class="n" id="ownTxt">查询中…</span>
    <button id="unbindBtn" style="margin-left:auto;display:none">解除绑定</button>
  </div>
  <div id="ccBox" style="display:none;margin-top:12px;padding:16px 18px;background:#10171a;border:1px solid #2b4a3a;border-radius:12px">
    <div style="font-size:12px;color:#7d858d;margin-bottom:8px">绑定确认码（在手机小程序「账号」页输入）</div>
    <div style="display:flex;align-items:baseline;gap:14px">
      <span id="ccCode" style="font:700 30px/1 ui-monospace,Consolas,monospace;letter-spacing:6px;color:#5fd08a">------</span>
      <span id="ccLeft" style="font-size:12px;color:#6b7178"></span>
    </div>
  </div>
  <div class="sub" style="font-size:12px;color:#4d535a;margin-top:6px">
    解除后这台电脑变成未归属，手机上要用配对码重新接入
  </div>

  <h2>配置文件</h2>
  <div id="cfgs"><div class="empty">读取中…</div></div>
  <div id="editorBox" style="display:none;margin-top:12px">
    <div class="row"><span class="n" id="edName">-</span><span class="p" id="edPath"></span></div>
    <textarea id="ed" style="width:100%;height:300px;background:#0e1013;border:1px solid #1d2027;border-radius:8px;padding:12px;color:#c6cad0;font:12px/1.7 ui-monospace,Consolas,monospace;resize:vertical"></textarea>
    <div style="margin-top:10px;display:flex;gap:10px">
      <button class="primary" id="saveBtn">保存到磁盘</button>
      <button id="closeBtn">关闭</button>
      <span style="font-size:12px;color:#5a6068;align-self:center" id="edHint"></span>
    </div>
  </div>

  <h2>运行日志</h2>
  <pre id="log">读取中…</pre>
  <div style="margin-top:10px"><button id="refreshLog">刷新日志</button></div>
</main>
<script>
var Q = new URLSearchParams(location.search);
var T = Q.get('t') || '';

function hdr() { return { 'X-KC-Token': T, 'Content-Type': 'application/json' }; }
function api(p, opt) {
  return fetch(p + (p.indexOf('?') >= 0 ? '&' : '?') + 't=' + encodeURIComponent(T), opt)
    .then(function (r) { return r.json(); });
}
function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
  });
}
function dur(ms) {
  var s = Math.floor(ms / 1000), d = Math.floor(s / 86400), h = Math.floor(s % 86400 / 3600),
      m = Math.floor(s % 3600 / 60), ss = s % 60;
  if (d) return d + '天' + h + '小时';
  if (h) return h + '小时' + m + '分';
  if (m) return m + '分' + ss + '秒';
  return ss + '秒';
}

// 轮询刷新时别整块重写 DOM —— 3 秒一次 innerHTML 会让整页闪烁，
// 也会把鼠标停留/滚动位置打回原样。只有内容真的变了才写。
function setText(id, txt) {
  var el = document.getElementById(id);
  if (!el) return;
  if (el.__t === txt) return;
  el.__t = txt;
  el.textContent = txt;
}
function setHTML(id, html) {
  var el = document.getElementById(id);
  if (!el) return;
  if (el.__h === html) return;
  el.__h = html;
  el.innerHTML = html;
}

function loadStatus() {
  api('/status').then(function (s) {
    if (!s || !s.ok) { setText('state', '需配对码'); return; }
    setText('ver', 'v' + s.version);
    setText('code', s.code || '-');
    setText('mode', s.modeLabel || s.mode);
    setText('up', dur(s.uptimeMs));
    setText('agc', String((s.agents || []).length));
    var st = document.getElementById('state');
    // 状态药丸：能真的连上才算「已连接」。
    // 云端模式看 gateway；局域网模式看「有没有非本机的请求进来过」（lanLastSec）。
    var lanAgo = (typeof s.lanLastSec === 'number') ? s.lanLastSec : -1;
    if (s.gateway) {
      setText('state', '云端已连接');
      st.className = 'pill on';
    } else if (lanAgo >= 0) {
      setText('state', '局域网可用 · ' + (lanAgo < 60 ? (lanAgo + ' 秒前连过') : (Math.floor(lanAgo / 60) + ' 分钟前连过')));
      st.className = 'pill on';
    } else {
      setText('state', '等手机连进来');
      st.className = 'pill off';
    }

    var box = document.getElementById('agents');
    if (!s.agents || !s.agents.length) { setHTML('agents', '<div class="empty">没扫到已知智能体</div>'); return; }
    var html = s.agents.map(function (a) {
      return '<div class="row"><span class="n">' + esc(a.name) + '</span>' +
             '<span class="tag">' + esc(a.version || '未知') + '</span>' +
             '<span class="p" title="' + esc(a.path) + '">' + esc(a.path) + '</span></div>';
    }).join('');
    setHTML('agents', html);
  }).catch(function () {
    document.getElementById('state').textContent = '连不上服务';
    document.getElementById('state').className = 'pill off';
  });
}

function loadOwner() {
  api('/owner').then(function (r) {
    var el = document.getElementById('ownTxt');
    var btn = document.getElementById('unbindBtn');
    var ccBox = document.getElementById('ccBox');
    if (!r || !r.ok) { el.textContent = '查询失败'; return; }
    if (r.bound) {
      el.textContent = '已绑定：' + (r.owner || '某个账号');
      btn.style.display = 'inline-block';
      if (ccBox) ccBox.style.display = 'none';
    } else {
      if (el.textContent !== (r.note || '未绑定任何账号')) el.textContent = r.note || '未绑定任何账号';
      btn.style.display = 'none';
      // 没绑定时把确认码摆出来 —— 之前只打印在启动窗口里，
      // 窗口一关就再也找不到，用户只能干瞪眼。
      // 要不要整页退回绑定页，交给 loadConfirm 判断（它手上有 /status.mode）。
      if (ccBox && ccBox.style.display !== 'block') ccBox.style.display = 'block';
    }
  }).catch(function () {
    document.getElementById('ownTxt').textContent = '查询失败（需要云端模式）';
  });
}

// 确认码和剩余时间从 /status 拿（10 分钟一换，到点自动变）
function loadConfirm() {
  api('/status').then(function (s) {
    var box = document.getElementById('ccBox');
    var code = document.getElementById('ccCode');
    var left = document.getElementById('ccLeft');
    if (!box || !code) return;
    if (s.bound) { box.style.display = 'none'; return; }
    // 云端模式下没绑定就整页退回「绑定页」：这里什么都点不动，
    // 留着只会让人以为坏了。刷新后服务端会给 BIND_HTML，不会来回跳。
    if (s.mode === 'gw') {
      // 以前这里直接 location.reload()：云端没绑定/连不上时每 3 秒重载一次，
      // 页面就像在闪。现在只提示一次，不再重载。
      if (ccBox) ccBox.style.display = 'block';
      if (code) code.textContent = '------';
      if (left) left.textContent = '云端还没连上：这次按局域网启动就能用（launch.cmd 已默认 --lan）';
      return;
    }
    box.style.display = 'block';
    if (code.textContent !== (s.confirmCode || '------')) code.textContent = s.confirmCode || '------';
    var sec = s.confirmLeftSec || 0;
    left.textContent = sec > 0
      ? ('还剩 ' + Math.floor(sec / 60) + ' 分 ' + (sec % 60) + ' 秒，过期自动换新')
      : '';
  }).catch(function () {});
}
document.getElementById('unbindBtn').onclick = function () {
  if (!confirm('解除这台电脑的绑定？手机上需要用配对码重新接入。')) return;
  api('/unbind', { method: 'POST', headers: hdr(), body: '{}' }).then(function (r) {
    if (r && r.ok) { alert('已解除绑定'); loadOwner(); }
    else { alert('失败：' + ((r && r.error) || '未知')); }
  });
};

function loadCfgs() {
  api('/configs').then(function (r) {
    var box = document.getElementById('cfgs');
    if (!r || !r.ok || !r.list || !r.list.length) { box.innerHTML = '<div class="empty">没有可编辑的配置</div>'; return; }
    box.innerHTML = r.list.map(function (c, i) {
      return '<div class="row" style="cursor:pointer" data-i="' + i + '">' +
        '<span class="n">' + esc(c.agent) + ' · ' + esc(c.label) + '</span>' +
        '<span class="tag">' + (c.exists ? Math.round(c.size / 1024 * 10) / 10 + ' KB' : '不存在') + '</span>' +
        '<span class="p" title="' + esc(c.path) + '">' + esc(c.path) + '</span></div>';
    }).join('');
    Array.prototype.forEach.call(box.querySelectorAll('.row'), function (el) {
      el.onclick = function () { openCfg(r.list[+el.getAttribute('data-i')]); };
    });
  }).catch(function () { });
}

var CUR = null;
function openCfg(c) {
  CUR = c;
  api('/config_read', { method: 'POST', headers: hdr(), body: JSON.stringify({ id: c.id }) })
    .then(function (r) {
      if (!r || !r.ok) { alert(r && r.error || '读取失败'); return; }
      document.getElementById('editorBox').style.display = 'block';
      document.getElementById('edName').textContent = c.agent + ' · ' + c.label;
      document.getElementById('edPath').textContent = c.path;
      document.getElementById('ed').value = r.content || '';
      document.getElementById('edHint').textContent = r.masked
        ? '含密钥字段已打码（__KC_MASKED__），保存时会自动换回原值' : '';
    });
}
document.getElementById('saveBtn').onclick = function () {
  if (!CUR) return;
  if (!confirm('保存到 ' + CUR.path + '？会先备份一份原文件。')) return;
  api('/config_write', {
    method: 'POST', headers: hdr(),
    body: JSON.stringify({ id: CUR.id, content: document.getElementById('ed').value })
  }).then(function (r) {
    if (r && r.ok) { alert('已保存' + (r.backup ? '\n备份：' + r.backup : '')); loadCfgs(); }
    else { alert('写入失败：' + ((r && r.error) || '未知')); }
  });
};
document.getElementById('closeBtn').onclick = function () {
  document.getElementById('editorBox').style.display = 'none';
  CUR = null;
};

function loadLog() {
  api('/log').then(function (r) {
    var lg = document.getElementById('log');
    var txt = (r && r.text) || '（没有日志）';
    if (lg.__t !== txt) { var atBottom = (lg.scrollTop + lg.clientHeight) >= (lg.scrollHeight - 8); lg.__t = txt; lg.textContent = txt; if (atBottom) lg.scrollTop = lg.scrollHeight; }
  }).catch(function () { document.getElementById('log').textContent = '（读取失败）'; });
}
document.getElementById('refreshLog').onclick = loadLog;

loadStatus(); loadCfgs(); loadLog(); loadOwner(); loadConfirm();
setInterval(loadStatus, 3000);
setInterval(loadConfirm, 3000);
setInterval(loadLog, 5000);
</script>
</body></html>"####;

static SESSION_CWD: Mutex<Option<String>> = Mutex::new(None);

fn get_cwd() -> String {
    SESSION_CWD.lock().ok().and_then(|g| g.clone()).unwrap_or_default()
}
fn set_cwd(v: &str) {
    if let Ok(mut g) = SESSION_CWD.lock() { *g = Some(v.to_string()); }
}
const MAX_OUT: usize = 8192;

#[derive(Clone)]
struct Config {
    port: u16,
    token: String,
    lan: bool,
    unsafe_mode: bool,
    timeout_ms: u64,
    // 云模式
    cloud: bool,
    env_id: String,
    api_key: String,
    device_code: String,
    project: String,
    gw: bool,
    gw_url: String,
    // 云端轮询频率：
    //   false（默认）= 省额度。hold 5 秒 + 每次之间再等 5 秒，空转约 6 次/分钟；
    //                  一旦发现云端有活儿，自动切 8 轮 2 秒快轮询，之后回落。
    //   true（--fast）= 老行为。hold 2 秒、心跳 12 秒，响应最快但调用最多。
    gw_fast: bool,
}

#[derive(Clone)]
struct AgentInfo {
    name: String,
    exe: String,
    path: String,
    version: String,
    // 能不能真的对话（装了 ≠ 能用）：Ollama 要服务在跑、dsh 只有交互式
    ok: bool,
    note: String,
}

#[derive(Clone)]
struct App {
    cfg: Arc<Config>,
    agents: Arc<Mutex<Vec<AgentInfo>>>,
    #[cfg(not(windows))]
    windows: Option<Arc<console_lifetime::Windows>>,
}

fn klog(msg: &str) {
    use std::io::Write;
    let path = std::env::current_exe().ok()
        .and_then(|p| p.parent().map(|d| d.join("gw.log")));
    if let Some(p) = path {
        if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(p) {
            let _ = writeln!(f, "{}", msg);
        }
    }
}

fn main() {
    // Local-only diagnostics: never open a listener or contact the relay.
    if env::args().nth(1).as_deref() == Some("--check-codex") {
        std::process::exit(codex_cli::check());
    }
    #[cfg(windows)]
    unsafe {
        // 关键：本进程不能持有控制台，否则子进程会继承它而不是伪终端
        pty::FreeConsole();
        // 无论什么启动方式（双击 exe / 双击启动器 cmd / 命令行），都把
        // stdout/stderr 指向 exe 同目录的 run.log：
        //  - 双击启动器时，cmd 窗口几秒后关闭，挂在它上面的 stdout 句柄失效，
        //    第一次 println! 就写失败 panic，进程悄悄消失——这就是
        //    「双击启动后几秒就退出、控制台打不开」的根因；
        //  - run.log 超 4MB 自动轮换；用户的真正界面是自动弹出的网页控制台。
        let dir = std::env::current_exe()
            .ok()
            .and_then(|p| p.parent().map(|d| d.to_path_buf()))
            .unwrap_or_default();
        let log = dir.join("run.log");
        if std::fs::metadata(&log).map(|m| m.len() > 4_000_000).unwrap_or(false) {
            let _ = std::fs::remove_file(&log);
        }
        if let Ok(f) = std::fs::OpenOptions::new().create(true).append(true).open(&log) {
            let h = std::os::windows::io::AsRawHandle::as_raw_handle(&f);
            pty::SetStdHandle(0xFFFF_FFF5, h as _); // STD_OUTPUT_HANDLE
            pty::SetStdHandle(0xFFFF_FFF4, h as _); // STD_ERROR_HANDLE
            // 文件句柄必须活得和进程一样长，故意泄漏
            std::mem::forget(f);
        }
    }
    let mut cfg = Config {
        port: 8765,
        token: String::new(),
        lan: false,
        unsafe_mode: false,
        timeout_ms: 60000,
        cloud: false,
        env_id: String::from("eval-lifecycle-d7gf433u22f6c2405"),
        api_key: String::new(),
        device_code: String::new(),
        project: String::new(),
        gw: false,
        gw_url: String::new(),
        gw_fast: false,
    };

    let args: Vec<String> = env::args().skip(1).collect();
    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--port" => {
                if i + 1 < args.len() {
                    cfg.port = args[i + 1].parse().unwrap_or(8765);
                    i += 1;
                }
            }
            "--token" => {
                if i + 1 < args.len() {
                    cfg.token = args[i + 1].clone();
                    i += 1;
                }
            }
            "--lan" => cfg.lan = true,
            "--unsafe" => cfg.unsafe_mode = true,
            "--fast" => cfg.gw_fast = true,
            "--cloud" => cfg.cloud = true,
            "--env" => {
                if i + 1 < args.len() {
                    cfg.env_id = args[i + 1].clone();
                    i += 1;
                }
            }
            "--apikey" => {
                if i + 1 < args.len() {
                    cfg.api_key = args[i + 1].clone();
                    i += 1;
                }
            }
            "--code" => {
                if i + 1 < args.len() {
                    cfg.device_code = args[i + 1].clone();
                    i += 1;
                }
            }
            "--gw" => {
                cfg.gw = true;
                if i + 1 < args.len() {
                    cfg.gw_url = args[i + 1].clone();
                    i += 1;
                }
            }
            "--project" => {
                if i + 1 < args.len() {
                    cfg.project = args[i + 1].clone();
                    i += 1;
                }
            }
            "--help" | "-h" => {
                print_help();
                return;
            }
            other => {
                eprintln!("未知参数: {}", other);
                print_help();
                return;
            }
        }
        i += 1;
    }

    // 在控制台和网关分线程之前只生成一次，避免首次启动各自拿到不同的码。
    (cfg.device_code, cfg.token) = pairing_values(
        cfg.device_code, cfg.token, read_trim(&exe_dir().join(".device-code"))
    );

    START_MS.store(now_ms() as u64, std::sync::atomic::Ordering::Relaxed);

    // 开箱即用：不带任何模式参数时默认走云网关模式（自带默认网关地址）。
    // 否则双击 exe 会进入只有本机能访问的本地模式，手机根本连不上。
    // 显式给了 --lan 就是「我不连云端」，不能再把 gw 打开：
    // 那会让 --lan 偷偷带着云端轮询跑，白烧云函数额度，也会误触「未绑定」闸门。
    if !cfg.gw && !cfg.cloud && !cfg.lan {
        cfg.gw = true;
        // 控制台线程在 run_gateway 之前就克隆了 cfg，网关地址要在这里补齐，
        // 否则控制台会显示 mode=local、gateway 为空
        cfg.gw_url = DEFAULT_GW.to_string();
    }

    if cfg.gw {
        // 云端模式也要有个本地控制台：一个进程干两件事，
        // 手机走云端中转，主人在电脑上打开网页看状态。
        {
            // 云端模式下同时监听 0.0.0.0：手机在同一 WiFi 就直连，
            // 不在同一网才走云端中转。两条路并存，谁快走谁。
            let addr = format!("0.0.0.0:{}", cfg.port);
            // 先确认端口归属，再启动任何云端请求，避免重复启动时重新登记设备。
            let listener = match TcpListener::bind(&addr) {
                Ok(listener) => listener,
                Err(e) => {
                    #[cfg(windows)]
                    {
                        if e.kind() == std::io::ErrorKind::AddrInUse || e.kind() == std::io::ErrorKind::PermissionDenied {
                            if console_reopen::request(cfg.port) {
                                println!("  已通知正在运行的快传重新打开控制台");
                                return;
                            }
                            if console_reopen::legacy(&cfg) {
                                console_reopen::alert("旧版快传正在运行。请先退出旧版，再启动本机控制台。");
                                return;
                            }
                        }
                        console_reopen::alert(&format!(
                            "无法启动快传：端口 {} 不可用。\n未确认该端口属于本机同一台快传设备。请检查是否有其他版本或程序正在占用。\n\n{}",
                            cfg.port, e
                        ));
                    }
                    println!("  ! 无法监听端口 {}：{}", cfg.port, e);
                    std::process::exit(1);
                }
            };
            let windows = Arc::new(console_lifetime::Windows::new());
            let app = App {
                cfg: Arc::new(cfg.clone()),
                agents: Arc::new(Mutex::new(Vec::new())),
                #[cfg(not(windows))]
                windows: Some(windows.clone()),
            };
            #[cfg(windows)]
            let console = native_console::Launcher::new(windows.clone(),
                cfg.device_code.clone(), cfg.port, app.agents.clone(), false);
            let app_probe = app.clone();
            thread::spawn(move || {
                let list = detect_agents();
                *app_probe.agents.lock().unwrap() = list;
            });
            thread::spawn(move || {
                for s in listener.incoming().flatten() {
                    let a = app.clone();
                    thread::spawn(move || handle_conn(s, a));
                }
            });
            console_lifetime::watch(windows.clone());
            #[cfg(windows)]
            {
                let reopen = console.clone();
                console_reopen::listen(cfg.port, move || reopen.open());
                console.open();
            }
            #[cfg(not(windows))]
            try_app_browser(&format!("http://127.0.0.1:{}/?t={}", cfg.port, cfg.token));
        }
        run_gateway(cfg);
        return;
    }

    if cfg.cloud {
        run_cloud(cfg);
        return;
    }

    let host = if cfg.lan { "0.0.0.0" } else { "127.0.0.1" };
    let addr = format!("{}:{}", host, cfg.port);

    let cfg = Arc::new(cfg);

    println!("==============================================");
    println!("  快传 · 电脑控制端  v{}", VERSION);
    println!("==============================================");
    println!("  监听地址 : {}", if cfg.lan { format!("http://<本机局域网IP>:{}", cfg.port) } else { format!("http://127.0.0.1:{}", cfg.port) });
    println!("  配对码   : {}", cfg.token);
    println!("  危险命令 : {}", if cfg.unsafe_mode { "不拦截（--unsafe）" } else { "拦截" });
    if !cfg.lan {
        println!();
        println!("  提示：手机要连同一台电脑，加 --lan 参数重启，让监听地址变成 0.0.0.0");
        println!("        并在 Windows 防火墙里放行 TCP {} 端口。", cfg.port);
    }
    println!();

    let listener = match TcpListener::bind(&addr) {
        Ok(l) => l,
        Err(e) => {
            #[cfg(windows)]
            {
                if e.kind() == std::io::ErrorKind::AddrInUse || e.kind() == std::io::ErrorKind::PermissionDenied {
                    if console_reopen::request(cfg.port) {
                        println!("  已通知正在运行的快传重新打开控制台");
                        return;
                    }
                }
            }
            eprintln!("绑定 {} 失败: {}", addr, e);
            eprintln!("端口可能被占用，试试 --port 其他端口");
            return;
        }
    };

    if let Ok(ip) = local_ip() {
        println!("  局域网地址: http://{}:{}", ip, cfg.port);
        println!("  在手机小程序里填这个地址 + 配对码 {}", cfg.token);
        println!();
    }

    let app = App {
        cfg: cfg.clone(),
        agents: Arc::new(Mutex::new(Vec::new())),
        #[cfg(not(windows))]
        windows: None,
    };

    // 局域网模式同样有原生桌面控制台（设备概览 / 智能体 / 运行日志），
    // 关闭窗口由 console_lifetime 退出进程（与网关模式保持一致）。
    #[cfg(windows)]
    {
        let windows = Arc::new(console_lifetime::Windows::new());
        let console = native_console::Launcher::new(
            windows.clone(),
            cfg.token.clone(),
            cfg.port,
            app.agents.clone(),
            true,
        );
        console_lifetime::watch(windows.clone());
        let reopen = console.clone();
        console_reopen::listen(cfg.port, move || reopen.open());
        console.open();
    }

    // --lan 时再起一个 IPv6 监听：Rust 在 Windows 上绑 "[::]" 默认 v6only，
    // 所以 IPv4 仍走上面的监听，这里单独接 IPv6（手机用公网 IPv6 直连）。
    if cfg.lan {
        match TcpListener::bind(format!("[::]:{}", cfg.port)) {
            Ok(l6) => {
                let app6 = app.clone();
                thread::spawn(move || {
                    for s in l6.incoming().flatten() {
                        let a = app6.clone();
                        thread::spawn(move || handle_conn(s, a));
                    }
                });
                println!("  IPv6 监听: [::]:{}", cfg.port);
                println!();
            }
            Err(_) => {
                println!("  提示：本机 IPv6 监听未开启（不影响局域网 IPv4 直连）");
                println!();
            }
        }
    }

    // 后台探测 Agent，不阻塞启动
    let app2 = app.clone();
    thread::spawn(move || {
        let list = detect_agents();
        println!("  已识别 Agent: {}", if list.is_empty() {
            "（无）".to_string()
        } else {
            list.iter().map(|a| format!("{} {}", a.name, a.version)).collect::<Vec<_>>().join(" / ")
        });
        println!();
        println!("  等待小程序连接…  (Ctrl+C 退出)");
        println!("==============================================");
        *app2.agents.lock().unwrap() = list;
    });

    // 绑定状态不在这里预查：改由第一次访问 "/" 时当场问云端（见 GET / 路由），
    // 这样既不用额外的启动延迟，也不会因为轮询线程还没回来就先闪一页。

    for stream in listener.incoming() {
        match stream {
            Ok(s) => {
                let a = app.clone();
                thread::spawn(move || handle_conn(s, a));
            }
            Err(_) => continue,
        }
    }
}

fn print_help() {
    println!("快传 · 电脑控制端 v{}", VERSION);
    println!("  --port <端口>     默认 8765");
    println!("  --token <配对码>  默认随机 6 位");
    println!("  --cloud           云开发直连模式");
    println!("  --gw <url>        云函数网关模式（推荐）");
    println!("  --lan             监听 0.0.0.0，允许手机/局域网访问");
    println!("  --unsafe          不拦截危险命令");
    println!("  --fast            云端轮询用高频率（响应快、调用多；默认是省额度模式）");
}

fn pairing_values(explicit: String, token: String, saved: Option<String>) -> (String, String) {
    let code = if explicit.is_empty() {
        saved.filter(|s| !s.is_empty()).unwrap_or_else(gen_token)
    } else {
        explicit
    };
    let token = if token.is_empty() { code.clone() } else { token };
    (code, token)
}

fn gen_token() -> String {
    let seed = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let pid = std::process::id() as u128;
    let mut v = seed ^ (pid << 32);
    let mut s = String::new();
    for _ in 0..6 {
        s.push(char::from(b'0' + (v % 10) as u8));
        v /= 10;
        v = v.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
    }
    s
}

fn local_ip() -> Result<String, ()> {
    // 不依赖外部 crate：连一个公网地址拿本机出口 IP（UDP 不实际发包）
    use std::net::UdpSocket;
    let sock = UdpSocket::bind("0.0.0.0:0").map_err(|_| ())?;
    sock.connect("8.8.8.8:80").map_err(|_| ())?;
    let ip = sock.local_addr().map_err(|_| ())?.ip().to_string();
    if ip.starts_with("127.") {
        return Err(());
    }
    Ok(ip)
}

// ---------------- HTTP ----------------

/// 手机（非本机）最近一次连过来的时间戳；0 表示从没连过
static LAST_LAN_CLIENT: Mutex<u64> = Mutex::new(0);

/// 手机最近一次连过来是几秒前；从没连过返回 -1
fn lan_last_sec() -> i64 {
    let t = LAST_LAN_CLIENT.lock().map(|g| *g).unwrap_or(0);
    if t == 0 {
        return -1;
    }
    let now = now_ms() as u64;
    if now >= t {
        ((now - t) / 1000) as i64
    } else {
        0
    }
}

fn handle_conn(mut stream: TcpStream, app: App) {
    let _ = stream.set_read_timeout(Some(Duration::from_secs(10)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(30)));

    // 记一下「手机最近一次连过来的时间」：本机（127.0.0.1）来的请求是控制台自己的轮询，
    // 不算；局域网地址来的才算手机/别的机器连过来了。控制台据此显示「局域网可用」。
    if let Ok(peer) = stream.peer_addr() {
        let ip = peer.ip();
        if !ip.is_loopback() {
            if let Ok(mut t) = LAST_LAN_CLIENT.lock() {
                *t = now_ms() as u64;
            }
        }
    }

    let mut buf = Vec::new();
    let mut tmp = [0u8; 4096];
    let mut header_end = 0usize;

    loop {
        match stream.read(&mut tmp) {
            Ok(0) => break,
            Ok(n) => {
                buf.extend_from_slice(&tmp[..n]);
                if let Some(p) = find_sub(&buf, b"\r\n\r\n") {
                    header_end = p + 4;
                    break;
                }
                if buf.len() > 65536 {
                    break;
                }
            }
            Err(_) => break,
        }
    }
    if header_end == 0 {
        return;
    }

    let head = String::from_utf8_lossy(&buf[..header_end]).to_string();
    let mut lines = head.split("\r\n");
    let first = lines.next().unwrap_or("");
    let mut parts = first.split_whitespace();
    let method = parts.next().unwrap_or("").to_string();
    let path_full = parts.next().unwrap_or("/").to_string();
    let path = path_full.split('?').next().unwrap_or("/").to_string();

    let mut content_len = 0usize;
    let mut token_hdr = String::new();
    let mut origin = String::new();
    let mut cookie = String::new();
    for l in lines {
        let lower = l.to_ascii_lowercase();
        if lower.starts_with("content-length:") {
            content_len = l[15..].trim().parse().unwrap_or(0);
        } else if lower.starts_with("x-kc-token:") {
            token_hdr = l[11..].trim().to_string();
        } else if lower.starts_with("origin:") {
            origin = l[7..].trim().to_string();
        } else if lower.starts_with("cookie:") {
            cookie = l[7..].trim().to_string();
        }
    }
    let _ = (origin, cookie);

    // 读 body
    let mut body = buf[header_end..].to_vec();
    while body.len() < content_len {
        match stream.read(&mut tmp) {
            Ok(0) => break,
            Ok(n) => body.extend_from_slice(&tmp[..n]),
            Err(_) => break,
        }
    }
    let body_str = String::from_utf8_lossy(&body).to_string();
    let sid = json_str(&body_str, "sid").or_else(|| {
        path_full.split('?').nth(1).and_then(|q| q.split('&')
            .find_map(|kv| kv.strip_prefix("sid=").map(str::to_string)))
    }).unwrap_or_else(|| "main".to_string());

    if method == "OPTIONS" {
        respond(&mut stream, 204, "", "text/plain");
        return;
    }

    // 控制台页面本身不需要配对码，但它的 API 需要。
    // 配对码也可以从 URL 的 ?t= 传进来，方便直接点开链接。
    if token_hdr.is_empty() {
        if let Some(qs) = path_full.split('?').nth(1) {
            for kv in qs.split('&') {
                if let Some(v) = kv.strip_prefix("t=") {
                    token_hdr = v.to_string();
                }
            }
        }
    }
    let need_token = path != "/ping" && path != "/" && path != "/favicon.ico";
    if need_token && token_hdr != app.cfg.token {
        respond(&mut stream, 401, &format!("{{\"ok\":false,\"error\":\"token mismatch\",\"needToken\":true}}"), "application/json");
        return;
    }

    #[cfg(windows)]
    if matches!(path.as_str(), "/" | "/console/window") {
        respond(&mut stream, 404, "", "text/plain");
        return;
    }
    #[cfg(not(windows))]
    if path == "/console/window" {
        if method == "GET" && stream.peer_addr().is_ok_and(|a| a.ip().is_loopback()) {
            if let Some(windows) = &app.windows {
                console_lifetime::serve(stream, windows);
                return;
            }
        }
        respond(&mut stream, 403, "Local console only", "text/plain");
        return;
    }

    // 云端模式下「没绑账号」就不许干活。
    // 否则手机解绑之后，只要它还记着配对码和局域网地址，直连照样能执行命令 ——
    // 解绑等于没解。放行的那几个是绑定流程必需的（探活、查归属、拿确认码）。
    // --lan 调试模式不适用：那种模式本来就没有账号体系。
    if app.cfg.gw && !app.cfg.lan && !*IS_BOUND.lock().unwrap_or_else(|e| e.into_inner()) {
        let allowed = matches!(path.as_str(),
            "/ping" | "/status" | "/owner" | "/" | "/favicon.ico" | "/session_close");
        if !allowed {
            respond(&mut stream, 403,
                "{\"ok\":false,\"error\":\"这台电脑还没绑定账号：控制台上有配对码和动态码，绑好再用\"}",
                "application/json");
            return;
        }
    }

    match (method.as_str(), path.as_str()) {
        // 这台电脑归谁 —— 控制台上显示
        // 调试用：倒出常驻 Shell 的原始输出流
        // 当前活着哪些执行会话（多开用）
        ("GET", "/sessions") => {
            let items: Vec<String> = terminal_sessions::list()
                .into_iter()
                .map(|(sid, sh)| format!("{{\"sid\":\"{}\",\"shell\":\"{}\"}}", esc(&sid), esc(&sh)))
                .collect();
            let body = format!("{{\"ok\":true,\"sessions\":[{}]}}", items.join(","));
            respond(&mut stream, 200, &body, "application/json");
        }
        // 关掉一个会话，别的 sid 不受影响
        ("POST", "/session_close") => {
            let sid = json_str(&body_str, "sid").unwrap_or_default();
            if sid.trim().is_empty() || sid.trim() == "main" {
                respond(&mut stream, 400, "{\"ok\":false,\"error\":\"不能关闭 main\"}", "application/json");
                return;
            }
            close_session(sid.trim());
            if let Err(e) = terminal_sessions::close(sid.trim()) {
                respond(&mut stream, 400, &format!("{{\"ok\":false,\"error\":\"{}\"}}", esc(&e)), "application/json");
                return;
            }
            respond(&mut stream, 200, "{\"ok\":true}", "application/json");
        }
        // 局域网切换终端环境：记下选择并丢弃当前会话，下次取屏时会用新 shell 重建
        ("POST", "/shell") => {
            let sh = json_str(&body_str, "shell").unwrap_or_default();
            let sh = sh.trim().to_lowercase();
            if !["gitbash", "cmd", "powershell"].contains(&sh.as_str()) {
                respond(&mut stream, 400, "{\"ok\":false,\"error\":\"unknown shell\"}", "application/json");
                return;
            }
            if let Err(e) = terminal_sessions::set_shell(&sid, &sh) {
                respond(&mut stream, 400, &format!("{{\"ok\":false,\"error\":\"{}\"}}", esc(&e)), "application/json");
                return;
            }
            if sid == "main" {
                if let Ok(mut g) = TERM_SHELL.lock() { *g = Some(sh.clone()); }
            }
            klog(&format!("    [term] 局域网 /shell 切到 {}", sh));
            let body = format!("{{\"ok\":true,\"shell\":\"{}\"}}", sh);
            respond(&mut stream, 200, &body, "application/json");
        }
        ("GET", "/shell") => {
            let cur = terminal_sessions::list().into_iter().find(|(id, _)| id == &sid).map(|(_, sh)| sh)
                .or_else(|| TERM_SHELL
                .lock()
                .ok()
                .and_then(|q| q.clone())
                .or_else(|| CUR_SHELL.lock().ok().and_then(|q| q.clone())))
                .unwrap_or_else(|| String::from("gitbash"));
            let body = format!("{{\"ok\":true,\"shell\":\"{}\",\"shells\":{}}}", esc(&cur), shells_json());
            respond(&mut stream, 200, &body, "application/json");
        }
        ("GET", "/raw") => {
            let s = if let Ok(g) = TERM.lock() {
                match g.as_ref() {
                    Some(ts) => ts.raw.lock().map(|r| r.clone()).unwrap_or_default(),
                    None => String::from("<无会话>"),
                }
            } else {
                String::from("<锁失败>")
            };
            let tail = tail_bytes(&s, 3000);
            let body = format!("{{\"ok\":true,\"len\":{},\"raw\":\"{}\"}}", s.len(), esc(tail));
            respond(&mut stream, 200, &body, "application/json");
        }
        // ---------------- 智能体独立会话（P1：和终端各占一块屏）----------------
        ("GET", "/agent/screen") => {
            let (q, t) = agent_newest();
            // state 只看会话在不在（以前看的是「记过的命令」，
            // 会话被关掉后还一直报 live，客户端以为连着，发消息才报错）
            let live = ATERM.lock().map(|g| g.is_some()).unwrap_or(false);
            let cmd = AGENT_CMD.lock().ok().and_then(|x| x.clone()).unwrap_or_default();
            let body = format!(
                "{{\"ok\":true,\"seq\":{},\"cols\":{},\"rows\":{},\"state\":\"{}\",\"cmd\":\"{}\",\"screen\":\"{}\"}}",
                q, TERM_COLS, TERM_ROWS, if live { "live" } else { "idle" }, esc(&cmd), esc(&t)
            );
            respond(&mut stream, 200, &body, "application/json");
        }
        // ---- 结构化事件通道：claude -p --output-format stream-json ----
        // 不再从 VT 屏幕里刮文本。stdout 每行就是一个 JSON 事件，
        // 我们只按序存下来，由小程序自己 JSON.parse 后渲染。
        ("POST", "/agent/run") => {
            let text = json_str(&body_str, "text").unwrap_or_default();
            let agent = json_str(&body_str, "agent").unwrap_or_default();
            if text.trim().is_empty() {
                respond(&mut stream, 400, "{\"ok\":false,\"error\":\"empty text\"}", "application/json");
            } else {
                match agent_run_start(&text, &agent) {
                    Ok(()) => respond(&mut stream, 200, "{\"ok\":true}", "application/json"),
                    Err(e) => {
                        let body = format!("{{\"ok\":false,\"error\":\"{}\"}}", esc(&e));
                        respond(&mut stream, 409, &body, "application/json");
                    }
                }
            }
        }
        ("GET", p2) if p2.starts_with("/agent/events") => {
            let since: u64 = path_full
                .split('?')
                .nth(1)
                .unwrap_or("")
                .split('&')
                .find_map(|kv| kv.strip_prefix("since="))
                .and_then(|v| v.parse().ok())
                .unwrap_or(0);
            let (now, busy, items) = agent_events_since(since);
            let mut arr = String::new();
            for (seq, line) in items {
                if !arr.is_empty() {
                    arr.push(',');
                }
                arr.push_str(&format!("{{\"seq\":{},\"line\":\"{}\"}}", seq, esc(&line)));
            }
            let body = format!(
                "{{\"ok\":true,\"now\":{},\"busy\":{},\"events\":[{}]}}",
                now, busy, arr
            );
            respond(&mut stream, 200, &body, "application/json");
        }
        ("POST", "/agent/start") => {
            let cmd = json_str(&body_str, "cmd").unwrap_or_default();
            agent_pty_reset();
            match ensure_agent_term(&cmd) {
                Ok(()) => respond(&mut stream, 200, "{\"ok\":true}", "application/json"),
                Err(e) => {
                    let body = format!("{{\"ok\":false,\"error\":\"{}\"}}", esc(&e));
                    respond(&mut stream, 500, &body, "application/json");
                }
            }
        }
        ("POST", "/agent/input") => {
            let text = json_str(&body_str, "text").unwrap_or_default();
            if text.is_empty() {
                respond(&mut stream, 400, "{\"ok\":false,\"error\":\"empty text\"}", "application/json");
            } else {
                match agent_input(&text) {
                    Ok(()) => respond(&mut stream, 200, "{\"ok\":true}", "application/json"),
                    Err(e) => {
                        let body = format!("{{\"ok\":false,\"error\":\"{}\"}}", esc(&e));
                        respond(&mut stream, 500, &body, "application/json");
                    }
                }
            }
        }
        ("POST", "/agent/stop") => {
            agent_pty_reset();
            respond(&mut stream, 200, "{\"ok\":true}", "application/json");
        }
        // ---------------- 局域网流式终端（v1.7 增量通道）----------------
        // 整屏快照：手机进终端页先取这一帧，之后用 /events 增量追。
        ("GET", "/screen") => {
            if let Err(e) = terminal_sessions::open(&sid) {
                respond(&mut stream, 400, &format!("{{\"ok\":false,\"error\":\"{}\"}}", esc(&e)), "application/json");
                return;
            }
            let (q, t) = terminal_sessions::snapshot(&sid).unwrap_or_default();
            let body = format!(
                "{{\"ok\":true,\"sessionProtocol\":1,\"running\":{},\"seq\":{},\"cols\":{},\"rows\":{},\"screen\":\"{}\"}}",
                terminal_sessions::running(&sid), q, TERM_COLS, TERM_ROWS, esc(&t)
            );
            respond(&mut stream, 200, &body, "application/json");
        }
        // 按键：原样写进 ConPTY。\r 是回车，方向键是 \x1b[A —— 不要替客户端补换行。
        ("POST", "/input") => {
            let text = json_str(&body_str, "text").unwrap_or_default();
            if text.is_empty() {
                respond(&mut stream, 400, "{\"ok\":false,\"error\":\"empty text\"}", "application/json");
                return;
            }
            match terminal_sessions::input(&sid, &text) {
                Ok(_) => respond(&mut stream, 200, "{\"ok\":true}", "application/json"),
                Err(e) => {
                    let body = format!("{{\"ok\":false,\"error\":\"{}\"}}", esc(&e));
                    respond(&mut stream, 500, &body, "application/json");
                }
            }
        }
        ("POST", "/session_restart") => {
            let sh = terminal_sessions::list().into_iter().find(|(id, _)| id == &sid)
                .map(|(_, sh)| sh).unwrap_or_else(exec_shell_kind);
            match terminal_sessions::set_shell(&sid, &sh) {
                Ok(()) => respond(&mut stream, 200, "{\"ok\":true}", "application/json"),
                Err(e) => respond(&mut stream, 400, &format!("{{\"ok\":false,\"error\":\"{}\"}}", esc(&e)), "application/json"),
            }
        }
        // SSE：一条长连接，逐帧推整屏快照；?since=<seq> 断线续传
        ("GET", "/events") => {
            let mut since: u64 = 0;
            if let Some(qs) = path_full.split('?').nth(1) {
                for kv in qs.split('&') {
                    if let Some(v) = kv.strip_prefix("since=") {
                        since = v.parse().unwrap_or(0);
                    }
                }
            }
            if let Err(e) = terminal_sessions::open(&sid) {
                let body = format!("{{\"ok\":false,\"error\":\"{}\"}}", esc(&e));
                respond(&mut stream, 500, &body, "application/json");
                return;
            }
            // 响应头手写：这条连接要一直挂着，respond() 会算 Content-Length 然后收尾
            let head = "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream; charset=utf-8\r\n\
                        Cache-Control: no-cache, no-transform\r\nConnection: keep-alive\r\n\
                        X-Accel-Buffering: no\r\nAccess-Control-Allow-Origin: *\r\n\r\n";
            if stream.write_all(head.as_bytes()).is_err() || stream.flush().is_err() {
                return;
            }
            klog(&format!("    [sse] /events 连上 since={}", since));
            let mut last_beat = now_ms();
            loop {
                let Some((q, t)) = terminal_sessions::snapshot(&sid) else { break };
                if q > since && !t.is_empty() {
                    since = q;
                    let ev = format!(
                        "id: {}\ndata: {{\"seq\":{},\"running\":{},\"screen\":\"{}\"}}\n\n",
                        q, q, terminal_sessions::running(&sid), esc(&t)
                    );
                    if stream.write_all(ev.as_bytes()).is_err() { break; }
                    if stream.flush().is_err() { break; }
                    last_beat = now_ms();
                } else {
                    thread::sleep(Duration::from_millis(30));
                    if now_ms().saturating_sub(last_beat) >= 15000 {
                        if stream.write_all(b": ping\n\n").is_err() { break; }
                        if stream.flush().is_err() { break; }
                        last_beat = now_ms();
                    }
                }
            }
            klog("    [sse] /events 断开");
        }
        ("GET", "/owner") => {
            // 注意：不要把「调用失败」伪装成「模式不支持」，
            // 之前就是这么写的，导致云端模式下也显示「仅云端模式可用」，误导排查
            if app.cfg.gw_url.is_empty() {
                respond(&mut stream, 200,
                    "{\"ok\":true,\"bound\":false,\"owner\":\"\",\"note\":\"当前不是云端模式，查不到归属\"}",
                    "application/json");
                return;
            }
            let body = format!("{{\"action\":\"device_self_status\",\"deviceCode\":\"{}\"}}",
                gw_json_url(&app.cfg.device_code));
            let key = match gw_cred() {
                Some(k) => k,
                None => {
                    respond(&mut stream, 500,
                        "{\"ok\":false,\"error\":\"找不到 .cloudbase-apikey（要和 exe 放同一目录）\"}",
                        "application/json");
                    return;
                }
            };
            match gw_call(&app.cfg.gw_url, &key, &body) {
                Ok(r) => {
                    // 这里才是归属的权威答案（device_self_status 直接查设备记录）。
                    // 两个方向都要同步：绑上了要让 /status 跟着变 true，
                    // 解绑了也要变 false —— 只升不降的话，解绑后控制台会一直
                    // 显示「已绑定」，也不会退回绑定页。
                    apply_binding(&r);
                    respond(&mut stream, 200, &r, "application/json")
                }
                Err(e) => {
                    let b = format!("{{\"ok\":false,\"error\":\"云端查询失败: {}\"}}", esc(&e));
                    respond(&mut stream, 502, &b, "application/json");
                }
            }
        }
        ("POST", "/unbind") => {
            if app.cfg.gw_url.is_empty() {
                respond(&mut stream, 400, "{\"ok\":false,\"error\":\"仅云端模式可解绑\"}", "application/json");
                return;
            }
            let key = match gw_cred() {
                Some(k) => k,
                None => {
                    respond(&mut stream, 500, "{\"ok\":false,\"error\":\"找不到 API Key\"}", "application/json");
                    return;
                }
            };
            let body = format!("{{\"action\":\"device_self_release\",\"deviceCode\":\"{}\"}}",
                gw_json_url(&app.cfg.device_code));
            match gw_call(&app.cfg.gw_url, &key, &body) {
                Ok(r) if top_bool(&r, "ok") == Some(true) => {
                    // 解绑是本地立刻生效的动作，别等下一轮轮询：直接把状态改掉，
                    // /status 立刻变 false，控制台的 loadConfirm 就会退回绑定页。
                    *IS_BOUND.lock().unwrap_or_else(|e| e.into_inner()) = false;
                    respond(&mut stream, 200, &r, "application/json")
                }
                Ok(_) => respond(&mut stream, 502, "{\"ok\":false,\"error\":\"云端未确认解绑\"}", "application/json"),
                Err(e) => {
                    let b = format!("{{\"ok\":false,\"error\":\"{}\"}}", esc(&e));
                    respond(&mut stream, 500, &b, "application/json");
                }
            }
        }
        // ---- 网页控制台 ----
        #[cfg(not(windows))]
        ("GET", "/") => {
            // 还没绑账号就只给「绑定页」：配对码 + 动态码。
            // 判据用 cfg.gw && !cfg.lan（真的是云端模式），不能用 gw_url 是否为空 ——
            // 启动时会给 gw_url 填默认值，--lan 单独用时也算云端模式。
            //
            // 本机窗口由绑定页异步查询归属，其他入口保留原有的首次查询。
            let track = app.windows.is_some() && token_hdr == app.cfg.token
                && stream.peer_addr().is_ok_and(|a| a.ip().is_loopback());
            if !track && app.cfg.gw && !app.cfg.lan && !*POLLED.lock().unwrap_or_else(|e| e.into_inner()) {
                if let Some(k) = gw_cred() {
                    let body = format!("{{\"action\":\"device_self_status\",\"deviceCode\":\"{}\"}}",
                        gw_json_url(&app.cfg.device_code));
                    match gw_call(&app.cfg.gw_url, &k, &body) {
                        Ok(r) => {
                            apply_binding(&r);
                        }
                        Err(e) => {
                            // 查不到归属（凭据缺失/云端不通）不能当成「已绑定」，
                            // 那样会直接把完整控制台摆出来，用户既看不到配对码也找不到绑定入口。
                            klog(&format!("    [console] 归属查询失败，按未绑定处理: {}", e));
                        }
                    }
                }
            }
            // 判据：云端模式 + 没确认过绑定 → 绑定页。
            // 以前还额外要求 POLLED（必须查询成功过），导致查询失败时既不显示绑定页、
            // 又因为 IS_BOUND 默认 false 而把完整控制台显示出来 —— 用户看到「查询失败」
            // 却还是控制台，而不是应该出现的绑定页。
            let show_bind = app.cfg.gw && !app.cfg.lan
                && !*IS_BOUND.lock().unwrap_or_else(|e| e.into_inner());
            let html = if show_bind { BIND_HTML } else { CONSOLE_HTML };
            let html = html.replace("<!--window-lifetime-->", if track { console_lifetime::SCRIPT } else { "" });
            respond(&mut stream, 200, &html, "text/html; charset=utf-8");
        }
        ("GET", "/favicon.ico") => {
            respond(&mut stream, 204, "", "text/plain");
        }
        ("GET", "/status") => {
            let agents = app.agents.lock().unwrap().clone();
            let start = START_MS.load(std::sync::atomic::Ordering::Relaxed);
            let now = now_ms() as u64;
            let uptime = if start > 0 && now > start { now - start } else { 0 };
            let mode = if !app.cfg.gw_url.is_empty() {
                "gw"
            } else if app.cfg.lan {
                "lan"
            } else {
                "local"
            };
            let mode_label = match mode {
                "gw" => "云端中转",
                "lan" => "局域网",
                _ => "本机",
            };
            let (cc, left, bound) = confirm_state();
            let body = format!(
                "{{\"ok\":true,\"version\":\"{}\",\"code\":\"{}\",\"mode\":\"{}\",\"modeLabel\":\"{}\",\"port\":{},\"gateway\":\"{}\",\"uptimeMs\":{},\"agents\":{},\"bound\":{},\"confirmCode\":\"{}\",\"confirmLeftSec\":{},\"lanLastSec\":{}}}",
                VERSION, esc(if app.cfg.gw { &app.cfg.device_code } else { &app.cfg.token }), mode, mode_label, app.cfg.port,
                esc(&app.cfg.gw_url), uptime, agents_json(&agents),
                bound, esc(&cc), left, lan_last_sec()
            );
            respond(&mut stream, 200, &body, "application/json");
        }
        ("GET", "/log") => {
            // 读 exe 同目录的 gw.log 尾部
            let dir = std::env::current_exe().ok()
                .and_then(|p| p.parent().map(|d| d.to_path_buf()));
            let mut text = String::new();
            if let Some(d) = dir {
                if let Ok(all) = std::fs::read_to_string(d.join("gw.log")) {
                    let lines: Vec<&str> = all.lines().collect();
                    let start = lines.len().saturating_sub(200);
                    text = lines[start..].join("\n");
                }
            }
            let body = format!("{{\"ok\":true,\"text\":\"{}\"}}", esc(&text));
            respond(&mut stream, 200, &body, "application/json");
        }        ("GET", "/ping") => {
            let body = format!(
                "{{\"ok\":true,\"app\":\"kuaichuan\",\"version\":\"{}\",\"needToken\":true}}",
                VERSION
            );
            respond(&mut stream, 200, &body, "application/json");
        }
        ("GET", "/info") => {
            let agents = app.agents.lock().unwrap().clone();
            let body = format!(
                "{{\"ok\":true,\"host\":\"{}\",\"user\":\"{}\",\"os\":\"{}\",\"version\":\"{}\",\"agents\":{},\"shells\":{}}}",
                esc(&hostname()),
                esc(&username()),
                esc(&env::consts::OS),
                VERSION,
                agents_json(&agents),
                shells_json()
            );
            respond(&mut stream, 200, &body, "application/json");
        }
        ("GET", "/agents") => {
            let agents = app.agents.lock().unwrap().clone();
            let body = format!("{{\"ok\":true,\"agents\":{}}}", agents_json(&agents));
            respond(&mut stream, 200, &body, "application/json");
        }
        // 配置文件白名单：只暴露这些，别的路径一律拒绝
        ("GET", "/configs") => {
            let mut items: Vec<String> = Vec::new();
            for c in config_allowlist() {
                let exists = c.path.is_file();
                let size = if exists { std::fs::metadata(&c.path).map(|m| m.len()).unwrap_or(0) } else { 0 };
                let modified = if exists {
                    std::fs::metadata(&c.path).ok()
                        .and_then(|m| m.modified().ok())
                        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                        .map(|d| d.as_millis() as u64)
                        .unwrap_or(0)
                } else { 0 };
                items.push(format!(
                    "{{\"id\":\"{}\",\"agent\":\"{}\",\"label\":\"{}\",\"path\":\"{}\",\"exists\":{},\"size\":{},\"modified\":{}}}",
                    esc(&c.id), esc(c.agent), esc(c.label),
                    esc(&c.path.to_string_lossy()), exists, size, modified
                ));
            }
            let body = format!("{{\"ok\":true,\"list\":[{}]}}", items.join(","));
            respond(&mut stream, 200, &body, "application/json");
        }
        ("POST", "/config_read") => {
            let id = json_str(&body_str, "id").unwrap_or_default();
            let hit = config_allowlist().into_iter().find(|c| c.id == id);
            let c = match hit {
                Some(c) => c,
                None => {
                    respond(&mut stream, 403, "{\"ok\":false,\"error\":\"不在允许列表里\"}", "application/json");
                    return;
                }
            };
            if !c.path.is_file() {
                respond(&mut stream, 404, "{\"ok\":false,\"error\":\"文件不存在\"}", "application/json");
                return;
            }
            match std::fs::read_to_string(&c.path) {
                Ok(mut text) => {
                    // 太长的不适合在手机上编辑
                    if text.len() > 200_000 {
                        let cut = truncate_bytes(&text, 200_000).to_string();
                        text = cut;
                        text.push_str("\n…（内容过长，已截断）");
                    }
                    let truncated = text.len() >= 200_000;
                    let masked = mask_secrets(&text);
                    let body = format!(
                        "{{\"ok\":true,\"id\":\"{}\",\"content\":\"{}\",\"truncated\":{},\"masked\":{}}}",
                        esc(&c.id), esc(&masked), truncated, masked.contains(MASK)
                    );
                    respond(&mut stream, 200, &body, "application/json");
                }
                Err(e) => {
                    let body = format!("{{\"ok\":false,\"error\":\"读取失败: {}\"}}", esc(&e.to_string()));
                    respond(&mut stream, 500, &body, "application/json");
                }
            }
        }
        ("POST", "/config_write") => {
            let id = json_str(&body_str, "id").unwrap_or_default();
            let content = json_str(&body_str, "content").unwrap_or_default();
            let hit = config_allowlist().into_iter().find(|c| c.id == id);
            let c = match hit {
                Some(c) => c,
                None => {
                    respond(&mut stream, 403, "{\"ok\":false,\"error\":\"不在允许列表里\"}", "application/json");
                    return;
                }
            };
            if content.len() > 200_000 || std::fs::metadata(&c.path).map(|m| m.len() > 200_000).unwrap_or(false) {
                respond(&mut stream, 400, "{\"ok\":false,\"error\":\"配置超过编辑上限，请在电脑端修改\"}", "application/json");
                return;
            }
            // 读原文件，把 __KC_MASKED__ 还原成真实值，否则会把 Key 写成占位符
            let content = if content.contains(MASK) && c.path.is_file() {
                match std::fs::read_to_string(&c.path) {
                    Ok(old) => restore_masked(&content, &old),
                    Err(_) => {
                        respond(&mut stream, 500, "{\"ok\":false,\"error\":\"无法读取原配置，已取消保存\"}", "application/json");
                        return;
                    }
                }
            } else {
                content
            };
            if content.contains(MASK) {
                respond(&mut stream, 400, "{\"ok\":false,\"error\":\"无法还原密钥字段，请重新读取配置\"}", "application/json");
                return;
            }

            // 写之前先备份一份，改坏了能找回
            let bak = if c.path.is_file() {
                let b = c.path.with_extension(format!("bak-{}",
                    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH)
                        .map(|d| d.as_nanos()).unwrap_or(0)));
                match std::fs::copy(&c.path, &b) {
                    Ok(_) => Some(b),
                    Err(_) => {
                        respond(&mut stream, 500, "{\"ok\":false,\"error\":\"备份失败，原配置未修改\"}", "application/json");
                        return;
                    }
                }
            } else { None };

            if let Some(dir) = c.path.parent() {
                let _ = std::fs::create_dir_all(dir);
            }
            match std::fs::write(&c.path, content.as_bytes()) {
                Ok(_) => {
                    klog(&format!("    [config] 写入 {}", c.path.to_string_lossy()));
                    let body = format!(
                        "{{\"ok\":true,\"id\":\"{}\",\"backup\":\"{}\"}}",
                        esc(&c.id),
                        esc(&bak.map(|p| p.to_string_lossy().to_string()).unwrap_or_default())
                    );
                    respond(&mut stream, 200, &body, "application/json");
                }
                Err(e) => {
                    let body = format!("{{\"ok\":false,\"error\":\"写入失败: {}\"}}", esc(&e.to_string()));
                    respond(&mut stream, 500, &body, "application/json");
                }
            }
        }
        // per-agent 专属设置页：字段清单由 agent_profiles.rs 定义，权限模式由用户自行选择
        ("GET", "/agent_profiles") => {
            respond(&mut stream, 200, &agent_profiles::profiles_json(), "application/json");
        }
        ("POST", "/profile_read") => {
            let config_id = json_str(&body_str, "configId").unwrap_or_default();
            let field = json_str(&body_str, "field").unwrap_or_default();
            let hit = agent_profiles::profiles().into_iter()
                .find(|p| p.config_id == config_id)
                .and_then(|p| p.fields.iter().find(|f| f.key == field || f.path == field).map(|f| (p, f)));
            let (p, f) = match hit {
                Some(x) => x,
                None => {
                    respond(&mut stream, 403, "{\"ok\":false,\"error\":\"不在允许字段里\"}", "application/json");
                    return;
                }
            };
            let cfg = match config_allowlist().into_iter().find(|c| c.id == p.config_id) {
                Some(c) => c,
                None => {
                    respond(&mut stream, 403, "{\"ok\":false,\"error\":\"不在允许列表里\"}", "application/json");
                    return;
                }
            };
            let exists = cfg.path.is_file();
            let orig = if exists { std::fs::read_to_string(&cfg.path).unwrap_or_default() } else { String::new() };
            let val = agent_profiles::field_get_file(&orig, f.path, &cfg.path.to_string_lossy()).unwrap_or_default();
            let val = if looks_secret_key(f.key) { MASK.to_string() } else { val };
            let body = format!(
                "{{\"ok\":true,\"configId\":\"{}\",\"field\":\"{}\",\"value\":\"{}\",\"exists\":{}}}",
                esc(&config_id), esc(&field), esc(&val), exists
            );
            respond(&mut stream, 200, &body, "application/json");
        }
        ("POST", "/profile_write") => {
            let config_id = json_str(&body_str, "configId").unwrap_or_default();
            let field = json_str(&body_str, "field").unwrap_or_default();
            let value = json_str(&body_str, "value").unwrap_or_default();
            let hit = agent_profiles::profiles().into_iter()
                .find(|p| p.config_id == config_id)
                .and_then(|p| p.fields.iter().find(|f| f.key == field || f.path == field).map(|f| (p, f)));
            let (p, f) = match hit {
                Some(x) => x,
                None => {
                    respond(&mut stream, 403, "{\"ok\":false,\"error\":\"不在允许字段里\"}", "application/json");
                    return;
                }
            };
            let cfg = match config_allowlist().into_iter().find(|c| c.id == p.config_id) {
                Some(c) => c,
                None => {
                    respond(&mut stream, 403, "{\"ok\":false,\"error\":\"不在允许列表里\"}", "application/json");
                    return;
                }
            };
            if value.len() > 4096 {
                respond(&mut stream, 400, "{\"ok\":false,\"error\":\"字段值过长\"}", "application/json");
                return;
            }
            let orig = if cfg.path.is_file() {
                match std::fs::read_to_string(&cfg.path) {
                    Ok(s) => s,
                    Err(e) => {
                        let body = format!("{{\"ok\":false,\"error\":\"读取失败: {}\"}}", esc(&e.to_string()));
                        respond(&mut stream, 500, &body, "application/json");
                        return;
                    }
                }
            } else { String::new() };
            let next = match agent_profiles::field_set_file(&orig, f.path, &value, f.kind, &cfg.path.to_string_lossy()) {
                Ok(s) => s,
                Err(e) => {
                    let body = format!("{{\"ok\":false,\"error\":\"无法写入该项: {}\"}}", esc(&e));
                    respond(&mut stream, 400, &body, "application/json");
                    return;
                }
            };
            if next.contains(MASK) {
                respond(&mut stream, 400, "{\"ok\":false,\"error\":\"不允许写入密钥占位符\"}", "application/json");
                return;
            }
            let bak = if cfg.path.is_file() {
                let b = cfg.path.with_extension(format!("bak-{}",
                    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH)
                        .map(|d| d.as_nanos()).unwrap_or(0)));
                match std::fs::copy(&cfg.path, &b) {
                    Ok(_) => Some(b),
                    Err(_) => {
                        respond(&mut stream, 500, "{\"ok\":false,\"error\":\"备份失败，原配置未修改\"}", "application/json");
                        return;
                    }
                }
            } else { None };
            if let Some(dir) = cfg.path.parent() {
                let _ = std::fs::create_dir_all(dir);
            }
            match std::fs::write(&cfg.path, next.as_bytes()) {
                Ok(_) => {
                    klog(&format!("    [profile] 写入 {} · {}", p.id, field));
                    let body = format!(
                        "{{\"ok\":true,\"configId\":\"{}\",\"field\":\"{}\",\"backup\":\"{}\"}}",
                        esc(&config_id), esc(&field),
                        esc(&bak.map(|x| x.to_string_lossy().to_string()).unwrap_or_default())
                    );
                    respond(&mut stream, 200, &body, "application/json");
                }
                Err(e) => {
                    let body = format!("{{\"ok\":false,\"error\":\"写入失败: {}\"}}", esc(&e.to_string()));
                    respond(&mut stream, 500, &body, "application/json");
                }
            }
        }
        // 读取任意文本文件给手机端「文件回看」用。
        // 安全三层：① 全局 token 校验（配对成功才有 token）② 只认文本扩展名、拒二进制与已知密钥文件
        // ③ 敏感字段脱敏 + 超长截断。目录穿越本身不拦（用户要能看任意文件），但密钥文件一律拒绝。
        ("POST", "/file_read") => {
            let raw = json_str(&body_str, "path").unwrap_or_default();
            let p = Path::new(raw.trim());
            if raw.trim().is_empty() {
                respond(&mut stream, 400, "{\"ok\":false,\"error\":\"empty path\"}", "application/json");
                return;
            }
            // 相对路径按当前会话工作目录解析
            let full = if p.is_absolute() {
                p.to_path_buf()
            } else {
                let cwd = get_cwd();
                if cwd.is_empty() { p.to_path_buf() } else { Path::new(&cwd).join(p) }
            };
            let name = full.file_name().map(|n| n.to_string_lossy().to_lowercase()).unwrap_or_default();
            // 已知密钥/凭据文件：直接拒，不进预览
            let secret_names = [".cloudbase-apikey", "key.json", "credentials.json", "id_rsa",
                ".env", ".env.local", "secrets.json", "token.txt", "apikey.txt"];
            if secret_names.iter().any(|s| name == *s) {
                respond(&mut stream, 403, "{\"ok\":false,\"error\":\"出于安全考虑，密钥文件不允许远程查看\"}", "application/json");
                return;
            }
            // 只认常见文本扩展名，避免把 exe/dll/图片读成乱码塞满手机
            let ext = full.extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default();
            let text_exts = ["txt","md","json","js","ts","jsx","tsx","vue","html","htm","css","scss",
                "xml","yml","yaml","toml","ini","cfg","conf","py","rs","go","java","kt","c","cpp",
                "h","hpp","cs","rb","php","sh","ps1","bat","cmd","sql","log","csv","gitignore","lock"];
            if !ext.is_empty() && !text_exts.contains(&ext.as_str()) {
                respond(&mut stream, 415, "{\"ok\":false,\"error\":\"不支持预览这种文件类型\"}", "application/json");
                return;
            }
            if !full.is_file() {
                respond(&mut stream, 404, "{\"ok\":false,\"error\":\"文件不存在或不是文件\"}", "application/json");
                return;
            }
            match std::fs::read(&full) {
                Ok(bytes) => {
                    // 先按 UTF-8 解；失败再试 GBK 常见场景下的 lossy
                    let mut text = String::from_utf8(bytes.clone()).unwrap_or_else(|_| String::from_utf8_lossy(&bytes).to_string());
                    const MAX: usize = 200_000;
                    let truncated = text.len() > MAX;
                    if truncated { text = truncate_bytes(&text, MAX).to_string(); }
                    let masked = mask_secrets(&text);
                    let body = format!(
                        "{{\"ok\":true,\"path\":\"{}\",\"name\":\"{}\",\"content\":\"{}\",\"truncated\":{},\"bytes\":{},\"masked\":{}}}",
                        esc(&full.to_string_lossy()), esc(&full.file_name().unwrap_or_default().to_string_lossy()),
                        esc(&masked), truncated, bytes.len(), masked.contains(MASK)
                    );
                    respond(&mut stream, 200, &body, "application/json");
                }
                Err(e) => {
                    let body = format!("{{\"ok\":false,\"error\":\"读取失败: {}\"}}", esc(&e.to_string()));
                    respond(&mut stream, 500, &body, "application/json");
                }
            }
        }
        ("POST", "/exec") => {
            let cmd = json_str(&body_str, "cmd").unwrap_or_default();
            if cmd.trim().is_empty() {
                respond(&mut stream, 400, "{\"ok\":false,\"error\":\"empty cmd\"}", "application/json");
                return;
            }
            if !app.cfg.unsafe_mode {
                if let Some(bad) = dangerous(&cmd) {
                    let body = format!("{{\"ok\":false,\"error\":\"命令被拦截: 命中危险模式 {}\",\"blocked\":true}}", esc(bad));
                    respond(&mut stream, 403, &body, "application/json");
                    return;
                }
            }
            let cwd = json_str(&body_str, "cwd").unwrap_or_default();
            let tmo = json_num(&body_str, "timeoutMs").unwrap_or(app.cfg.timeout_ms);
            // 多开：不带 sid 就是 "main"，老客户端行为不变
            let sid = json_str(&body_str, "sid").unwrap_or_else(|| String::from("main"));

            // 走常驻 Shell：cd、export 这类状态能延续到下一条命令，
            // 不再每条都新起一个进程（以前 cd 完再 pwd 还是老目录）
            let started = now_ms();
            if !cwd.trim().is_empty() {
                let _ = term_run_sid(&sid, &format!("cd \"{}\"", cwd.trim().trim_matches('"')), 8000);
            }
            let (ok, out, err, code) = match term_run_sid(&sid, &cmd, tmo) {
                Ok((o, c)) => (true, o, String::new(), c),
                Err(e) => (false, String::new(), e, 1),
            };
            let body = format!(
                "{{\"ok\":{},\"cmd\":\"{}\",\"sid\":\"{}\",\"exitCode\":{},\"stdout\":\"{}\",\"stderr\":\"{}\",\"shell\":\"persistent\",\"ms\":{},\"timedOut\":false}}",
                ok,
                esc(&cmd),
                esc(&sid),
                code,
                esc(&out),
                esc(&err),
                now_ms().saturating_sub(started)
            );
            respond(&mut stream, 200, &body, "application/json");
        }
        ("POST", "/agent") => {
            // 本地直连的 agent 对话接口（不经云端，用于验证与局域网使用）
            let exe = json_str(&body_str, "exe")
                .or_else(|| json_str(&body_str, "agent"))
                .unwrap_or_default();
            let text = json_str(&body_str, "text").unwrap_or_default();
            if exe.trim().is_empty() || text.trim().is_empty() {
                respond(&mut stream, 400, "{\"ok\":false,\"error\":\"需要 exe 和 text\"}", "application/json");
                return;
            }

            let args = agent_args(&exe, &text);

            klog("    [本地 agent] 开始请求");
            let started = now_ms();
            match run_headless(&exe, &args, 180000) {
                Ok(raw) => {
                    let reply = strip_ansi(&raw);
                    let body = format!(
                        "{{\"ok\":true,\"agent\":\"{}\",\"reply\":\"{}\",\"ms\":{}}}",
                        esc(&exe), esc(reply.trim()), now_ms() - started
                    );
                    respond(&mut stream, 200, &body, "application/json");
                }
                Err(e) => {
                    let body = format!("{{\"ok\":false,\"error\":\"{}\"}}", esc(&e));
                    respond(&mut stream, 500, &body, "application/json");
                }
            }
        }
        _ => respond(&mut stream, 404, "{\"ok\":false,\"error\":\"not found\"}", "application/json"),
    }
}

fn respond(stream: &mut TcpStream, code: u16, body: &str, ctype: &str) {
    let reason = match code {
        200 => "OK",
        204 => "No Content",
        400 => "Bad Request",
        401 => "Unauthorized",
        403 => "Forbidden",
        404 => "Not Found",
        501 => "Not Implemented",
        _ => "OK",
    };
    let resp = format!(
        "HTTP/1.1 {} {}\r\n\
         Content-Type: {}\r\n\
         Content-Length: {}\r\n\
         Access-Control-Allow-Origin: *\r\n\
         Access-Control-Allow-Headers: X-KC-Token, Content-Type\r\n\
         Access-Control-Allow-Methods: GET, POST, OPTIONS\r\n\
         Access-Control-Allow-Private-Network: true\r\n\
         Connection: close\r\n\r\n{}",
        code,
        reason,
        ctype,
        body.as_bytes().len(),
        body
    );
    let _ = stream.write_all(resp.as_bytes());
    let _ = stream.flush();
}

fn find_sub(hay: &[u8], needle: &[u8]) -> Option<usize> {
    if needle.is_empty() || hay.len() < needle.len() {
        return None;
    }
    (0..=hay.len() - needle.len()).find(|&i| &hay[i..i + needle.len()] == needle)
}

// ---------------- 命令执行 ----------------

struct RunResult {
    exit_code: i32,
    stdout: String,
    stderr: String,
    ms: u128,
    timed_out: bool,
}

fn run_cmd(cmd: &str, cwd: &str, timeout_ms: u64) -> RunResult {
    let start = Instant::now();
    // chcp 65001 让中文输出不乱码
    let full = format!("chcp 65001>nul && {}", cmd);

    let mut c = Command::new("cmd.exe");
    c.arg("/C").arg(&full);
    if !cwd.is_empty() && Path::new(cwd).is_dir() {
        c.current_dir(cwd);
    }
    c.stdout(Stdio::piped()).stderr(Stdio::piped()).stdin(Stdio::null());
    #[cfg(windows)]
    c.creation_flags(CREATE_NO_WINDOW);

    let mut child = match c.spawn() {
        Ok(ch) => ch,
        Err(e) => {
            return RunResult {
                exit_code: -1,
                stdout: String::new(),
                stderr: format!("启动失败: {}", e),
                ms: start.elapsed().as_millis(),
                timed_out: false,
            }
        }
    };

    let mut out = child.stdout.take().unwrap();
    let mut err = child.stderr.take().unwrap();
    let h1 = thread::spawn(move || {
        let mut b = Vec::new();
        let _ = out.read_to_end(&mut b);
        b
    });
    let h2 = thread::spawn(move || {
        let mut b = Vec::new();
        let _ = err.read_to_end(&mut b);
        b
    });

    let deadline = Instant::now() + Duration::from_millis(timeout_ms);
    let mut timed_out = false;
    let mut code = -1;
    loop {
        match child.try_wait() {
            Ok(Some(st)) => {
                code = st.code().unwrap_or(-1);
                break;
            }
            Ok(None) => {
                if Instant::now() > deadline {
                    timed_out = true;
                    let _ = child.kill();
                    let _ = child.wait();
                    code = -9;
                    break;
                }
                thread::sleep(Duration::from_millis(30));
            }
            Err(_) => break,
        }
    }

    let so = h1.join().unwrap_or_default();
    let se = h2.join().unwrap_or_default();

    let mut stdout = String::from_utf8_lossy(&so).to_string();
    let mut stderr = String::from_utf8_lossy(&se).to_string();
    if stdout.len() > MAX_OUT {
        stdout = truncate_bytes(&stdout, MAX_OUT).to_string();
        stdout.push_str("\n…（输出过长已截断）");
    }
    if stderr.len() > MAX_OUT {
        stderr = truncate_bytes(&stderr, MAX_OUT).to_string();
    }

    RunResult {
        exit_code: code,
        stdout,
        stderr,
        ms: start.elapsed().as_millis(),
        timed_out,
    }
}

fn dangerous(cmd: &str) -> Option<&'static str> {
    let c = cmd.to_lowercase();
    let pats = [
        "format c:", "format d:", "rm -rf /", "rm -rf /*", "del /f /s /q c:\\",
        "rd /s /q c:\\", "shutdown", "diskpart", "mkfs", "dd if=",
        "reg delete hklm", ":(){", "cipher /w", "bcdedit", "vssadmin delete",
    ];
    for p in pats {
        if c.contains(p) {
            return Some(p);
        }
    }
    None
}

// ---------------- Agent 探测 ----------------

const AGENTS: &[(&str, &[&str])] = &[
    ("Claude Code", &["claude.cmd", "claude.exe", "claude"]),
    ("Codex CLI", &["codex.cmd", "codex.exe", "codex"]),
    ("Hermes", &["hermes.cmd", "hermes.exe", "hermes"]),
    ("DeepSeek Harness", &["dsh.cmd", "dsh.exe", "dsh"]),
    // 注意：不要在这里加「DeepSeek Harness.exe」等 GUI 程序。
    // 它们是 Electron 外壳，headless 起不来——会去抢正在运行界面的缓存锁，
    // 然后吐一句 net\disk_cache 的 ERROR 就退出，用户只会看到报错。
    // 要驱动 DSH 就用上面的 CLI（dsh --profile headless）。
    ("Gemini CLI", &["gemini.cmd", "gemini.exe", "gemini"]),
    ("Aider", &["aider.cmd", "aider.exe", "aider"]),
    ("Ollama", &["ollama.exe", "ollama"]),
    ("Cursor CLI", &["cursor-agent.cmd", "cursor-agent.exe", "cursor-agent", "cursor.cmd", "cursor.exe"]),
    // 2026 年国内主流的「能干活」CLI Agent，都是单次提问→改文件那种
    ("Kimi Code", &["kimi.cmd", "kimi.exe", "kimi"]),
    ("Qoder CLI", &["qoder.cmd", "qoder.exe", "qoder", "qoderclicn.cmd", "qoderclicn.exe", "qoderclicn"]),
    ("OpenCode", &["opencode.cmd", "opencode.exe", "opencode"]),
    ("Antigravity", &["agy.cmd", "agy.exe", "agy"]),
    ("ZCode", &["zcode.cmd", "zcode.exe", "zcode"]),
];

// 搜索根目录：PATH + 常见安装位置（桌面应用不在 PATH 里）
fn search_roots() -> Vec<std::path::PathBuf> {
    let mut roots: Vec<std::path::PathBuf> = Vec::new();
    let path_var = env::var("Path").or_else(|_| env::var("PATH")).unwrap_or_default();
    for d in path_var.split(';') {
        if !d.trim().is_empty() {
            roots.push(std::path::PathBuf::from(d));
        }
    }
    let mut extra: Vec<String> = Vec::new();
    if let Ok(v) = env::var("LOCALAPPDATA") {
        extra.push(format!("{}\\Programs", v));
        extra.push(format!("{}\\hermes\\bin", v));
        extra.push(format!("{}\\agy\\bin", v));        // Antigravity CLI 官方安装位
        extra.push(format!("{}\\.local\\bin", v));
    }
    if let Ok(v) = env::var("APPDATA") {
        extra.push(format!("{}\\npm", v));
    }
    if let Ok(v) = env::var("USERPROFILE") {
        extra.push(format!("{}\\.local\\bin", v));    // Kimi / ZCode / agy 官方脚本装这里
        extra.push(format!("{}\\.qoder\\bin", v));
    }
    if let Ok(v) = env::var("ProgramFiles") {
        extra.push(v.clone());
    }
    for e in extra {
        let base = std::path::PathBuf::from(&e);
        if base.is_dir() {
            // 只在 Programs 这类目录下扫一层子目录，避免全盘遍历
            if let Ok(rd) = std::fs::read_dir(&base) {
                for ent in rd.flatten() {
                    let p = ent.path();
                    if p.is_dir() {
                        roots.push(p);
                    }
                }
            }
            roots.push(base);
        }
    }
    roots
}

// 桌面版 exe 不能跑 --version（会拉起 GUI），直接读文件版本信息
fn file_version(p: &Path) -> String {
    let ps = format!(
        "(Get-Item -LiteralPath '{}').VersionInfo.FileVersion",
        p.to_string_lossy().replace('\'', "''")
    );
    let mut c = Command::new("powershell.exe");
    c.args(["-NoProfile", "-NonInteractive", "-Command", &ps])
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .stdin(Stdio::null());
    #[cfg(windows)]
    c.creation_flags(CREATE_NO_WINDOW);
    match c.output() {
        Ok(o) => {
            let s = String::from_utf8_lossy(&o.stdout).trim().to_string();
            if s.is_empty() { String::from("(桌面版)") } else { s }
        }
        Err(_) => String::from("(桌面版)"),
    }
}

/// 这些 key 名看起来就带密钥，值要打码
fn looks_secret_key(k: &str) -> bool {
    let k = k.to_lowercase();
    ["token", "key", "secret", "password", "passwd", "auth", "credential", "bearer"]
        .iter().any(|p| k.contains(p))
}

const MASK: &str = "__KC_MASKED__";

/// 读出前把敏感值打码，防止 API Key 出现在手机屏幕和聊天记录里
fn mask_secrets(text: &str) -> String {
    let mut out: Vec<String> = Vec::new();
    for line in text.lines() {
        let pos = line.find(": ").or_else(|| line.find('=')).or_else(|| line.find(':'));
        let masked = match pos {
            Some(i) => {
                let key = &line[..i];
                if looks_secret_key(key) {
                    let rest = &line[i..];
                    let sep_len = if rest.starts_with(": ") || rest.starts_with("= ") { 2 } else { 1 };
                    let (sep, val) = rest.split_at(sep_len.min(rest.len()));
                    let trail = if val.trim_end().ends_with(',') { "," } else { "" };
                    format!("{}{}\"{}\"{}", key, sep, MASK, trail)
                } else {
                    line.to_string()
                }
            }
            None => line.to_string(),
        };
        out.push(masked);
    }
    let mut r = out.join("\n");
    // 保留原文件末尾的换行，否则每次保存都会吃掉一个换行
    if text.ends_with('\n') { r.push('\n'); }
    r
}

/// 写回时把占位符换回原值，否则会把用户的 Key 覆盖成占位符
fn restore_masked(new_text: &str, old_text: &str) -> String {
    if !new_text.contains(MASK) {
        return new_text.to_string();
    }
    // 旧文件的 key → 原值
    let mut map: Vec<(String, String)> = Vec::new();
    for line in old_text.lines() {
        let pos = line.find(": ").or_else(|| line.find('=')).or_else(|| line.find(':'));
        if let Some(i) = pos {
            let key = line[..i].trim().trim_matches('"').to_string();
            let rest = &line[i..];
            let sep_len = if rest.starts_with(": ") || rest.starts_with("= ") { 2 } else { 1 };
            let val = rest[sep_len.min(rest.len())..].trim().trim_end_matches(',').trim_matches('"').to_string();
            if !key.is_empty() {
                map.push((key, val));
            }
        }
    }

    let mut out: Vec<String> = Vec::new();
    for line in new_text.lines() {
        if line.contains(MASK) {
            let pos = line.find(": ").or_else(|| line.find('=')).or_else(|| line.find(':'));
            if let Some(i) = pos {
                let key = line[..i].trim().trim_matches('"').to_string();
                if let Some((_, orig)) = map.iter().find(|(k, _)| *k == key) {
                    let rest = &line[i..];
                    let sep_len = if rest.starts_with(": ") || rest.starts_with("= ") { 2 } else { 1 };
                    let (sep, val) = rest.split_at(sep_len.min(rest.len()));
                    let trail = if val.trim_end().ends_with(',') { "," } else { "" };
                    out.push(format!("{}{}\"{}\"{}", &line[..i], sep, orig, trail));
                    continue;
                }
            }
        }
        out.push(line.to_string());
    }
    let mut r = out.join("\n");
    if new_text.ends_with('\n') { r.push('\n'); }
    r
}
/// 读 exe 同目录的 .cloudbase-apikey
fn read_key() -> Option<String> {
    let dir = std::env::current_exe().ok()?.parent()?.to_path_buf();
    read_trim(&dir.join(".cloudbase-apikey"))
}

/// 云端调用该用什么凭据。
/// 老路线是 .cloudbase-apikey（管理员密钥，正在淘汰）；
/// 现在的默认路线是 .device-token（配对码 + 本机口令换来的设备令牌）。
/// 只读 apikey 的话，一切「查归属/查状态」的接口在没有 apikey 的机器上必然失败。
fn gw_cred() -> Option<String> {
    let dir = std::env::current_exe().ok()?.parent()?.to_path_buf();
    if let Some(k) = read_trim(&dir.join(".cloudbase-apikey")) {
        if !k.is_empty() {
            return Some(k);
        }
    }
    let t = read_trim(&dir.join(".device-token"))?;
    if t.is_empty() {
        None
    } else {
        Some(t)
    }
}

/// 允许手机读写的配置文件（白名单，写死）
///
/// 安全边界：只放非敏感配置。
/// 明确排除 .env / .credentials* / auth* / *.lock —— 那些含 API Key，
/// 不该通过手机传，也不该在聊天记录里留痕。
struct CfgItem {
    id: &'static str,
    agent: &'static str,
    label: &'static str,
    path: std::path::PathBuf,
}

fn config_allowlist() -> Vec<CfgItem> {
    let home = env::var("USERPROFILE")
        .or_else(|_| env::var("HOME"))
        .unwrap_or_default();
    let local = env::var("LOCALAPPDATA").unwrap_or_default();
    let h = Path::new(&home);
    let l = Path::new(&local);

    vec![
        CfgItem { id: "claude-settings", agent: "Claude Code", label: "用户设置", path: h.join(".claude").join("settings.json") },
        CfgItem { id: "claude-md", agent: "Claude Code", label: "全局指令", path: h.join(".claude").join("CLAUDE.md") },
        CfgItem { id: "codex-config", agent: "Codex CLI", label: "配置", path: h.join(".codex").join("config.toml") },
        CfgItem { id: "dsh-patch", agent: "DeepSeek Harness", label: "补丁配置", path: h.join(".dsh").join("cordis.patch.yml") },
        CfgItem { id: "hermes-config", agent: "Hermes", label: "配置", path: l.join("hermes").join("config.yaml") },
        // 2026-12-18：新接入的几家 CLI。权限/模式由用户改这些文件决定，
        // 快传不替用户写死 yolo/auto。只放非敏感配置，密钥值由 mask_secrets 打码。
        CfgItem { id: "kimi-config", agent: "Kimi Code", label: "配置(权限/模型)", path: h.join(".kimi-code").join("config.toml") },
        CfgItem { id: "qoder-settings", agent: "Qoder CLI", label: "用户设置", path: h.join(".qoder").join("settings.json") },
        CfgItem { id: "opencode-config", agent: "OpenCode", label: "配置(权限/模型)", path: h.join(".config").join("opencode").join("opencode.json") },
        CfgItem { id: "opencode-configc", agent: "OpenCode", label: "配置(jsonc)", path: h.join(".config").join("opencode").join("opencode.jsonc") },
        CfgItem { id: "agy-settings", agent: "Antigravity", label: "配置(权限)", path: h.join(".gemini").join("antigravity-cli").join("settings.json") },
        CfgItem { id: "zcode-config", agent: "ZCode", label: "配置(权限/模式)", path: h.join(".zcode").join("cli").join("config.json") },
        CfgItem { id: "gemini-settings", agent: "Gemini CLI", label: "用户设置", path: h.join(".gemini").join("settings.json") },
        CfgItem { id: "aider-conf", agent: "Aider", label: "YAML 配置", path: h.join(".aider.conf.yml") },
        CfgItem { id: "cursor-cli-config", agent: "Cursor CLI", label: "CLI 配置", path: h.join(".cursor").join("cli-config.json") },
        CfgItem { id: "agents-md", agent: "全局", label: "AGENTS.md 指令", path: h.join("AGENTS.md") },
    ]
}
/// 单个智能体版本探测上限
const PROBE_TIMEOUT_MS: u64 = 6000;
/// hermes --version 实测要 30 秒以上（最坏挂到 300 秒），单独给个短上限。
/// 超时只影响版本号显示（标灰「版本超时」），不影响 agent 本身能用。
const PROBE_SLOW_MS: u64 = 2500;
/// 整轮探测总上限，超过就先返回已拿到的
const PROBE_TOTAL_MS: u64 = 7000;

/// 探测输出是否表示「这只是个壳 / 已经失效」，而不是真正的版本号。
/// 典型：Qoder 的 IDE 分发器（~/.qoder/entry/qoder.cmd）常驻 PATH，
/// 但 CLI 本体没装，`--version` 退出码 0 却只回一行 "Qoder CLI is not installed"。
fn looks_missing(ver: &str) -> bool {
    let s = ver.to_lowercase();
    [
        "not installed",
        "not recognized",
        "command not found",
        "not found",
        "no such file",
        "不是内部或外部命令",
        "无法将",
        "未找到",
    ]
    .iter()
    .any(|p| s.contains(p))
}

fn detect_agents() -> Vec<AgentInfo> {
    let roots = search_roots();

    // 先定位所有命中，避免串行探测拖慢
    let mut jobs: Vec<(&'static str, String, std::path::PathBuf)> = Vec::new();
    for (name, candidates) in AGENTS {
        for cand in *candidates {
            let mut hit: Option<std::path::PathBuf> = None;
            for d in &roots {
                let p = d.join(cand);
                if p.is_file() {
                    hit = Some(p);
                    break;
                }
            }
            if let Some(p) = hit {
                jobs.push((
                    name,
                    cand.to_string(),
                    p,
                ));
                break;
            }
        }
    }

    // 并行探测版本：整体设一个截止时间，最慢的那个不许拖住启动
    let deadline = Instant::now() + Duration::from_millis(PROBE_TOTAL_MS);
    let mut handles = Vec::new();
    for (name, exe, path) in jobs {
        handles.push(thread::spawn(move || {
            let slow = exe.to_lowercase().contains("hermes");
            let ver = if exe.to_lowercase().ends_with("harness.exe") {
                file_version(&path)
            } else if slow {
                probe_version_with(&path, PROBE_SLOW_MS)
            } else {
                probe_version(&path)
            };
            // 「装上」和「能对话」是两件事，这里按名字判可用性
            let (ok, note) = if looks_missing(&ver) {
                // 文件在、但不是能用的 CLI（空壳 shim / 分发器），不算已识别
                (false, String::from("未安装 CLI"))
            } else if name.contains("Ollama") {
                if ver.contains("could not connect") {
                    (false, String::from("服务没在跑：先执行 ollama serve"))
                } else {
                    (true, String::new())
                }
            } else {
                // DeepSeek Harness 有 headless 单发模式（--profile headless <prompt>），可用
                (true, String::new())
            };
            AgentInfo {
                name: name.to_string(),
                exe: exe,
                path: path.to_string_lossy().to_string(),
                version: ver,
                ok: ok,
                note: note,
            }
        }));
    }

    let mut found: Vec<AgentInfo> = Vec::new();
    for h in handles {
        // 已经超过整体截止时间就跳过等待，迟到的结果下一轮重扫再补
        if Instant::now() >= deadline {
            continue;
        }
        if let Ok(a) = h.join() {
            found.push(a);
        }
    }
    found.sort_by(|a, b| a.name.cmp(&b.name));
    found
}

fn probe_version(p: &Path) -> String {
    probe_version_with(p, PROBE_TIMEOUT_MS)
}

fn probe_version_with(p: &Path, timeout_ms: u64) -> String {
    let mut c = Command::new(p);
    c.arg("--version")
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .stdin(Stdio::null());
    #[cfg(windows)]
    c.creation_flags(CREATE_NO_WINDOW);
    match c.spawn() {
        Ok(mut ch) => {
            let start = Instant::now();
            let mut killed = false;
            loop {
                match ch.try_wait() {
                    Ok(Some(_)) => break,
                    Ok(None) => {
                        if start.elapsed() > Duration::from_millis(timeout_ms) {
                            let _ = ch.kill();
                            killed = true;
                            break;
                        }
                        thread::sleep(Duration::from_millis(30));
                    }
                    Err(_) => break,
                }
            }
            if killed {
                // kill 之后必须回收，否则僵尸进程挂着、管道也不会关
                let _ = ch.wait();
                return String::from("(版本超时)");
            }
            let mut buf = Vec::new();
            if let Some(mut o) = ch.stdout.take() {
                let _ = o.read_to_end(&mut buf);
            }
            if buf.is_empty() {
                if let Some(mut e) = ch.stderr.take() {
                    let _ = e.read_to_end(&mut buf);
                }
            }
            let s = String::from_utf8_lossy(&buf).lines().next().unwrap_or("").trim().to_string();
            if s.is_empty() { String::from("(已安装)") } else { s }
        }
        Err(_) => String::from("(已安装)"),
    }
}
fn agents_json(list: &[AgentInfo]) -> String {
    let items: Vec<String> = list
        .iter()
        .map(|a| {
            format!(
                "{{\"name\":\"{}\",\"exe\":\"{}\",\"path\":\"{}\",\"version\":\"{}\",\"ok\":{},\"note\":\"{}\"}}",
                esc(&a.name),
                esc(&a.exe),
                esc(&a.path),
                esc(&a.version),
                a.ok,
                esc(&a.note)
            )
        })
        .collect();
    format!("[{}]", items.join(","))
}

// ---------------- 小工具 ----------------

fn hostname() -> String {
    env::var("COMPUTERNAME").unwrap_or_else(|_| "unknown".into())
}

fn username() -> String {
    env::var("USERNAME").unwrap_or_else(|_| "unknown".into())
}

/// 按字节截断一个字符串，但**绝不切在多字节字符中间**。
/// 直接 `s.truncate(n)` 遇到中文会在字符边界 panic，而 release 配置是
/// `panic = "abort"` —— 整个进程当场消失，手机端就显示「本地连接断开」。
fn truncate_bytes(s: &str, max: usize) -> &str {
    if s.len() <= max {
        return s;
    }
    let mut cut = max;
    while cut > 0 && !s.is_char_boundary(cut) {
        cut -= 1;
    }
    &s[..cut]
}

/// 取尾部 n 字节，同样不切在字符中间
fn tail_bytes(s: &str, n: usize) -> &str {
    if s.len() <= n {
        return s;
    }
    let mut start = s.len() - n;
    while start < s.len() && !s.is_char_boundary(start) {
        start += 1;
    }
    &s[start..]
}

fn esc(s: &str) -> String {
    let mut o = String::with_capacity(s.len() + 8);
    for ch in s.chars() {
        match ch {
            '"' => o.push_str("\\\""),
            '\\' => o.push_str("\\\\"),
            '\n' => o.push_str("\\n"),
            '\r' => o.push_str("\\r"),
            '\t' => o.push_str("\\t"),
            c if (c as u32) < 0x20 => o.push_str(&format!("\\u{:04x}", c as u32)),
            c => o.push(c),
        }
    }
    o
}

// 极简 JSON 字段提取（够用即可，不是完整解析器）
fn json_str(body: &str, key: &str) -> Option<String> {
    let pat = format!("\"{}\"", key);
    let i = body.find(&pat)?;
    let rest = &body[i + pat.len()..];
    let colon = rest.find(':')?;
    let rest = rest[colon + 1..].trim_start();
    if !rest.starts_with('"') {
        return None;
    }
    let mut out = String::new();
    let mut chars = rest[1..].chars();
    while let Some(c) = chars.next() {
        match c {
            '"' => return Some(out),
            '\\' => match chars.next() {
                Some('n') => out.push('\n'),
                Some('r') => out.push('\r'),
                Some('t') => out.push('\t'),
                Some('"') => out.push('"'),
                Some('\\') => out.push('\\'),
                Some('u') => {
                    let hex: String = chars.by_ref().take(4).collect();
                    if let Ok(n) = u32::from_str_radix(&hex, 16) {
                        if let Some(ch) = char::from_u32(n) {
                            out.push(ch);
                        }
                    }
                }
                Some(o) => out.push(o),
                None => break,
            },
            c => out.push(c),
        }
    }
    None
}

fn json_num(body: &str, key: &str) -> Option<u64> {
    let pat = format!("\"{}\"", key);
    let i = body.find(&pat)?;
    let rest = &body[i + pat.len()..];
    let colon = rest.find(':')?;
    let rest = rest[colon + 1..].trim_start();
    let digits: String = rest.chars().take_while(|c| c.is_ascii_digit()).collect();
    digits.parse().ok()
}

// ---------------- 云模式（云开发中转）----------------

fn exe_dir() -> std::path::PathBuf {
    std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(|d| d.to_path_buf()))
        .unwrap_or_else(|| std::path::PathBuf::from("."))
}

fn read_trim(path: &Path) -> Option<String> {
    std::fs::read_to_string(path)
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

#[cfg(windows)]
fn no_window(c: &mut Command) {
    c.creation_flags(CREATE_NO_WINDOW);
}
#[cfg(not(windows))]
fn no_window(_c: &mut Command) {}

/// 找本机浏览器可执行文件，优先 Edge，其次 Chrome。
/// 先检查 Edge 的所有安装位置，再考虑 Chrome。
#[cfg(not(windows))]
fn find_browser() -> Option<String> {
    let pf = env::var("ProgramFiles").unwrap_or_else(|_| String::from(r"C:\Program Files"));
    let pf86 = env::var("ProgramFiles(x86)").unwrap_or_else(|_| String::from(r"C:\Program Files (x86)"));
    let local = env::var("LOCALAPPDATA").unwrap_or_default();
    for rel in [r"Microsoft\Edge\Application\msedge.exe", r"Google\Chrome\Application\chrome.exe"] {
        for base in [&pf, &pf86, &local] {
            if base.is_empty() { continue; }
            let path = Path::new(base).join(rel);
            if path.is_file() { return Some(path.to_string_lossy().into_owned()); }
        }
    }
    None
}

/// 用浏览器「应用窗口模式」打开控制台：没有地址栏、没有标签页，
/// 返回值仅代表浏览器进程启动，窗口是否打开由控制台连接确认。
#[cfg(not(windows))]
fn try_app_browser(url: &str) -> bool {
    if let Some(browser) = find_browser() {
        // 注意：这里不能加 CREATE_NO_WINDOW（no_window）——那个标志会连浏览器的
        // GUI 窗口一起隐藏掉，用户就什么都看不到了。只有回退分支的 cmd 才需要它。
        let mut c = Command::new(&browser);
        c.args([
            &format!("--app={}", url),
            "--new-window",
            "--window-size=1180,860",
            "--window-position=90,60",
            "--no-first-run",
            "--no-default-browser-check",
        ]);
        if c.spawn().is_ok() { return true; }
    }
    false
}

fn curl(method: &str, url: &str, key: &str, body: Option<&str>) -> Result<String, String> {
    let mut args: Vec<String> = vec![
        "-s".into(),
        "--max-time".into(),
        "25".into(),
        "-X".into(),
        method.into(),
        "-H".into(),
        format!("Authorization: Bearer {}", key),
        "-H".into(),
        "Content-Type: application/json".into(),
    ];
    let mut tmp: Option<std::path::PathBuf> = None;
    if let Some(b) = body {
        let p = std::env::temp_dir().join(format!("kc-body-{}.json", std::process::id()));
        std::fs::write(&p, b).map_err(|e| e.to_string())?;
        args.push("--data-binary".into());
        args.push(format!("@{}", p.to_string_lossy()));
        tmp = Some(p);
    }
    args.push(url.to_string());

    let mut c = Command::new("curl.exe");
    c.args(&args)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .stdin(Stdio::null());
    no_window(&mut c);
    let out = c.output().map_err(|e| format!("调用 curl 失败: {}", e))?;
    if let Some(p) = tmp {
        let _ = std::fs::remove_file(p);
    }
    if !out.status.success() {
        return Err(format!(
            "curl 退出码 {:?}: {}",
            out.status.code(),
            String::from_utf8_lossy(&out.stderr).trim()
        ));
    }
    Ok(String::from_utf8_lossy(&out.stdout).to_string())
}

fn urlencode(s: &str) -> String {
    let mut o = String::new();
    for b in s.as_bytes() {
        match *b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => o.push(*b as char),
            _ => o.push_str(&format!("%{:02X}", b)),
        }
    }
    o
}

fn list_objects(json: &str) -> Vec<String> {
    list_objects_in(json, "list")
}

/// 按数组键提取对象列表（sync 响应里 commands/termIn/agentIn 是各自独立的数组）
fn list_objects_in(json: &str, key: &str) -> Vec<String> {
    let mut out = Vec::new();
    let bytes = json.as_bytes();
    let pat = format!("\"{}\"", key);
    let lpos = match find_sub(bytes, pat.as_bytes()) {
        Some(p) => p,
        None => return out,
    };
    let mut i = lpos;
    while i < bytes.len() && bytes[i] != b'[' {
        i += 1;
    }
    let mut depth: i32 = 0;
    let mut start = 0usize;
    let mut in_str = false;
    let mut esc = false;
    let mut k = i;
    while k < bytes.len() {
        let c = bytes[k];
        if in_str {
            if esc {
                esc = false;
            } else if c == b'\\' {
                esc = true;
            } else if c == b'"' {
                in_str = false;
            }
        } else {
            match c {
                b'"' => in_str = true,
                b'{' => {
                    if depth == 0 {
                        start = k;
                    }
                    depth += 1;
                }
                b'}' => {
                    depth -= 1;
                    if depth == 0 {
                        out.push(json[start..=k].to_string());
                    }
                }
                b']' if depth == 0 => break,
                _ => {}
            }
        }
        k += 1;
    }
    out
}

fn doc_id(obj: &str) -> Option<String> {
    if let Some(s) = json_str(obj, "_id") {
        return Some(s);
    }
    json_str(obj, "$oid")
}

fn run_cloud(cfg: Config) {
    let dir = exe_dir();

    let key = if !cfg.api_key.is_empty() {
        cfg.api_key.clone()
    } else {
        read_trim(&dir.join(".cloudbase-apikey")).unwrap_or_default()
    };
    if key.is_empty() {
        eprintln!("没找到服务密钥（.cloudbase-apikey）。");
        eprintln!("请下载完整 zip 分发包（内含密钥文件，解压后双击\"启动快传.cmd\"即可），");
        eprintln!("或把 .cloudbase-apikey 放到本 exe 同目录 / 用 --apikey 传入。");
        return;
    }

    let code = if !cfg.device_code.is_empty() {
        cfg.device_code.clone()
    } else {
        read_trim(&dir.join(".device-code")).unwrap_or_else(gen_token)
    };
    let _ = std::fs::write(dir.join(".device-code"), &code);

    let base = format!(
        "https://{}.api.tcloudbasegateway.com/v1/database/instances/(default)/databases/(default)",
        cfg.env_id
    );

    println!("==============================================");
    println!("  快传 · 电脑控制端（云模式） v{}", VERSION);
    println!("==============================================");
    println!("  云环境   : {}", cfg.env_id);
    println!("  配对码   : {}", code);
    println!("  危险命令 : {}", if cfg.unsafe_mode { "不拦截（--unsafe）" } else { "拦截" });
    println!("  主机     : {} ({})", hostname(), username());
    println!();

    let agents = detect_agents();
    if agents.is_empty() {
        println!("  已识别 Agent: （无）");
    } else {
        println!(
            "  已识别 Agent: {}",
            agents
                .iter()
                .map(|a| format!("{} {}", a.name, a.version))
                .collect::<Vec<_>>()
                .join(" / ")
        );
    }
    println!();
    println!("  正在轮询云数据库…  (Ctrl+C 退出)");
    println!("==============================================");

    let cmd_coll = if cfg.project.is_empty() { String::from("commands") } else { format!("commands.{}", cfg.project) };
    let dev_coll = if cfg.project.is_empty() { String::from("devices") } else { format!("devices.{}", cfg.project) };

    let mut tick: u64 = 0;
    let start = Instant::now();
    let trace = std::env::var("KC_GW_TRACE").ok().map(|v| v == "1").unwrap_or(false);
    loop {
        // 心跳：每 8 轮（约 12 秒）写一次设备信息
        if tick % 8 == 0 {
            heartbeat(&base, &key, &code, &agents, &dev_coll);
        }
        tick += 1;

        let q = urlencode("{\"status\":\"pending\"}");
        let url = format!("{}/collections/{}/documents?query={}&limit=5", base, cmd_coll, q);
        match curl("GET", &url, &key, None) {
            Ok(body) => {
                let docs = list_objects(&body);
                for d in docs {
                    handle_command(&base, &key, &code, &cfg, &d, &cmd_coll);
                }
            }
            Err(e) => {
                println!("  ! 轮询失败: {}", e);
                thread::sleep(Duration::from_secs(3));
            }
        }
        // 轮询间隔：教育版云函数的调用次数有免费额度，
        // 1.5 秒一次 ≈ 每天 5.7 万次，一天就能把额度耗光（-501003 exceed request limit）。
        // 5 秒一次降到每天 1.7 万次，手机端体感仍然够快。
        thread::sleep(Duration::from_millis(5000));
    }
}

fn handle_command(base: &str, key: &str, code: &str, cfg: &Config, doc: &str, cmd_coll: &str) {
    let id = match doc_id(doc) {
        Some(s) => s,
        None => return,
    };
    let payload = json_str(doc, "payload").unwrap_or_default();
    let kind = json_str(doc, "kind").unwrap_or_else(|| "shell".to_string());
    if payload.trim().is_empty() {
        update_doc(
            base,
            key,
            cmd_coll,
            &id,
            "{\"status\":\"error\",\"stderr\":\"空命令\"}",
        );
        return;
    }
    if kind == "shell" && !cfg.unsafe_mode {
        if let Some(bad) = dangerous(&payload) {
            let msg = format!("命令被拦截: 命中危险模式 {}", bad);
            update_doc(
                base,
                key,
                cmd_coll,
                &id,
                &format!(
                    "{{\"status\":\"error\",\"stderr\":\"{}\",\"finishedAt\":{}}}",
                    esc(&msg),
                    now_ms()
                ),
            );
            println!("  ✗ 拦截 {}\n    {}", payload, msg);
            return;
        }
    }

    println!("  $ {}", payload);
    update_doc(
        base,
        key,
        cmd_coll,
        &id,
        &format!(
            "{{\"status\":\"running\",\"startedAt\":{},\"deviceCode\":\"{}\"}}",
            now_ms(),
            esc(code)
        ),
    );

    let r = run_cmd(&payload, "", cfg.timeout_ms);
    let status = if r.timed_out {
        "timeout"
    } else if r.exit_code == 0 {
        "done"
    } else {
        "error"
    };
    let first = r.stdout.lines().next().unwrap_or("");
    println!("    → {} (exit {} · {}ms) {}", status, r.exit_code, r.ms, first);

    let patch = format!(
        "{{\"status\":\"{}\",\"stdout\":\"{}\",\"stderr\":\"{}\",\"exitCode\":{},\"ms\":{},\"timedOut\":{},\"finishedAt\":{}}}",
        status,
        esc(&r.stdout),
        esc(&r.stderr),
        r.exit_code,
        r.ms,
        r.timed_out,
        now_ms()
    );
    update_doc(base, key, cmd_coll, &id, &patch);
}

// $set 更新一条命令文档
fn update_doc(base: &str, key: &str, coll: &str, id: &str, set_fields: &str) {
    let body = format!(
        "{{\"query\":{{\"_id\":\"{}\"}},\"data\":{{\"$set\":{}}}}}",
        esc(id),
        set_fields
    );
    let url = format!("{}/collections/{}/documents", base, coll);
    if let Err(e) = curl("PATCH", &url, key, Some(&body)) {
        println!("  ! 回写失败: {}", e);
    }
}

fn heartbeat(base: &str, key: &str, code: &str, agents: &[AgentInfo], dev_coll: &str) {
    let q = urlencode(&format!("{{\"deviceCode\":\"{}\"}}", code));
    let url = format!("{}/collections/{}/documents?query={}&limit=1", base, dev_coll, q);
    let body_common = format!(
        "\"deviceCode\":\"{}\",\"name\":\"{}\",\"lastSeen\":{},\"agents\":{}",
        esc(code),
        esc(&hostname()),
        now_ms(),
        agents_json(agents)
    );

    match curl("GET", &url, key, None) {
        Ok(resp) => {
            let docs = list_objects(&resp);
            if docs.is_empty() {
                let body = format!("{{\"data\":[{{{}}}]}}", body_common);
                let post_url = format!("{}/collections/{}/documents", base, dev_coll);
                if let Err(e) = curl("POST", &post_url, key, Some(&body)) {
                    println!("  ! 设备注册失败: {}", e);
                }
            } else if let Some(id) = doc_id(&docs[0]) {
                let body = format!(
                    "{{\"query\":{{\"_id\":\"{}\"}},\"data\":{{\"$set\":{{{}}}}}}}",
                    esc(&id),
                    body_common
                );
                let patch_url = format!("{}/collections/{}/documents", base, dev_coll);
                if let Err(e) = curl("PATCH", &patch_url, key, Some(&body)) {
                    println!("  ! 心跳失败: {}", e);
                }
            }
        }
        Err(e) => println!("  ! 心跳查询失败: {}", e),
    }
}

fn now_ms() -> u128 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0)
}

// ---------------- 网关模式（云函数中继）----------------

// 本机口令：第一次运行时生成，保存在 exe 同目录的 .device-secret。
// 它只用来向云端证明「我还是这台电脑」，不是云开发的管理员密钥，
// 所以随 exe 分发也没有问题（口令对不上，云端直接拒绝登记）。
fn device_secret(dir: &Path) -> String {
    if let Some(s) = read_trim(&dir.join(".device-secret")) {
        if s.len() >= 16 {
            return s;
        }
    }
    let seed = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let mut v = seed ^ ((std::process::id() as u128) << 40);
    let mut s = String::new();
    for _ in 0..4 {
        v = v
            .wrapping_mul(6364136223846793005)
            .wrapping_add(1442695040888963407);
        s.push_str(&format!("{:08x}", (v >> 32) as u32));
    }
    let _ = std::fs::write(dir.join(".device-secret"), &s);
    s
}

// 用「配对码 + 本机口令」换设备令牌。成功后所有云端调用只带这个令牌，
// exe 不再需要、也不应该持有 .cloudbase-apikey。
fn device_enroll(url: &str, code: &str, secret: &str, confirm: &str) -> Result<String, String> {
    let body = format!(
        "{{\"action\":\"device_auth\",\"code\":\"{}\",\"secret\":\"{}\",\"confirmCode\":\"{}\"}}",
        code.replace('"', ""),
        secret.replace('"', ""),
        confirm.replace('"', "")
    );
    let r = gw_call(url, "", &body)?;
    if let Some(tok) = json_str(&r, "token") {
        if !tok.is_empty() {
            apply_binding(&r);
            return Ok(tok);
        }
    }
    Err(r.trim().to_string())
}

/// 用「配对码 + 本机口令」换一张设备令牌并写回 .device-token。
/// 启动时优先复用已有令牌；只有确实没有令牌、或旧令牌被云端拒绝时才调用它。
fn enroll_token(dir: &Path, url: &str, code: &str) -> Result<String, String> {
    let secret = device_secret(dir);
    let (cc, _, _) = confirm_state();
    let tok = device_enroll(url, code, &secret, &cc)?;
    if tok.is_empty() {
        return Err("云端没有返回设备令牌".into());
    }
    if let Err(e) = std::fs::write(dir.join(".device-token"), &tok) {
        klog(&format!("    [gw] 设备令牌写盘失败，本次仅用内存副本: {}", e));
    }
    Ok(tok)
}

/// 刚醒时最多跑几轮快轮询：给「手机刚发命令、电脑刚好被叫醒」这种情况留一个
/// 不用再等一次的窗口，之后立刻回到省电省额度的心跳节奏。
static WAKE_BURST: AtomicU64 = AtomicU64::new(0);

fn gw_call(url: &str, key: &str, body: &str) -> Result<String, String> {
    gw_call_timeout(url, key, body, 25)
}

/// 同 gw_call，但可指定 curl 的最长等待秒数（退出前发下线心跳时用 2 秒，不能拖住退出）。
fn gw_call_timeout(url: &str, key: &str, body: &str, max_secs: u64) -> Result<String, String> {
    // 不碰 %TEMP%、也不靠管道抓 stdout：
    // 受限环境（沙箱 / 组策略 / 某些 EDR）下创建管道会被拒（os error 5），
    // %TEMP% 也可能不可写。改成请求体、响应体、stderr 全落 exe 同目录的文件。
    let dir = exe_dir();
    let pid = std::process::id();
    // 控制台查绑定与长轮询可并行，不能共享同一组请求文件。
    static REQUEST_ID: AtomicU64 = AtomicU64::new(0);
    let request_id = REQUEST_ID.fetch_add(1, Ordering::Relaxed);
    let req = dir.join(format!(".kc-req-{pid}-{request_id}.json"));
    let rsp = dir.join(format!(".kc-rsp-{pid}-{request_id}.json"));
    let errf = dir.join(format!(".kc-err-{pid}-{request_id}.txt"));
    std::fs::write(&req, body).map_err(|e| format!("写请求体失败: {}", e))?;
    let _ = std::fs::remove_file(&rsp);
    let ef = std::fs::File::create(&errf).map_err(|e| format!("建 stderr 文件失败: {}", e))?;
    let mut c = Command::new("curl.exe");
    let secs = max_secs.to_string();
    c.args([
        "-s", "--max-time", &secs,
        "-X", "POST", url,
        "-H", &format!("Authorization: Bearer {}", key),
        "-H", "X-Tcb-Webfn: true",
        "-H", "Content-Type: application/json",
        "--data-binary", &format!("@{}", req.to_string_lossy()),
        "-o", &rsp.to_string_lossy(),
    ])
    .stdout(Stdio::null()).stderr(Stdio::from(ef)).stdin(Stdio::null());
    no_window(&mut c);
    let st = c.status().map_err(|e| format!("curl 启动失败: {}", e));
    let _ = std::fs::remove_file(&req);
    let st = st?;
    let out = std::fs::read_to_string(&rsp).unwrap_or_default();
    let err = std::fs::read_to_string(&errf).unwrap_or_default();
    let _ = std::fs::remove_file(&rsp);
    let _ = std::fs::remove_file(&errf);
    if !st.success() {
        return Err(format!("curl 退出码 {:?}: {}", st.code(), err.trim()));
    }
    if out.trim().is_empty() {
        return Err(format!("云端返回空响应{}", if err.trim().is_empty() { String::new() } else { format!("：{}", err.trim()) }));
    }
    Ok(out)
}

fn gw_json_url(s: &str) -> String {
    s.replace('\\', "\\\\").replace('"', "\\\"")
}

fn run_gateway(mut cfg: Config) {
    let dir = exe_dir();
    let code = cfg.device_code.clone();
    let _ = std::fs::write(dir.join(".device-code"), &code);
    if cfg.gw_url.is_empty() {
        // 开箱即用：不带 --gw 时走项目默认网关
        cfg.gw_url = DEFAULT_GW.to_string();
    }

    // 凭据优先级：
    //   1) 命令行 --apikey / .cloudbase-apikey（老路线，兼容用）
    //   2) .device-token（上次登记换来的设备令牌，默认路线，直接复用）
    //   3) 都没有才用配对码 + 本机口令去 device_auth 登记
    // 之前漏了 2)：每次启动都重新登记，云托管冷启动或一次网络抖动就会让控制台
    // 卡在「正在确认」等 2→4→8→16 秒退避，最短也要多付一次 RTT。
    let mut cred = if !cfg.api_key.is_empty() {
        cfg.api_key.clone()
    } else {
        read_trim(&dir.join(".cloudbase-apikey")).unwrap_or_default()
    };
    if cred.is_empty() {
        if let Some(tok) = read_trim(&dir.join(".device-token")) {
            if !tok.is_empty() {
                cred = tok;
            }
        }
    }
    if cred.is_empty() {
        let mut delay = 2;
        loop {
            match enroll_token(&dir, &cfg.gw_url, &code) {
                Ok(tok) => {
                    cred = tok;
                    break;
                }
                Err(e) if e.contains("device secret mismatch") => {
                    eprintln!("  设备身份不匹配，已停止登记。请核对本机配对文件，不要删除原口令。");
                    return;
                }
                Err(e) => {
                    eprintln!(
                        "  云端登记暂未成功（{}），{} 秒后重试。",
                        truncate_bytes(e.trim(), 160),
                        delay
                    );
                    thread::sleep(Duration::from_secs(delay));
                    delay = (delay * 2).min(60);
                }
            }
        }
    }

    println!("==============================================");
    println!("  快传 · 电脑控制端（网关模式） v{}", VERSION);
    println!("==============================================");
    // 退出时 console_lifetime::watch 会用它发下线心跳（手机端立刻看到离线）
    *OFFLINE_CTX.lock().unwrap_or_else(|e| e.into_inner()) =
        Some((cfg.gw_url.clone(), cred.clone(), code.clone()));
    println!("  网关     : {}", cfg.gw_url);
    println!("  配对码与动态确认码请在本机控制台查看");
    println!("  危险命令 : {}", if cfg.unsafe_mode { "不拦截（--unsafe）" } else { "拦截" });
    println!("  主机     : {} ({})", hostname(), username());

    // Agent 列表改由监听线程后台扫描（见上面 thread::spawn 里的 detect_agents），
    // 前台不再同步探测——hermes --version 单独就要 30 秒以上，同步扫会把启动时延拉到 20 秒。
    println!("  已识别 Agent: （后台扫描中，控制台页面会自动刷新）");
    println!();

    // 快捷方式只在缺失时补一个；已有的一律不动。
    // 历史教训有两条：
    //   1) 快捷方式指向旧构建 → 用户天天双击旧版，旧版 bug 被当成新版 bug；
    //   2) 每次启动都覆盖写 → 会把用户（或启动器）精心配好的 .lnk 冲掉，
    //      而且经 cmd.exe 中转启动时没有写桌面的权限，每次白烧一次 PowerShell 冷启动。
    {
        let self_exe = std::env::current_exe().unwrap_or_default();
        let ps = format!(
            "$d=[Environment]::GetFolderPath('Desktop'); $p=Join-Path $d '快传.lnk'; if(-not (Test-Path $p)){{$w=New-Object -ComObject WScript.Shell; $s=$w.CreateShortcut($p); $s.TargetPath='{}'; $s.WorkingDirectory='{}'; $s.Save()}}",
            self_exe.to_string_lossy(),
            dir.to_string_lossy()
        );
        let mut c = Command::new("powershell");
        c.args(["-NoProfile", "-Command", &ps]);
        no_window(&mut c);
        let _ = c.spawn();
    }

    // 兼容登记响应未提供 bound 的旧中继。不要把“尚未查询”当成“已解绑”。
    // 单独给 6 秒超时：云端抖动时最多等 6 秒就进主循环交给心跳/轮询自己重试，
    // 而不是被 25 秒默认超时把控制台的「正在确认」卡住半分钟。
    if !*POLLED.lock().unwrap_or_else(|e| e.into_inner()) {
        let q = format!("{{\"action\":\"device_self_status\",\"deviceCode\":\"{}\"}}", gw_json_url(&code));
        match gw_call_timeout(&cfg.gw_url, &cred, &q, 6) {
            Ok(reply) => {
                if !apply_binding(&reply) {
                    // 旧令牌失效（云端重置/换密钥）时凭本机口令自动续签，避免永远卡在连接中
                    klog("    [gw] 归属查询未给出结论，用本机口令续签设备令牌");
                    if let Ok(tok) = enroll_token(&dir, &cfg.gw_url, &code) {
                        cred = tok;
                        *OFFLINE_CTX.lock().unwrap_or_else(|e| e.into_inner()) =
                            Some((cfg.gw_url.clone(), cred.clone(), code.clone()));
                        if let Ok(r2) = gw_call_timeout(&cfg.gw_url, &cred, &q, 6) {
                            apply_binding(&r2);
                        }
                    }
                }
            }
            Err(e) => klog(&format!("    [gw] 归属查询失败（6s 内未通）: {}", e)),
        }
    }
    // 自检放后台线程：它只写进日志给人看，不该挡着首轮心跳和命令轮询
    {
        let (u, k) = (cfg.gw_url.clone(), cred.clone());
        thread::spawn(move || match gw_call_timeout(&u, &k, "{\"action\":\"ping\"}", 5) {
            Ok(r) => println!("  网关自检 : {}", r.trim()),
            Err(e) => println!("  网关自检失败: {}", e),
        });
    }
    println!();
    println!("  正在轮询云端…  (Ctrl+C 退出)");

    // 生成 6 位绑定确认码（10 分钟一换，未绑定期间一直有效）
    {
        let (_, _, bound) = confirm_state();
        if bound {
            println!("  已绑定账号，无需确认码");
        } else if *POLLED.lock().unwrap_or_else(|e| e.into_inner()) {
            println!("  等待小程序「云端添加」确认绑定");
        } else {
            println!("  尚未确认绑定状态，正在重试");
        }
    }
    println!("==============================================");

    // 首轮心跳：不等。detect_agents() 里 hermes --version 要 30 秒以上，
    // 前台同步扫会把「双击到能用」拖到 20 秒。这里先报空，12 秒后的那个心跳
    // 会走下面的重扫分支把完整列表补上。
    let mut hb_agents = agents_json(&[]);
    let mut term_sent = std::collections::HashMap::<String, u64>::new();
    let mut term_done = std::collections::HashMap::<String, String>::new();
    let mut last_hb: u128 = 0;
    let mut last_scan: u128 = 0;
    let mut last_reenroll: u128 = 0;
    let start = Instant::now();
    let trace = std::env::var("KC_GW_TRACE").ok().map(|v| v == "1").unwrap_or(false);
    loop {
        // 心跳与重扫描改为时间驱动：长轮询后循环周期不再固定
        let now = now_ms();
        if now.saturating_sub(last_hb) >= (if cfg.gw_fast { 12000 } else { KC_WAKE_HEARTBEAT_MS }) {
            last_hb = now;
            if now.saturating_sub(last_scan) >= 60000 {
                last_scan = now;
                let fresh = detect_agents();
                let fresh_json = agents_json(&fresh);
                // 只在智能体集合真的变了才打一行。以前是每 60 秒无条件打印，
                // 录演示视频时满屏滚动，看着像个调试窗口。
                if fresh_json != hb_agents {
                    println!("  [扫描] 智能体有变化：{} 个", fresh.len());
                }
                hb_agents = fresh_json;
            }
            let lan = local_ip().unwrap_or_default();
            // 已绑定的设备不再上报确认码，让云端字段清干净
            let (cc_now, _left, bound) = confirm_state();
            let cc_report = if bound { String::new() } else { cc_now };
            let body = format!(
                "{{\"action\":\"heartbeat\",\"sessionProtocol\":1,\"configProtocol\":1,\"deviceCode\":\"{}\",\"name\":\"{}\",\"agents\":{},\"lanIp\":\"{}\",\"lanPort\":{},\"confirmCode\":\"{}\"}}",
                esc(&code), esc(&hostname()), hb_agents, esc(&lan), cfg.port, esc(&cc_report)
            );
            if let Err(e) = gw_call(&cfg.gw_url, &cred, &body) {
                println!("  ! 心跳失败: {}", e);
            }
        }

        let fast = {
            let n = WAKE_BURST.load(Ordering::Relaxed);
            if n > 0 {
                WAKE_BURST.store(n.saturating_sub(1), Ordering::Relaxed);
                true
            } else {
                false
            }
        };
        let hold = if fast { 2000 } else { KC_WAKE_HOLD };
        // 一次请求拉全：命令 / 终端按键 / 智能体消息 / shell 状态。
        // 原来是 poll + agent_in + term_in + shell_get 四次串行 RTT，再固定 sleep 1200ms。
        // hold 不能超过云函数的执行超时：教育版默认 3 秒，之前写 15000 会让每次 sync
        // 都被云端掐断（ret_code 200401 Invoking task timed out after 3 seconds），
        // 表现就是「轮询失败: 云端返回空响应」。这里留 1 秒余量给冷启动和网络。
        let body = format!(
            "{{\"action\":\"sync\",\"deviceCode\":\"{}\",\"limit\":5,\"hold\":{}}}",
            esc(&code),
            hold
        );
        match gw_call(&cfg.gw_url, &cred, &body) {
            Ok(resp) => {
                // 设备令牌失效（云端重置过登记/换过密钥）时会一直回 unauthorized，
                // 别原地死等：每 30 秒用本机口令自动续签一次再继续。
                if top_bool(&resp, "ok") != Some(true) && now.saturating_sub(last_reenroll) >= 30_000 {
                    last_reenroll = now;
                    klog(&format!(
                        "    [gw] sync 未成功（{}），尝试续签设备令牌",
                        truncate_bytes(resp.trim(), 120)
                    ));
                    if let Ok(tok) = enroll_token(&dir, &cfg.gw_url, &code) {
                        cred = tok;
                        *OFFLINE_CTX.lock().unwrap_or_else(|e| e.into_inner()) =
                            Some((cfg.gw_url.clone(), cred.clone(), code.clone()));
                        continue;
                    }
                }
                // 诊断用：每次 sync 打一行，方便数调用次数（默认安静，只有 KC_GW_TRACE=1 时才打）
                if trace {
                    println!("  [sync] t={}ms hold={} burst={}", start.elapsed().as_millis(), hold, WAKE_BURST.load(Ordering::Relaxed));
                }
                if !fast && resp_has_work(&resp) {
                    WAKE_BURST.store(KC_WAKE_BURST, Ordering::Relaxed);
                    println!("  → 云端有活儿，进入 {} 轮快轮询", KC_WAKE_BURST);
                }
                // Only a successful, explicit ownership answer changes the local gate.
                // Older relays require a separate status call.
                if !apply_binding(&resp) {
                    let q = format!("{{\"action\":\"device_self_status\",\"deviceCode\":\"{}\"}}", gw_json_url(&code));
                    if let Ok(r) = gw_call(&cfg.gw_url, &cred, &q) { apply_binding(&r); }
                }
                if top_bool(&resp, "ok") != Some(true) || !*IS_BOUND.lock().unwrap_or_else(|e| e.into_inner()) {
                    thread::sleep(Duration::from_millis(KC_WAKE_GAP_MS));
                    continue;
                }
                for d in list_objects_in(&resp, "commands") {
                    gw_handle(&cfg.gw_url, &cred, &code, &cfg, &d);
                }

                // ---- 终端：shell 切换 / 重启 ----
                let parsed = json_str(&resp, "shell");
                let cur_shell = TERM_SHELL.lock().ok().and_then(|q| q.clone());
                if let Some(sh) = parsed {
                    match cur_shell.as_deref() {
                        // 首次读到云端值：只记住，绝不重置
                        None => {
                            if let Ok(mut g) = TERM_SHELL.lock() {
                                *g = Some(sh.clone());
                            }
                            if let Ok(guard) = TERM.lock() {
                                if guard.is_some() {
                                    let started = CUR_SHELL.lock().ok().and_then(|q| q.clone());
                                    if started.as_deref() != Some(sh.as_str()) {
                                        drop(guard);
                                        term_reset();
                                    }
                                }
                            }
                        }
                        Some(c) if c != sh.as_str() => {
                            klog(&format!("    [终端] 切换 shell -> {} (原 {})", sh, c));
                            if let Ok(mut g) = TERM_SHELL.lock() {
                                *g = Some(sh.clone());
                            }
                            let _ = terminal_sessions::set_shell("main", &sh);
                        }
                        _ => {}
                    }
                }
                if let Some(ra) = json_num(&resp, "restartAt") {
                    if ra > 0 {
                        let mut last = LAST_RESTART.lock().unwrap_or_else(|e| e.into_inner());
                        if *last != ra {
                            let first = *last == 0;
                            *last = ra;
                            if !first {
                                klog("    [终端] 收到重启请求，重建会话");
                                let _ = terminal_sessions::set_shell("main", &exec_shell_kind());
                                let body = format!(
                                    "{{\"action\":\"term_push\",\"deviceCode\":\"{}\",\"seq\":{},\"text\":\"\"}}",
                                    esc(&code),
                                    now_ms()
                                );
                                let _ = gw_call(&cfg.gw_url, &cred, &body);
                            }
                        }
                    }
                }

                // ---- Agent：拉取待发送的消息 ----
                for d in list_objects_in(&resp, "agentIn") {
                    let id = match doc_id(&d) { Some(x) => x, None => continue };
                    // 同 commands：非本机的消息一律丢弃，避免被别人的消息驱动
                    if json_str(&d, "deviceCode").unwrap_or_default() != code {
                        gw_update(&cfg.gw_url, &cred, &id, "{\"status\":\"error\",\"stderr\":\"不是发给本机的\"}");
                        continue;
                    }
                    let text = json_str(&d, "text").unwrap_or_default();
                    let agent = json_str(&d, "agent").unwrap_or_else(|| "claude".to_string());
                    let exe = json_str(&d, "exe").unwrap_or_else(|| agent.clone());
                    if text.trim().is_empty() { continue; }

                    klog(&format!("    [agent] 收到消息 -> {}", agent));
                    // 默认 headless：一次提问拿纯文本；显式 headless=0 才走常驻会话
                    let headless = json_str(&d, "headless").unwrap_or_else(|| "1".to_string());
                    if headless != "0" {
                        let args = agent_args(&exe, &text);
                        klog("    [agent] headless 开始请求");
                        let out = run_headless(&exe, &args, 150000);
                        let reply = match out {
                            Ok(s) => {
                                let c = strip_ansi(&s);
                                if c.trim().is_empty() { "（没有输出）".to_string() } else { c }
                            }
                            Err(e) => format!("（执行失败：{}）", e),
                        };
                        let body = format!(
                            "{{\"action\":\"agent_reply\",\"deviceCode\":\"{}\",\"id\":\"{}\",\"text\":\"{}\"}}",
                            esc(&code), gw_json_url(&id), esc(&reply)
                        );
                        let _ = gw_call(&cfg.gw_url, &cred, &body);
                        continue;
                    }

                    let mut reply;
                    match agent_ensure(&agent, &exe) {
                        Ok(_) => match agent_ask(&text, 90000) {
                            Ok(raw) => reply = strip_ansi(&raw),
                            Err(e) => reply = format!("（{}）", e),
                        },
                        Err(e) => reply = format!("（启动 {} 失败：{}）", agent, e),
                    }
                    if reply.trim().is_empty() {
                        reply = "（没有输出）".to_string();
                    }

                    let body = format!(
                        "{{\"action\":\"agent_reply\",\"deviceCode\":\"{}\",\"id\":\"{}\",\"text\":\"{}\"}}",
                        esc(&code), gw_json_url(&id), esc(&reply)
                    );
                    if let Err(e) = gw_call(&cfg.gw_url, &cred, &body) {
                        klog(&format!("    [agent] 回复失败: {}", e));
                    }
                }

                // ---- 终端：拉取手机端按键 ----
                for d in list_objects_in(&resp, "termIn") {
                    let id = match doc_id(&d) { Some(x) => x, None => continue };
                    // 同 commands：非本机的按键直接确认掉，别让它一直挂在队列里
                    if json_str(&d, "deviceCode").unwrap_or_default() != code {
                        let ack = format!("{{\"action\":\"term_ack\",\"id\":\"{}\"}}", gw_json_url(&id));
                        let _ = gw_call(&cfg.gw_url, &cred, &ack);
                        continue;
                    }
                    let sid = json_str(&d, "sid").unwrap_or_else(|| "main".into());
                    let data = json_str(&d, "data").unwrap_or_default();
                    let op = json_str(&d, "op").unwrap_or_else(|| "input".into());
                    let result = if let Some(error) = term_done.get(&id) {
                        if error.is_empty() { Ok(()) } else { Err(error.clone()) }
                    } else if json_num(&d, "expiresAt").map(|t| (t as u128) < now_ms()).unwrap_or(false) {
                        Err("终端操作已过期，请检查连接后重试".into())
                    } else { match op.as_str() {
                        "open" => terminal_sessions::open(&sid),
                        "close" if sid != "main" => {
                            close_session(&sid);
                            term_sent.remove(&sid);
                            terminal_sessions::close(&sid)
                        },
                        "shell" => terminal_sessions::set_shell(&sid, &json_str(&d, "shell").unwrap_or_default()),
                        "restart" => {
                            let shell = terminal_sessions::list().into_iter().find(|(s, _)| s == &sid)
                                .map(|(_, sh)| sh).unwrap_or_else(exec_shell_kind);
                            terminal_sessions::set_shell(&sid, &shell)
                        },
                        "input" => terminal_sessions::input(&sid, &data),
                        _ => Err("未知终端操作".into()),
                    }};
                    if let Err(e) = &result { klog(&format!("[term] {}: {}", sid, e)); }
                    let error = result.err().unwrap_or_default();
                    term_done.insert(id.clone(), error.clone());
                    let ack = format!("{{\"action\":\"term_ack\",\"id\":\"{}\",\"error\":\"{}\"}}",
                        gw_json_url(&id), esc(&error));
                    if let Ok(r) = gw_call(&cfg.gw_url, &cred, &ack) {
                        if r.contains("\"ok\":true") { term_done.remove(&id); }
                    }
                }
            }
            Err(e) => {
                println!("  ! 轮询失败: {}", e);
                thread::sleep(Duration::from_secs(3));
            }
        }

        // ---- 终端：推送新输出（每次循环都推，不再隔一轮）----
        for (sid, _) in terminal_sessions::list() {
            let Some((cur, chunk)) = terminal_sessions::snapshot(&sid) else { continue };
            if chunk.is_empty() || cur <= *term_sent.get(&sid).unwrap_or(&0) { continue; }
            let body = format!(
                "{{\"action\":\"term_push\",\"deviceCode\":\"{}\",\"sid\":\"{}\",\"seq\":{},\"running\":{},\"text\":\"{}\"}}",
                esc(&code), esc(&sid), cur, terminal_sessions::running(&sid), esc(&chunk)
            );
            match gw_call(&cfg.gw_url, &cred, &body) {
                Ok(r) if r.contains("\"ok\":true") => { term_sent.insert(sid, cur); },
                Ok(_) => klog("[term] 中继拒绝画面，稍后重试"),
                Err(e) => println!("  ! 终端输出推送失败: {}", e),
            }
        }
        // 不再固定 sleep 1200ms：sync 长轮询已承担等待；有数据时立刻进入下一轮。
        // 但省额度模式下 hold 只有几秒，不补一段间隔就成了每 5 秒一次调用；
        // 这里把空转频率压到每一次 sync 之间至少隔 KC_WAKE_GAP_MS。
        if !fast && WAKE_BURST.load(Ordering::Relaxed) == 0 {
            thread::sleep(Duration::from_millis(KC_WAKE_GAP_MS));
        }
    }
}

fn gw_update(url: &str, key: &str, id: &str, set_fields: &str) {
    let body = format!(
        "{{\"action\":\"update\",\"id\":\"{}\",\"patch\":{}}}",
        gw_json_url(id), set_fields
    );
    if let Err(e) = gw_call(url, key, &body) {
        println!("  ! 回写失败: {}", e);
    }
}

fn config_rpc(cfg: &Config, payload: &str) -> Result<String, String> {
    let action = json_str(payload, "action").unwrap_or_default();
    let (method, path) = match action.as_str() {
        "configs" => ("GET", "/configs"),
        "config_read" => ("POST", "/config_read"),
        "config_write" => ("POST", "/config_write"),
        "agent_profiles" => ("GET", "/agent_profiles"),
        "profile_read" => ("POST", "/profile_read"),
        "profile_write" => ("POST", "/profile_write"),
        _ => return Err("不支持的配置操作".into()),
    };
    if payload.len() > 1_200_000 { return Err("配置请求过大".into()); }
    let mut stream = TcpStream::connect(("127.0.0.1", cfg.port)).map_err(|e| e.to_string())?;
    stream.set_read_timeout(Some(Duration::from_secs(15))).map_err(|e| e.to_string())?;
    stream.set_write_timeout(Some(Duration::from_secs(15))).map_err(|e| e.to_string())?;
    let request = format!("{} {} HTTP/1.1\r\nHost: 127.0.0.1\r\nX-KC-Token: {}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
        method, path, cfg.token, payload.len(), payload);
    stream.write_all(request.as_bytes()).map_err(|e| e.to_string())?;
    let reply = read_local_response(&mut stream)?;
    reply.split_once("\r\n\r\n").map(|(_, body)| body.to_string()).ok_or("配置响应不完整".into())
}

fn read_local_response(stream: &mut TcpStream) -> Result<String, String> {
    let mut data = Vec::new();
    let mut buf = [0u8; 4096];
    loop {
        if let Some(end) = find_sub(&data, b"\r\n\r\n") {
            let header = String::from_utf8_lossy(&data[..end]);
            let length = header.lines().find_map(|line| {
                let (k, v) = line.split_once(':')?;
                if k.eq_ignore_ascii_case("content-length") { v.trim().parse::<usize>().ok() } else { None }
            }).ok_or("响应缺少 Content-Length")?;
            if length > 1_500_000 { return Err("配置响应过大".into()); }
            if data.len() >= end + 4 + length {
                data.truncate(end + 4 + length);
                return String::from_utf8(data).map_err(|e| e.to_string());
            }
        }
        if data.len() > 1_510_000 { return Err("配置响应过大".into()); }
        let n = stream.read(&mut buf).map_err(|e| e.to_string())?;
        if n == 0 { return Err("配置响应不完整".into()); }
        data.extend_from_slice(&buf[..n]);
    }
}

fn gw_handle(url: &str, key: &str, code: &str, cfg: &Config, doc: &str) {
    let id = match doc_id(doc) { Some(s) => s, None => return };
    let payload = json_str(doc, "payload").unwrap_or_default();
    let kind = json_str(doc, "kind").unwrap_or_else(|| "shell".to_string());
    // 只执行明确发给本机配对码的命令。relay 的待执行队列是全局的，
    // 这里不过滤的话，任何人往队列里塞一条都会被本机执行（等价于远程命令执行）。
    let target = json_str(doc, "deviceCode").unwrap_or_default();
    if target != code {
        println!("  ✗ 丢弃非本机命令（deviceCode={} 本机={}）", target, code);
        gw_update(url, key, &id, "{\"status\":\"error\",\"stderr\":\"命令不是发给本机的，已丢弃\"}");
        return;
    }
    if kind == "config" {
        if json_num(doc, "expiresAt").map(|t| (t as u128) < now_ms()).unwrap_or(false) {
            gw_update(url, key, &id, "{\"status\":\"error\",\"stderr\":\"配置操作已过期，请重新读取后再试\"}");
            return;
        }
        // Reuse exactly the authenticated local allowlist/masking/backup path.
        // Never log configuration content or interpret it as a shell command.
        match config_rpc(cfg, &payload) {
            Ok(reply) => gw_update(url, key, &id, &format!(
                "{{\"status\":\"done\",\"stdout\":\"{}\",\"exitCode\":0}}", esc(&reply))),
            Err(e) => gw_update(url, key, &id, &format!(
                "{{\"status\":\"error\",\"stderr\":\"{}\"}}", esc(&e))),
        }
        return;
    }
    if payload.trim().is_empty() {
        gw_update(url, key, &id, "{\"status\":\"error\",\"stderr\":\"空命令\"}");
        return;
    }
    if kind == "shell" && !cfg.unsafe_mode {
        if let Some(bad) = dangerous(&payload) {
            let msg = format!("命令被拦截: 命中危险模式 {}", bad);
            gw_update(url, key, &id, &format!(
                "{{\"status\":\"error\",\"stderr\":\"{}\",\"finishedAt\":{}}}", esc(&msg), now_ms()));
            println!("  ✗ 拦截 {}\n    {}", payload, msg);
            return;
        }
    }

    // 云端来的 agent 任务：交给智能体跑，不能当 shell 命令执行
    if kind == "agent" {
        // 优先用 exe 路径判断该走哪种命令行；agent 只是显示名，作兜底
        let who = json_str(doc, "exe")
            .filter(|s| !s.trim().is_empty())
            .or_else(|| json_str(doc, "agent"))
            .unwrap_or_default();
        if who.trim().is_empty() {
            gw_update(url, key, &id, &format!(
                "{{\"status\":\"error\",\"stderr\":\"任务缺少 agent 字段\",\"finishedAt\":{}}}", now_ms()));
            println!("  ✗ agent 任务缺 agent 字段");
            return;
        }
        let args = agent_args(&who, &payload);
        klog("    [云端 agent] 开始请求");
        // 不先回写 running：省一次云 RTT；执行中状态由小程序本地记录承担
        match run_headless(&who, &args, 180000) {
            Ok(raw) => {
                let reply = strip_ansi(&raw);
                gw_update(url, key, &id, &format!(
                    "{{\"status\":\"done\",\"stdout\":\"{}\",\"stderr\":\"\",\"exitCode\":0,\"timedOut\":false,\"finishedAt\":{}}}",
                    esc(reply.trim()), now_ms()));
                println!("  ✓ agent 完成");
            }
            Err(e) => {
                gw_update(url, key, &id, &format!(
                    "{{\"status\":\"error\",\"stderr\":\"{}\",\"finishedAt\":{}}}", esc(&e), now_ms()));
                println!("  ✗ agent 失败: {}", e);
            }
        }
        return;
    }

    println!("  $ {}", payload);

    // 多开：sid 优先取 doc 字段；没有就认 payload 前缀 @sid=xxx@。
    // 用前缀是为了不改中继的报文格式（省一次云函数部署）。
    let mut sid = json_str(doc, "sid").unwrap_or_default();
    let mut body_cmd = payload.clone();
    if let Some(rest) = body_cmd.strip_prefix("@sid=") {
        if let Some(p) = rest.find('@') {
            if sid.trim().is_empty() {
                sid = rest[..p].to_string();
            }
            body_cmd = rest[p + 1..].to_string();
        }
    }
    if sid.trim().is_empty() {
        sid = String::from("main");
    }

    // 全部交给该会话的常驻 Shell 顺序执行：cd / export / 环境状态都能延续，
    // 也不用再给 cd 写特判，更不会每条命令都新起一个进程。
    match term_run_sid(&sid, &body_cmd, cfg.timeout_ms) {
        Ok((out, xcode)) => {
            println!("    → done(exit {}) {}", xcode, out.lines().next().unwrap_or(""));
            let set = format!(
                "{{\"status\":\"{}\",\"stdout\":\"{}\",\"stderr\":\"\",\"exitCode\":{},\"ms\":0,\"timedOut\":false,\"finishedAt\":{}}}",
                if xcode == 0 { "done" } else { "error" }, esc(&out), xcode, now_ms());
            gw_update(url, key, &id, &set);
        }
        Err(e) => {
            println!("    → 失败 {}", e);
            let set = format!(
                "{{\"status\":\"error\",\"stderr\":\"{}\",\"finishedAt\":{}}}",
                esc(&e), now_ms());
            gw_update(url, key, &id, &set);
        }
    }
}

// ---------------- 常驻终端会话（Git Bash）----------------

struct TermSession {
    writer: Box<dyn std::io::Write + Send>,
    buf: std::sync::Arc<Mutex<Vec<(u64, String)>>>,
    seq: std::sync::Arc<Mutex<u64>>,
    /// 原始输出流（不是 VT 屏幕快照）。
    /// buf 是给界面看的整屏快照，只在画面变化时更新；
    /// 想让「执行一条命令再取结果」跑通，必须另有一条不丢字的通道。
    raw: std::sync::Arc<Mutex<String>>,
}

static TERM: Mutex<Option<TermSession>> = Mutex::new(None);

// 跑命令用的 Shell，和终端界面那个 ConPTY 会话分开：
// ConPTY 的输入管道写进去的命令 bash 收不到（实测），
// 而管道版 bash 能正常读命令、保留 cd/env 状态。
// ---------------- 多开：一个 sid 一个常驻 shell ----------------
//
// 以前全进程只有一个执行用 shell，手机端「多开」只是多贴了几个标签，
// 切来切去还是同一条会话，cd/env 全串在一起。
// 现在按 sid 分开：每个标签拿到自己独立的 shell 进程和输出缓冲。

struct ExecSess {
    stdin: Box<dyn std::io::Write + Send>,
    raw: std::sync::Arc<Mutex<String>>,
    shell: String,
}

static EXEC_MAP: std::sync::OnceLock<Mutex<std::collections::HashMap<String, ExecSess>>> =
    std::sync::OnceLock::new();

fn exec_map() -> &'static Mutex<std::collections::HashMap<String, ExecSess>> {
    EXEC_MAP.get_or_init(|| Mutex::new(std::collections::HashMap::new()))
}

/// 当前想要的 shell 类型（云端设置的那个），没设置就 gitbash
fn exec_shell_kind() -> String {
    TERM_SHELL
        .lock()
        .ok()
        .and_then(|q| q.clone())
        .unwrap_or_else(|| String::from("gitbash"))
}

/// 起一个只带 stdin/stdout 的 shell（不起 ConPTY，不渲染界面）
fn spawn_exec_shell(kind: &str) -> Result<(Box<dyn std::io::Write + Send>, std::sync::Arc<Mutex<String>>), String> {
    let mut c = match kind {
        "cmd" => {
            let mut x = Command::new("cmd.exe");
            x.arg("/Q");
            x
        }
        "powershell" => {
            let mut x = Command::new("powershell.exe");
            x.args(["-NoLogo", "-NoProfile", "-Command", "-"]);
            x
        }
        _ => {
            let mut x = Command::new(bash_path());
            x.args(["--norc", "--noprofile"]);
            x.env("PS1", "");
            x.env("TERM", "dumb");
            x
        }
    };
    c.stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    c.creation_flags(CREATE_NO_WINDOW);
    let mut child = c.spawn().map_err(|e| format!("启动命令 Shell 失败: {}", e))?;
    let stdin = child.stdin.take().ok_or("no stdin")?;
    let out = child.stdout.take().ok_or("no stdout")?;
    let err = child.stderr.take();

    let raw: std::sync::Arc<Mutex<String>> = std::sync::Arc::new(Mutex::new(String::new()));

    let r1 = raw.clone();
    let mut o = out;
    thread::spawn(move || {
        let mut tmp = [0u8; 4096];
        loop {
            match o.read(&mut tmp) {
                Ok(0) => break,
                Ok(k) => push_raw(&r1, &String::from_utf8_lossy(&tmp[..k])),
                Err(_) => break,
            }
        }
    });
    if let Some(mut e) = err {
        let r2 = raw.clone();
        thread::spawn(move || {
            let mut tmp = [0u8; 4096];
            loop {
                match e.read(&mut tmp) {
                    Ok(0) => break,
                    Ok(k) => push_raw(&r2, &String::from_utf8_lossy(&tmp[..k])),
                    Err(_) => break,
                }
            }
        });
    }

    klog(&format!("    [term] 命令 Shell 已建立（管道, {}）", kind));
    Ok((Box::new(stdin), raw))
}

/// 取（必要时建）某个 sid 的 shell，返回它的输出缓冲
fn ensure_session(sid: &str, kind: &str) -> Result<std::sync::Arc<Mutex<String>>, String> {
    let sid = if sid.trim().is_empty() { "main" } else { sid.trim() };
    if let Ok(m) = exec_map().lock() {
        if let Some(s) = m.get(sid) {
            return Ok(s.raw.clone());
        }
    }
    let (stdin, raw) = spawn_exec_shell(kind)?;
    let arc = raw.clone();
    let mut m = exec_map().lock().map_err(|_| "exec lock".to_string())?;
    m.insert(
        sid.to_string(),
        ExecSess {
            stdin,
            raw,
            shell: kind.to_string(),
        },
    );
    Ok(arc)
}

fn ensure_exec_shell() -> Result<std::sync::Arc<Mutex<String>>, String> {
    let kind = exec_shell_kind();
    ensure_session("main", &kind)
}

/// 关掉某个会话（标签关掉时调用），不影响别的 sid
fn close_session(sid: &str) {
    if let Ok(mut m) = exec_map().lock() {
        m.remove(sid);
    }
}

/// 当前活着哪些会话：sid -> shell
fn list_sessions() -> Vec<(String, String)> {
    let mut v: Vec<(String, String)> = exec_map()
        .lock()
        .map(|m| m.iter().map(|(k, s)| (k.clone(), s.shell.clone())).collect())
        .unwrap_or_default();
    v.sort();
    v
}
static TERM_PC: Mutex<Option<isize>> = Mutex::new(None);

fn bash_path() -> String {
    let cands = [
        r"C:\Program Files\Git\bin\bash.exe",
        r"C:\Program Files (x86)\Git\bin\bash.exe",
        r"C:\Program Files\Git\usr\bin\bash.exe",
    ];
    for c in cands {
        if Path::new(c).is_file() {
            return c.to_string();
        }
    }
    String::from("bash.exe")
}

/// 本机可用的终端环境（给小程序「选择终端环境」页做自动检测用）
/// 返回 {"cur":"gitbash","list":[{"id":"gitbash","ok":true}, ...]}
fn shells_json() -> String {
    let bash_ok = Path::new(&bash_path()).is_file();
    let cmd_ok = Path::new(r"C:\Windows\System32\cmd.exe").is_file();
    let ps_ok = [
        r"C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe",
        r"C:\Windows\System32\powershell.exe",
    ]
    .iter()
    .any(|p| Path::new(p).is_file());
    let cur = TERM_SHELL
        .lock()
        .ok()
        .and_then(|q| q.clone())
        .or_else(|| CUR_SHELL.lock().ok().and_then(|q| q.clone()))
        .unwrap_or_else(|| String::from("gitbash"));
    format!(
        "{{\"cur\":\"{}\",\"list\":[{{\"id\":\"gitbash\",\"ok\":{}}},{{\"id\":\"cmd\",\"ok\":{}}},{{\"id\":\"powershell\",\"ok\":{}}}]}}",
        esc(&cur),
        bash_ok,
        cmd_ok,
        ps_ok
    )
}

/// 往原始流里追加，只保留尾部 256KB，避免长会话吃内存
fn push_raw(raw: &std::sync::Arc<Mutex<String>>, text: &str) {
    if let Ok(mut r) = raw.lock() {
        r.push_str(text);
        if r.len() > 262144 {
            let cut = r.len() - 262144;
            let cut = r.as_bytes().iter().skip(cut).position(|b| (*b & 0xC0) != 0x80).map(|i| i + cut).unwrap_or(cut);
            *r = r[cut..].to_string();
        }
    }
}

fn push_chunk(buf: &std::sync::Arc<Mutex<Vec<(u64, String)>>>, seq: &std::sync::Arc<Mutex<u64>>, text: String) {
    if let (Ok(mut q), Ok(mut bb)) = (seq.lock(), buf.lock()) {
        *q = (now_ms() as u64).max(q.saturating_add(1));
        bb.push((*q, text));
        if bb.len() > 800 {
            bb.remove(0);
        }
    }
}

/// 在常驻 Shell 里顺序执行一条命令，返回它的输出。
///
/// 以前每条命令都新起一个进程，导致 cd/env 状态不保留，还要给 cd 写特判。
/// 现在直接写进那个唯一的 shell，用 echo 哨兵判断哪一行结束了。
fn term_run(cmd: &str, timeout_ms: u64) -> Result<(String, i32), String> {
    term_run_sid("main", cmd, timeout_ms)
}

/// 在指定会话里执行一条命令。sid 不同就是完全独立的 shell：
/// 各自的 cwd、export、进程表互不干扰。
fn term_run_sid(sid: &str, cmd: &str, timeout_ms: u64) -> Result<(String, i32), String> {
    return term_run_pipe(sid, cmd, timeout_ms);
}

fn term_run_pipe(sid: &str, cmd: &str, timeout_ms: u64) -> Result<(String, i32), String> {
    let kind = exec_shell_kind();
    let raw = ensure_session(sid, &kind)?;
    let token = format!("__KC_END_{}__", now_ms());
    // 记下基线：raw 是累积的，只看本次新增的部分，否则会命中上一条命令的哨兵
    let base = raw.lock().map(|r| r.len()).unwrap_or(0);
    {
        let mut m = exec_map().lock().map_err(|_| "exec lock".to_string())?;
        let s = m.get_mut(if sid.trim().is_empty() { "main" } else { sid.trim() })
            .ok_or_else(|| "命令 Shell 未建立".to_string())?;
        let w = &mut s.stdin;
        // 三种 shell 判定退出码的写法不一样
        let tail = match kind.as_str() {
            "cmd" => format!("echo {} %ERRORLEVEL%", token),
            "powershell" => format!("Write-Output \"{} $LASTEXITCODE\"", token),
            _ => format!("echo {} $?", token),
        };
        let line = format!("{}\n{}\n", cmd.trim_end_matches(['\r', '\n']), tail);
        w.write_all(line.as_bytes())
            .map_err(|e| format!("写入失败: {}", e))?;
        let _ = w.flush();
    }
    let start = Instant::now();
    loop {
        if start.elapsed() > Duration::from_millis(timeout_ms) {
            return Err(format!("命令超时（{}ms）", timeout_ms));
        }
        thread::sleep(Duration::from_millis(50));
        let all = raw.lock().map(|r| r.clone()).unwrap_or_default();
        if all.len() <= base {
            continue;
        }
        let seg = &all[base..];
        if let Some(pos) = seg.rfind(&token) {
            // 非交互 bash 不回显命令，seg[..pos] 就是纯输出
            let mut s = strip_ansi(&seg[..pos]);
            if let Some(q) = s.find("__KC_END_") {
                s.truncate(q);
            }
            let code = seg[pos + token.len()..]
                .trim_start()
                .chars()
                .take_while(|c| c.is_ascii_digit())
                .collect::<String>()
                .parse::<i32>()
                .unwrap_or(0);
            return Ok((s.trim().to_string(), code));
        }
    }
}

fn term_run_legacy(cmd: &str, timeout_ms: u64) -> Result<String, String> {
    let fresh = ensure_term2()?;
    if fresh {
        // 刚拉起来的 bash 还没进入可读状态，立刻写会被吞掉。
        // 固定 sleep 靠不住（冷启动可能 2 秒），改成等它真的有输出为止。
        let probe = {
            let g = TERM.lock().map_err(|_| "term lock".to_string())?;
            g.as_ref().map(|s| s.raw.clone())
        };
        if let Some(raw) = probe {
            let t0 = Instant::now();
            loop {
                let n = raw.lock().map(|r| r.len()).unwrap_or(0);
                if n > 0 || t0.elapsed() > Duration::from_millis(8000) {
                    break;
                }
                thread::sleep(Duration::from_millis(60));
            }
            klog(&format!("    [term] shell 就绪，用时 {}ms", t0.elapsed().as_millis()));
        }
    }
    let token = format!("__KC_END_{}__", now_ms());
    let buf = {
        let mut g = TERM.lock().map_err(|_| "term lock".to_string())?;
        let s = g.as_mut().ok_or_else(|| "终端未建立".to_string())?;
        let line = format!("{}\necho {}\n", cmd.trim_end_matches(['\r', '\n']), token);
        s.writer
            .write_all(line.as_bytes())
            .map_err(|e| format!("写入失败: {}", e))?;
        let _ = s.writer.flush();
        s.raw.clone()
    };

    let start = Instant::now();
    loop {
        if start.elapsed() > Duration::from_millis(timeout_ms) {
            return Err(format!("命令超时（{}ms）", timeout_ms));
        }
        thread::sleep(Duration::from_millis(100));

        let all: String = {
            let r = buf.lock().map_err(|_| "raw lock".to_string())?;
            r.clone()
        };
        if let Some(pos) = all.rfind(&token) {
            let head = &all[..pos];
            // 去掉命令本身被回显的那一段
            let body = match head.rfind(cmd.trim()) {
                Some(i) => &head[i + cmd.trim().len()..],
                None => head,
            };
            // 原始流里，哨兵那行 echo 的残影落在输出之后，直接在那儿截断
            let mut s = strip_ansi(body);
            if let Some(q) = s.find("__KC_END_") {
                s.truncate(q);
            }
            if let Some(q) = s.rfind("$ echo") {
                s.truncate(q);
            }
            return Ok(s.trim().to_string());
        }
    }
}

// 默认：管道版 bash（无 TTY，但普通命令都能跑）
fn ensure_term() -> Result<(), String> { ensure_term2().map(|_| ()) }

/// 同 ensure_term，但告诉调用方这次是不是刚新建的会话
fn ensure_term2() -> Result<bool, String> {
    let mut g = TERM.lock().map_err(|e| format!("term lock 中毒: {}", e))?;
    if g.is_some() {
        klog("    [term] ensure_term: 复用已有会话");
        return Ok(false);
    }
    klog("    [term] ensure_term: 当前无会话，准备新建");

    let use_pty = env::var("KC_PTY").map(|v| v != "0").unwrap_or(true);

    let buf: std::sync::Arc<Mutex<Vec<(u64, String)>>> = std::sync::Arc::new(Mutex::new(Vec::new()));
    let seq: std::sync::Arc<Mutex<u64>> = std::sync::Arc::new(Mutex::new(0));
    let raw: std::sync::Arc<Mutex<String>> = std::sync::Arc::new(Mutex::new(String::new()));

    if use_pty {
        #[cfg(windows)]
        {
            // 环境变量优先：方便在不动云端配置的情况下换 shell 调试（KC_TERM_SHELL=cmd）
            let which = env::var("KC_TERM_SHELL").ok()
                .or_else(|| TERM_SHELL.lock().ok().and_then(|q| q.clone()))
                .unwrap_or_else(|| String::from("gitbash"));
            let cmdline = match env::var("KC_TERM_CMD").ok() {
                // 调试：整条命令行直接覆盖（KC_TERM_CMD="cmd.exe /c echo hi"）
                Some(c) => c,
                None => match which.as_str() {
                    "cmd" => String::from("cmd.exe /K"),
                    "powershell" => String::from("powershell.exe -NoLogo"),
                    _ => format!("\"{}\" --norc --noprofile -i", bash_path()),
                },
            };
            klog(&format!("    [终端] 启动 shell = {}", cmdline));
            if let Ok(mut c) = CUR_SHELL.lock() {
                *c = Some(which.clone());
            }
            let p = match pty::spawn(&cmdline, TERM_COLS, TERM_ROWS) {
                Ok(p) => p,
                Err(e) => {
                    klog(&format!("    [pty] 创建失败，回退管道: {}", e));
                    drop(g);
                    std::env::set_var("KC_PTY", "0");
                    return ensure_term2();
                }
            };

            let mut reader = p.reader;
            let b = buf.clone();
            let s = seq.clone();
            let rawbuf = raw.clone();
            // 本会话的世代号：旧会话的线程即使还活着，也不会再污染屏幕
            let my_gen = vt_gen_bump("term");
            thread::spawn(move || {
                let mut tmp = [0u8; 4096];
                let mut total = 0usize;
                loop {
                    match reader.read(&mut tmp) {
                        Ok(0) => { klog(&format!("    [pty] 读取结束: EOF 共 {} 字节", total)); break; }
                        Ok(n) => {
                            total += n;

                            let chunk = String::from_utf8_lossy(&tmp[..n]).to_string();
                            push_raw(&rawbuf, &chunk); // 原始流：给命令执行用
                            // 先灌进屏幕网格，只有画面变化时推整屏快照
                            if let Some(snap) = vt_feed("term", my_gen, &chunk) {
                                push_chunk(&b, &s, snap);
                            }
                        }
                        Err(e) => { klog(&format!("    [pty] 读取错误: {}", e)); break; }
                    }
                }
            });
            *g = Some(TermSession { writer: Box::new(p.writer), buf, seq, raw });
            klog(&format!("    [终端] ConPTY 会话已建立 (pid {})", p.pid));
            return Ok(true);
        }
        #[cfg(not(windows))]
        return Err("ConPTY 仅支持 Windows".into());
    }

    // headless 退路：不要 -i。
    // 交互模式在拿不到 tty 时会报 "cannot set terminal process group" /
    // "no job control"，而且读到 EOF 就退出，常驻会话根本立不住。
    // 非交互 bash 会从 stdin 逐行读命令、执行、把输出写到 stdout，
    // 只要写端不关就一直活着 —— 正是 term_run 需要的。
    let mut c = Command::new(bash_path());
    c.args(["--norc", "--noprofile"]);
    c.env("PS1", "");
    c.env("TERM", "dumb");
    c.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
    #[cfg(windows)]
    c.creation_flags(CREATE_NO_WINDOW);
    let mut child = c.spawn().map_err(|e| format!("启动 bash 失败: {}", e))?;
    let stdin = child.stdin.take().ok_or("no stdin")?;
    let out = child.stdout.take().ok_or("no stdout")?;
    let err = child.stderr.take();

    let b1 = buf.clone();
    let s1 = seq.clone();
    let r1 = raw.clone();
    let mut o = out;
    thread::spawn(move || {
        let mut tmp = [0u8; 4096];
        loop {
            match o.read(&mut tmp) {
                Ok(0) => break,
                Ok(n) => {
                    let c = String::from_utf8_lossy(&tmp[..n]).to_string();
                    push_raw(&r1, &c);
                    push_chunk(&b1, &s1, c);
                }
                Err(_) => break,
            }
        }
    });

    if let Some(mut e) = err {
        let b2 = buf.clone();
        let s2 = seq.clone();
        let r2 = raw.clone();
        thread::spawn(move || {
            let mut tmp = [0u8; 4096];
            loop {
                match e.read(&mut tmp) {
                    Ok(0) => break,
                    Ok(n) => {
                        let c = String::from_utf8_lossy(&tmp[..n]).to_string();
                        push_raw(&r2, &c);
                        push_chunk(&b2, &s2, c);
                    }
                    Err(_) => break,
                }
            }
        });
    }

    *g = Some(TermSession { writer: Box::new(stdin), buf, seq, raw });
    println!("    [终端] bash 管道会话已建立（无 TTY）");
    Ok(true)
}

/// 关闭当前会话，下次 ensure_term 会用 TERM_SHELL 里记着的 shell 重建。
/// 注意：这里【不能】清 TERM_SHELL，否则轮询会一直判定「云端设置 != 当前」而无限重置。
fn term_reset() {
    klog("    [term] term_reset 被调用（会话将被丢弃）");
    if let Ok(mut g) = TERM.lock() {
        *g = None;
    }
    vt_clear("term");
    vt_gen_bump("term");
    if let Ok(mut c) = CUR_SHELL.lock() {
        *c = None;
    }
    klog("    [终端] 会话已重置");
}

// ── 智能体会话 ────────────────────────────────────────────────
// 智能体（Claude Code 这类）也要在 PTY 里跑，才能「问一句、答一句」。
// 但它不能和终端抢同一块屏：终端那边是用户在用的 shell，
// 所以这里单独开一份会话，屏幕也单独一份（key = "agent"）。
static ATERM: Mutex<Option<TermSession>> = Mutex::new(None);
static AGENT_CMD: Mutex<Option<String>> = Mutex::new(None);

// ---- 结构化事件：claude -p --output-format stream-json ----
// 每行一个 JSON 事件，原样排队；小程序那边 JSON.parse 后按 type 渲染。
static AEV: Mutex<Vec<(u64, String)>> = Mutex::new(Vec::new());
static AEV_SEQ: Mutex<u64> = Mutex::new(0);
static ASESS: Mutex<Option<String>> = Mutex::new(None);
static ABUSY: Mutex<Option<std::process::Child>> = Mutex::new(None);

fn agent_events_since(since: u64) -> (u64, bool, Vec<(u64, String)>) {
    let now = *AEV_SEQ.lock().unwrap_or_else(|e| e.into_inner());
    let busy = ABUSY.lock().map(|g| g.is_some()).unwrap_or(false);
    let items = AEV
        .lock()
        .map(|v| v.iter().filter(|(s, _)| *s > since).cloned().collect())
        .unwrap_or_default();
    (now, busy, items)
}

fn cmd_quote(s: &str) -> String {
    format!("\"{}\"", s.replace('"', "'").replace('\r', " ").replace('\n', " "))
}

fn agent_ev_push(line: &str) {
    let seq = {
        let mut s = AEV_SEQ.lock().unwrap_or_else(|e| e.into_inner());
        *s += 1;
        *s
    };
    if let Ok(mut v) = AEV.lock() {
        v.push((seq, line.to_string()));
        if v.len() > 600 {
            let cut = v.len() - 600;
            v.drain(0..cut);
        }
    }
    // 记住 session_id：多轮对话要靠 --resume 接上同一段上下文
    if let Some(i) = line.find("\"session_id\":\"") {  // 14 个字符：引号+session_id+引号+冒号+引号
        let rest = &line[i + 14..];
        if let Some(j) = rest.find('"') {
            let sid = rest[..j].to_string();
            if !sid.is_empty() {
                if let Ok(mut s) = ASESS.lock() {
                    *s = Some(sid);
                }
            }
        }
    }
}

/// 从 ~/.claude/settings.json 里借 DeepSeek 的 key（Hermes 需要 DEEPSEEK_API_KEY 环境变量）
fn deepseek_key() -> Option<String> {
    let p = std::env::var("USERPROFILE").ok()? + "\\.claude\\settings.json";
    let s = std::fs::read_to_string(p).ok()?;
    let i = s.find("\"ANTHROPIC_AUTH_TOKEN\"")?;
    let rest = &s[i..];
    let c = rest.find(':')?;
    let after = &rest[c + 1..];
    let q1 = after.find('"')?;
    let after2 = &after[q1 + 1..];
    let q2 = after2.find('"')?;
    Some(after2[..q2].to_string())
}

static RUN_ID: Mutex<u64> = Mutex::new(0);
// 已经给哪一轮发过「收尾」事件，避免重复
static ARESULT_PUSHED: Mutex<u64> = Mutex::new(0);

/// 找智能体的可执行文件：优先用绝对路径。
/// 我们的 exe 常被别的进程拉起来，PATH 里没有 %APPDATA%\npm 或 hermes\bin，
/// 直接 `cmd /c claude` 会报 program not found。
fn agent_bin(hint: &str) -> String {
    let home = std::env::var("USERPROFILE").unwrap_or_default();
    let npm = format!("{}\\AppData\\Roaming\\npm", home);
    let localbin = format!("{}\\.local\\bin", home);
    let la = std::env::var("LOCALAPPDATA").unwrap_or_else(|_| format!("{}\\AppData\\Local", home));
    let cands: Vec<String> = if hint.contains("hermes") {
        vec![format!("{}\\hermes\\bin\\hermes.exe", la)]
    } else if hint.contains("codex") {
        vec![format!("{}\\codex.cmd", npm)]
    } else if hint.contains("dsh") || hint.contains("harness") || hint.contains("deepseek") {
        vec![format!("{}\\dsh.cmd", npm)]
    } else if hint.contains("kimi") {
        vec![format!("{}\\kimi.cmd", npm), format!("{}\\kimi.exe", localbin), format!("{}\\kimi.cmd", localbin)]
    } else if hint.contains("qoder") {
        vec![format!("{}\\qoder.cmd", npm), format!("{}\\qoderclicn.cmd", npm)]
    } else if hint.contains("opencode") {
        vec![format!("{}\\opencode.cmd", npm), format!("{}\\opencode.exe", localbin)]
    } else if hint.contains("agy") || hint.contains("antigravity") {
        vec![format!("{}\\agy\\bin\\agy.exe", la), format!("{}\\agy.exe", localbin)]
    } else if hint.contains("zcode") {
        vec![format!("{}\\zcode.cmd", npm), format!("{}\\zcode.cmd", localbin)]
    } else if hint.contains("gemini") {
        vec![format!("{}\\gemini.cmd", npm)]
    } else if hint.contains("aider") {
        vec![format!("{}\\aider.cmd", npm)]
    } else if hint.contains("cursor") {
        vec![format!("{}\\cursor-agent.cmd", npm), format!("{}\\cursor.cmd", npm)]
    } else {
        vec![format!("{}\\claude.cmd", npm)]
    };
    for c in cands {
        if std::path::Path::new(&c).exists() {
            return c;
        }
    }
    // 没找到绝对路径就回退到裸命令名（PATH 里能找到就能跑）
    if hint.contains("hermes") { String::from("hermes") }
    else if hint.contains("codex") { String::from("codex") }
    else if hint.contains("dsh") || hint.contains("harness") || hint.contains("deepseek") { String::from("dsh") }
    else if hint.contains("kimi") { String::from("kimi") }
    else if hint.contains("qoder") { String::from("qoder") }
    else if hint.contains("opencode") { String::from("opencode") }
    else if hint.contains("agy") || hint.contains("antigravity") { String::from("agy") }
    else if hint.contains("zcode") { String::from("zcode") }
    else if hint.contains("gemini") { String::from("gemini") }
    else if hint.contains("aider") { String::from("aider") }
    else if hint.contains("cursor") { String::from("cursor-agent") }
    else { String::from("claude") }
}
fn agent_run_start(text: &str, agent: &str) -> Result<(), String> {
    if ABUSY.lock().map(|g| g.is_some()).unwrap_or(false) {
        return Err(String::from("上一条还在跑，等它结束再发"));
    }
    if let Ok(mut v) = AEV.lock() {
        v.clear();
    }
    if let Ok(mut s) = AEV_SEQ.lock() {
        *s = 0;
    }

    let prompt = text.to_string();
    klog("    [agent-run] 开始请求");

    // 参数分开传给 cmd.exe：由 Windows 负责给带空格的参数加引号。
    // 以前把整条命令拼成一个字符串塞进 /c，Rust 会再包一层引号，
    // claude 收到的是 "\"sid\"" 这种带引号的参数 → --resume 永远报不是 UUID。
    // 按智能体给不同的命令行：claude 用 stream-json（一行一个 JSON），
    // codex 直接 exec 出纯文本（我们再把每行包成 {"type":"text"}）。
    let low = agent.to_ascii_lowercase();
    let is_codex = low.contains("codex");
    let is_hermes = low.contains("hermes");
    // dsh 有 headless 单发模式：`dsh --profile headless <prompt>`，实测能出纯文本。
    // （之前我误判成「只有交互式」，把 dsh 硬拒了，列表里也就看不到它。）
    let is_dsh = low.contains("harness") || low == "dsh" || low.contains("deepseek");
    // 新接入的 CLI 都出纯文本（不是 claude 那种逐行 JSON 事件），统一走「每行包成 text」这条路。
    let is_plain = low.contains("kimi") || low.contains("qoder") || low.contains("opencode")
        || low.contains("agy") || low.contains("antigravity") || low.contains("zcode")
        || low.contains("gemini") || low.contains("aider") || low.contains("cursor");
    if low.contains("ollama") {
        return Err(String::from("这台没装 ollama"));
    }
    let bin = agent_bin(&low);
    if is_codex {
        let reply = codex_cli::run(text, 90000)?;
        agent_ev_push(&format!("{{\"type\":\"text\",\"text\":\"{}\"}}", esc(&reply)));
        agent_ev_push("{\"type\":\"result\",\"subtype\":\"success\"}");
        return Ok(());
    }
    let args: Vec<String> = if is_dsh {
        vec![
            String::from("/c"),
            bin.clone(),
            String::from("--profile"),
            String::from("headless"),
            prompt,
        ]
    } else if is_hermes {
        vec![
            String::from("/c"),
            bin.clone(),
            String::from("-m"),
            String::from("deepseek-chat"),
            String::from("--provider"),
            String::from("deepseek"),
            String::from("-z"),
            prompt,
        ]
    } else if is_plain {
        // 新接入的 CLI 出纯文本：直接复用 agent_args，和 headless 路径共用一份参数表
        let mut v = vec![String::from("/c"), bin.clone()];
        v.extend(agent_args(&bin, &prompt));
        v
    } else {
        vec![
            String::from("/c"),
            bin.clone(),
            String::from("-p"),
            prompt,
            String::from("--output-format"),
            String::from("stream-json"),
            String::from("--verbose"),
        ]
    };
    // 不再用 --resume：同一 cwd 下 claude 有时找不到刚建的会话（No conversation found），
    // 多轮上下文改由小程序把最近几条消息拼进 prompt，行为更可预期。

    let mut c = Command::new("cmd.exe");
    if is_hermes {
        if let Some(k) = deepseek_key() {
            c.env("DEEPSEEK_API_KEY", k);
        }
    }
    c.args(&args).stdout(Stdio::piped()).stderr(Stdio::piped());
    if is_hermes || is_dsh || is_plain {
        // 这几个都会去读 stdin，不关掉就会一直等输入
        c.stdin(Stdio::null());
    } else {
        c.creation_flags(CREATE_NO_WINDOW);
    }
    let mut child = c.spawn().map_err(|e| format!("起 claude 失败: {}", e))?;
    let out = child.stdout.take().ok_or("拿不到 stdout")?;
    let err = child.stderr.take().ok_or("拿不到 stderr")?;

    // stderr 必须和 stdout 并行读：
    // 以前是先读到 stdout EOF 再读 stderr，进程卡住不退出时 stderr 里的报错
    // （例如 hermes 的 PermissionError）永远读不到，界面就只能干等。
    thread::spawn(move || {
        use std::io::BufRead;
        let re = std::io::BufReader::new(err);
        for line in re.lines().flatten() {
            let t = line.trim();
            if t.is_empty() {
                continue;
            }
            if t.contains("unrecognized_model")
                || t.contains("doesn't recognize the model")
                || t.contains("assumes a context window")
            {
                klog(&format!("    [agent-run] 忽略告警: {}", t));
                continue;
            }
            agent_ev_push(&format!("{{\"type\":\"stderr\",\"text\":\"{}\"}}", esc(t)));
        }
        klog("    [agent-run] stderr 读完");
    });
    let my_run = {
        let mut r = RUN_ID.lock().unwrap_or_else(|e| e.into_inner());
        *r += 1;
        *r
    };
    if let Ok(mut g) = ABUSY.lock() {
        *g = Some(child);
    }
    if let Ok(mut r) = ARESULT_PUSHED.lock() {
        *r = 0;
    }

    // 进程一退出就收尾：不等 stdout/stderr 读到 EOF，也别等 90 秒看门狗。
    // （Hermes 这种会先吐一堆 traceback、然后卡住不退；以前 busy 一直是 true。）
    thread::spawn(move || loop {
        thread::sleep(Duration::from_millis(200));
        let cur = *RUN_ID.lock().unwrap_or_else(|e| e.into_inner());
        if cur != my_run {
            return; // 已经是后面某一次运行了
        }
        let exited = match ABUSY.lock() {
            Ok(mut g) => match g.as_mut() {
                Some(ch) => matches!(ch.try_wait(), Ok(Some(_))),
                None => false,
            },
            Err(_) => false,
        };
        if !exited {
            continue;
        }
        if let Ok(mut g) = ABUSY.lock() {
            let _ = g.take();
        }
        let already = *ARESULT_PUSHED.lock().unwrap_or_else(|e| e.into_inner()) == my_run;
        if !already {
            agent_ev_push("{\"type\":\"result\",\"subtype\":\"exit\"}");
            if let Ok(mut r) = ARESULT_PUSHED.lock() {
                *r = my_run;
            }
        }
        klog("    [agent-run] 进程已退出，立即收尾");
        return;
    });

    // 看门狗：90 秒还没结果就杀掉，并把原因写成事件（Hermes 这种会一直挂着不返回）
    thread::spawn(move || {
        std::thread::sleep(Duration::from_secs(90));
        let cur = *RUN_ID.lock().unwrap_or_else(|e| e.into_inner());
        if cur != my_run {
            return; // 已经是后面某一次运行了
        }
        let mut killed = false;
        if let Ok(mut g) = ABUSY.lock() {
            if let Some(mut ch) = g.take() {
                let _ = ch.kill();
                killed = true;
            }
        }
        if killed {
            agent_ev_push("{\"type\":\"stderr\",\"text\":\"超过 90 秒没有返回，已终止\"}");
            agent_ev_push("{\"type\":\"result\",\"subtype\":\"timeout\"}");
            klog("    [agent-run] 看门狗超时终止");
        }
    });

    thread::spawn(move || {
        use std::io::BufRead;
        let r = std::io::BufReader::new(out);
        for line in r.lines().flatten() {
            let t = line.trim();
            if t.is_empty() {
                continue;
            }
            if is_hermes || is_dsh || is_plain {
                agent_ev_push(&format!("{{\"type\":\"text\",\"text\":\"{}\"}}", esc(t)));
            } else {
                // claude 自己会吐一条 {"type":"result",…}，记下来，收尾线程就不重复发
                if t.contains("\"type\":\"result\"") {
                    if let Ok(mut r) = ARESULT_PUSHED.lock() {
                        *r = my_run;
                    }
                }
                agent_ev_push(t);
            }
        }
        // stderr 由上面那个独立线程并行读，这里只收 stdout
        // 收尾交给「进程一退出就收尾」的线程，这里不再重复处理 busy
        klog("    [agent-run] 输出流结束");
    });
    Ok(())
}

fn agent_run_stop() {
    if let Ok(mut g) = ABUSY.lock() {
        if let Some(mut ch) = g.take() {
            let _ = ch.kill();
        }
    }
}

fn agent_pty_reset() {
    if let Ok(mut g) = ATERM.lock() {
        *g = None;
    }
    if let Ok(mut c) = AGENT_CMD.lock() {
        *c = None; // 会话没了，命令也别留着骗人
    }
    vt_clear("agent");
    vt_gen_bump("agent");
    klog("    [agent-pty] 会话已重置");
}

fn ensure_agent_term(cmd: &str) -> Result<(), String> {
    let mut g = ATERM.lock().map_err(|e| format!("agent lock 中毒: {}", e))?;
    if g.is_some() {
        return Ok(());
    }
    let raw = if cmd.trim().is_empty() { "claude".to_string() } else { cmd.trim().to_string() };
    // claude / codex / dsh 这些在 Windows 上是 .cmd 脚本，直接交给 CreateProcessW
    // 会失败（实测报 Os { code: 183, AlreadyExists }）。统一让 cmd.exe 去解析。
    let cmdline = {
        let first = raw.split_whitespace().next().unwrap_or("").trim_matches('"').to_lowercase();
        if first.ends_with(".exe") {
            raw.clone()
        } else {
            format!("cmd.exe /c \"{}\"", raw.replace('"', ""))
        }
    };
    klog(&format!("    [agent] 启动 = {}", cmdline));
    let p = pty::spawn(&cmdline, TERM_COLS, TERM_ROWS)?;
    let buf: std::sync::Arc<Mutex<Vec<(u64, String)>>> =
        std::sync::Arc::new(Mutex::new(Vec::new()));
    let seq: std::sync::Arc<Mutex<u64>> = std::sync::Arc::new(Mutex::new(0));
    let raw: std::sync::Arc<Mutex<String>> = std::sync::Arc::new(Mutex::new(String::new()));
    let mut reader = p.reader;
    let b = buf.clone();
    let s = seq.clone();
    let rawbuf = raw.clone();
    let my_gen = vt_gen_bump("agent");
    thread::spawn(move || {
        let mut tmp = [0u8; 4096];
        loop {
            match reader.read(&mut tmp) {
                Ok(0) => {
                    klog("    [agent] 读取结束: EOF");
                    break;
                }
                Ok(n) => {
                    let chunk = String::from_utf8_lossy(&tmp[..n]).to_string();
                    push_raw(&rawbuf, &chunk);
                    if let Some(snap) = vt_feed("agent", my_gen, &chunk) {
                        push_chunk(&b, &s, snap);
                    }
                }
                Err(e) => {
                    klog(&format!("    [agent] 读取错误: {}", e));
                    break;
                }
            }
        }
    });
    *g = Some(TermSession { writer: Box::new(p.writer), buf, seq, raw });
    if let Ok(mut c) = AGENT_CMD.lock() {
        *c = Some(cmdline);
    }
    klog(&format!("    [agent] ConPTY 会话已建立 (pid {})", p.pid));
    Ok(())
}

fn agent_newest() -> (u64, String) {
    if let Ok(g) = ATERM.lock() {
        if let Some(s) = g.as_ref() {
            if let Ok(bb) = s.buf.lock() {
                if let Some((q, t)) = bb.last() {
                    return (*q, t.clone());
                }
            }
        }
    }
    (0, String::new())
}

fn agent_input(text: &str) -> Result<(), String> {
    let mut g = ATERM.lock().map_err(|e| format!("agent lock 中毒: {}", e))?;
    let s = g.as_mut().ok_or_else(|| String::from("没有智能体会话"))?;
    s.writer.write_all(text.as_bytes()).map_err(|e| format!("写入失败: {}", e))?;
    s.writer.flush().map_err(|e| format!("flush 失败: {}", e))?;
    Ok(())
}

static LAST_RESTART: Mutex<u64> = Mutex::new(0);

/// 从简单 JSON 里取一个数字字段（值可能是 {"$numberLong":"..."} 形式）

static TERM_SHELL: Mutex<Option<String>> = Mutex::new(None);
// 会话实际用的 shell（TERM_SHELL 是「想要的」，这个是「实际起的」）
static CUR_SHELL: Mutex<Option<String>> = Mutex::new(None);

/// 把控制字符翻译成 win32 按键序列。
/// ConPTY 的输入管道里直接写 0x03 只会变成一个普通字符，
/// 程序收不到 Ctrl+C 中断；必须按 ?9001h（win32 输入模式）的格式发按键事件。
fn translate_keys(data: &str) -> Vec<u8> {
    let mut out: Vec<u8> = Vec::with_capacity(data.len());
    let mut changed = false;
    for ch in data.chars() {
        match ch {
            // Ctrl+C：Vk=0x43('C'), Sc=0x2E, Uc=0x03, 按下, 左Ctrl, 重复 1 次
            '\u{3}' => {
                out.extend_from_slice(b"\x1b[67;46;3;1;8;1_");
                changed = true;
            }
            // Ctrl+D
            '\u{4}' => {
                out.extend_from_slice(b"\x1b[68;32;4;1;8;1_");
                changed = true;
            }
            // Esc
            '\u{1b}' => {
                out.extend_from_slice(b"\x1b[27;1;27;1;0;1_");
                changed = true;
            }
            _ => {
                let mut buf = [0u8; 4];
                out.extend_from_slice(ch.encode_utf8(&mut buf).as_bytes());
            }
        }
    }
    if changed {
        klog(&format!("    [pty] 按键翻译: {:?} -> {} 字节", data, out.len()));
    }
    out
}

fn term_write(data: &str) -> Result<(), String> {
    let bytes = translate_keys(data);
    let mut g = TERM.lock().map_err(|_| "term lock")?;
    let s = g.as_mut().ok_or("no session")?;
    match s.writer.write_all(&bytes) {
        Ok(_) => {}
        Err(e) => {
            klog(&format!("    [pty] 写入失败: {}", e));
            return Err(e.to_string());
        }
    }
    let _ = s.writer.flush();
    Ok(())
}
// 取出 since 之后的**最新一帧**整屏快照。
// 注意：不能把多帧拼起来——每帧都是完整屏幕，拼接会造成画面重复。
/// 在 PATH 和 npm 全局目录里找一个可执行文件
fn which_exe(name: &str) -> Option<String> {
    if Path::new(name).is_file() {
        return Some(name.to_string());
    }
    let mut dirs: Vec<String> = Vec::new();
    if let Ok(p) = env::var("PATH") {
        for d in p.split(';') {
            if !d.is_empty() { dirs.push(d.to_string()); }
        }
    }
    for k in ["APPDATA", "LOCALAPPDATA"] {
        if let Ok(v) = env::var(k) {
            dirs.push(format!("{}\\npm", v));
            dirs.push(format!("{}\\Programs", v));
        }
    }
    for d in dirs {
        let cand = Path::new(&d).join(name);
        if cand.is_file() {
            return Some(cand.to_string_lossy().to_string());
        }
    }
    None
}
/// 从 npm 生成的 xxx.cmd 里解析出真正的 JS 入口
fn npm_cmd_entry(cmd_path: &str) -> Option<String> {
    let txt = std::fs::read_to_string(cmd_path).ok()?;
    for line in txt.lines() {
        // 形如: ... "%_prog%"  "%dp0%\node_modules\@scope\pkg\lib\bin.js" %*
        if let Some(i) = line.find("node_modules\\") {
            if let Some(start) = line[i..].find("node_modules\\") {
                let rest = &line[i + start..];
                if let Some(end) = rest.find(".js") {
                    let rel = &rest[..end + 3];
                    let dir = Path::new(cmd_path).parent()?;
                    let full = dir.join(rel.replace('\\', "\\"));
                    if full.is_file() {
                        return Some(full.to_string_lossy().to_string());
                    }
                }
            }
        }
    }
    None
}

/// npm 目录旁通常有个 node.exe，优先用它
fn node_near(cmd_path: &str) -> Option<String> {
    let dir = Path::new(cmd_path).parent()?;
    let cand = dir.join("node.exe");
    if cand.is_file() {
        return Some(cand.to_string_lossy().to_string());
    }
    which_exe("node.exe")
}
/// 按智能体类型构造「单次提问 → 纯文本」的参数
///
/// 设计原则（2026-12-18 修订）：这里只放「入口 + prompt + 输出格式」，
/// 不替用户决定权限模式。各家的 yolo/auto/accept-edits 一律不写死——
/// 权限交给各家自己的配置文件，用户在手机端 agentcfg 页面改。
/// 理由：① 对陌生代码库开最高权限有风险，该由用户选；② Kimi 的 -p 模式
/// 明确禁止和 --yolo/--auto 同用，写死反而启动失败。
/// 各家的非交互入口不一样：
///   DSH    : headless 是 profile 名，要写 --profile headless
///   Claude : -p/--print + --output-format text
///   Codex  : exec 要 --skip-git-repo-check（否则非 git 目录直接报错）
///   Kimi   : -p 单发（此模式固定自动放行，权限由 config.toml 的 deny 规则管）
///   Qoder  : -p 单发（国内版命令 qoderclicn 同参）
///   OpenCode: run 子命令
///   agy    : -p 单发
///   ZCode  : -p 是 --prompt 且必须带值
///   Gemini : -p；Aider: --message；Cursor: print
fn agent_args(exe: &str, text: &str) -> Vec<String> {
    let e = exe.to_lowercase();
    let name = Path::new(exe)
        .file_name()
        .map(|s| s.to_string_lossy().to_lowercase())
        .unwrap_or_default();

    if name.contains("dsh") || e.contains("deepseek") {
        vec!["--profile".into(), "headless".into(), text.to_string()]
    } else if name.contains("kimi") {
        vec!["-p".into(), text.to_string(), "--output-format".into(), "text".into()]
    } else if name.contains("qoder") {
        vec!["-p".into(), text.to_string(), "--output-format".into(), "text".into()]
    } else if name.contains("opencode") {
        vec!["run".into(), text.to_string()]
    } else if name.contains("agy") || name.contains("antigravity") {
        vec!["-p".into(), text.to_string()]
    } else if name.contains("zcode") {
        // ZCode 的 -p 是 --prompt 的简写且必须带值，用 --prompt= 形式防止以 - 开头的内容被当 flag
        vec![format!("--prompt={}", text)]
    } else if name.contains("gemini") {
        vec!["-p".into(), text.to_string()]
    } else if name.contains("aider") {
        vec!["--message".into(), text.to_string()]
    } else if name.contains("cursor") {
        vec!["print".into(), text.to_string()]
    } else if name.contains("claude") {
        // 只有模型名显式给出时才传 --model，否则沿用用户自己的配置
        let mut v = vec![
            "-p".to_string(),
            text.to_string(),
            "--output-format".into(), "text".into(),
            "--permission-mode".into(), "dontAsk".into(),
        ];
        if let Ok(m) = env::var("KC_CLAUDE_MODEL") {
            if !m.trim().is_empty() {
                v.push("--model".into());
                v.push(m);
            }
        }
        v
    } else if codex_cli::matches(exe) {
        vec![text.to_string()]
    } else if name.contains("hermes") {
        vec!["-z".into(), text.to_string()]
    } else if name.contains("ollama") {
        vec!["run".into(), text.to_string()]
    } else {
        vec![text.to_string()]
    }
}
/// 直接跑一个进程并拿到它的 stdout（非交互模式，用于 headless agent）
fn run_headless(exe: &str, args: &[String], timeout_ms: u64) -> Result<String, String> {
    if codex_cli::matches(exe) {
        // Never retry a completed Codex task through cmd.exe.
        return codex_cli::run(args.last().ok_or("缺少消息")?, timeout_ms);
    }
    // 先按老办法：.cmd 直接解析出 bin.js 用 node 跑（快、无中间层）。
    // 失败就退回 cmd.exe /c 跑原始 shim —— 有些 shim 会设置环境变量，
    // 绕过去会导致程序行为异常（DSH 就是这样，写 profile 时报 EPERM）。
    match run_headless_direct(exe, args, timeout_ms) {
        Ok(v) => Ok(v),
        Err(e) => {
            let lc = exe.to_lowercase();
            if lc.ends_with(".cmd") || lc.ends_with(".bat") {
                match run_headless_shim(exe, args, timeout_ms) {
                    Ok(v) => Ok(v),
                    Err(_) => Err(e),
                }
            } else {
                Err(e)
            }
        }
    }
}

fn run_headless_shim(exe: &str, args: &[String], timeout_ms: u64) -> Result<String, String> {
    // 用 cmd.exe 跑原始 shim，保留它内部设的环境变量
    let mut c = Command::new("cmd.exe");
    c.arg("/c").arg(exe);
    c.args(args);
    c.stdin(Stdio::null());
    c.stdout(Stdio::piped()).stderr(Stdio::piped());
    #[cfg(windows)]
    c.creation_flags(CREATE_NO_WINDOW);
    collect_child(c, timeout_ms)
}

fn collect_child(mut c: Command, timeout_ms: u64) -> Result<String, String> {
    let mut child = c.spawn().map_err(|e| format!("启动失败: {}", e))?;
    let mut out_pipe = child.stdout.take();
    let mut err_pipe = child.stderr.take();
    let collected: std::sync::Arc<Mutex<(Vec<u8>, Vec<u8>)>> =
        std::sync::Arc::new(Mutex::new((Vec::new(), Vec::new())));
    let c1 = collected.clone();
    let h1 = out_pipe.take().map(|mut p| {
        thread::spawn(move || {
            let mut buf = [0u8; 8192];
            loop {
                match p.read(&mut buf) {
                    Ok(0) => break,
                    Ok(n) => { if let Ok(mut g) = c1.lock() { g.0.extend_from_slice(&buf[..n]); } }
                    Err(_) => break,
                }
            }
        })
    });
    let c2 = collected.clone();
    let h2 = err_pipe.take().map(|mut p| {
        thread::spawn(move || {
            let mut buf = [0u8; 8192];
            loop {
                match p.read(&mut buf) {
                    Ok(0) => break,
                    Ok(n) => { if let Ok(mut g) = c2.lock() { g.1.extend_from_slice(&buf[..n]); } }
                    Err(_) => break,
                }
            }
        })
    });
    let start = std::time::Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) => {
                if start.elapsed() > Duration::from_millis(timeout_ms) {
                    let _ = child.kill();
                    return Err("超时".into());
                }
                thread::sleep(Duration::from_millis(120));
            }
            Err(e) => return Err(format!("等待失败: {}", e)),
        }
    }
    if let Some(h) = h1 { let _ = h.join(); }
    if let Some(h) = h2 { let _ = h.join(); }
    let g = collected.lock().map_err(|_| "读取失败")?;
    let mut s = String::from_utf8_lossy(&g.0).to_string();
    if s.trim().is_empty() {
        s = String::from_utf8_lossy(&g.1).to_string();
    }
    Ok(s)
}

fn run_headless_direct(exe: &str, args: &[String], timeout_ms: u64) -> Result<String, String> {
    // .cmd 批处理经 cmd.exe 启动时会踩引号与权限的坑。
    // npm 生成的 xxx.cmd 本质是 `node "…\lib\bin.js" %*`，
    // 这里解析出 bin.js 直接用 node 调用，绕开中间层。
    let mut cmd_exe = exe.to_string();
    let mut pre: Vec<String> = Vec::new();
    let lc = exe.to_lowercase();

    if lc.ends_with(".cmd") || lc.ends_with(".bat") {
        if let Some(bin_js) = npm_cmd_entry(exe) {
            let node = node_near(exe).unwrap_or_else(|| "node".to_string());
            cmd_exe = node;
            pre.push(bin_js);
        } else {
            cmd_exe = "cmd.exe".to_string();
        }
    }

    let mut c = Command::new(&cmd_exe);
    if cmd_exe.eq_ignore_ascii_case("cmd.exe") {
        c.arg("/c").arg(exe);
    }
    for p in pre { c.arg(p); }
    c.args(args);
    c.stdin(Stdio::null());
    c.stdout(Stdio::piped()).stderr(Stdio::piped());
    // 不额外注入 HOME/USERPROFILE：DSH 等程序会据此改写自身配置
    #[cfg(windows)]
    c.creation_flags(CREATE_NO_WINDOW);

    let mut child = c.spawn().map_err(|e| format!("启动失败: {}", e))?;

    // 必须边跑边读：管道缓冲写满会让子进程阻塞，永远等不到退出
    let mut out_pipe = child.stdout.take();
    let mut err_pipe = child.stderr.take();
    let collected: std::sync::Arc<Mutex<(Vec<u8>, Vec<u8>)>> =
        std::sync::Arc::new(Mutex::new((Vec::new(), Vec::new())));

    let c1 = collected.clone();
    let h1 = out_pipe.take().map(|mut p| {
        thread::spawn(move || {
            let mut buf = [0u8; 8192];
            loop {
                match p.read(&mut buf) {
                    Ok(0) => break,
                    Ok(n) => { if let Ok(mut g) = c1.lock() { g.0.extend_from_slice(&buf[..n]); } }
                    Err(_) => break,
                }
            }
        })
    });
    let c2 = collected.clone();
    let h2 = err_pipe.take().map(|mut p| {
        thread::spawn(move || {
            let mut buf = [0u8; 8192];
            loop {
                match p.read(&mut buf) {
                    Ok(0) => break,
                    Ok(n) => { if let Ok(mut g) = c2.lock() { g.1.extend_from_slice(&buf[..n]); } }
                    Err(_) => break,
                }
            }
        })
    });

    let start = std::time::Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) => {
                if start.elapsed() > Duration::from_millis(timeout_ms) {
                    let _ = child.kill();
                    return Err("超时".into());
                }
                thread::sleep(Duration::from_millis(120));
            }
            Err(e) => return Err(format!("等待失败: {}", e)),
        }
    }
    if let Some(h) = h1 { let _ = h.join(); }
    if let Some(h) = h2 { let _ = h.join(); }

    let g = collected.lock().map_err(|_| "读取失败")?;
    let mut s = String::from_utf8_lossy(&g.0).to_string();
    if s.trim().is_empty() {
        s = String::from_utf8_lossy(&g.1).to_string();
    }
    Ok(s)
}
/// 去掉 ANSI 控制序列，只留可读文字
fn strip_ansi(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let b: Vec<char> = s.chars().collect();
    let mut i = 0usize;
    while i < b.len() {
        if b[i] == '\u{1b}' {
            if i + 1 < b.len() && b[i + 1] == '[' {
                let mut j = i + 2;
                while j < b.len() && !(('\u{40}'..='\u{7e}').contains(&b[j])) {
                    j += 1;
                }
                i = j + 1;
                continue;
            } else if i + 1 < b.len() && b[i + 1] == ']' {
                let mut j = i + 2;
                while j < b.len() && b[j] != '\u{7}' {
                    j += 1;
                }
                i = j + 1;
                continue;
            }
            i += 2;
            continue;
        }
        // 保留空格；只丢掉 ESC 序列和控制字符
        if (b[i] as u32) < 0x20 && b[i] != '\n' && b[i] != '\t' {
            i += 1;
            continue;
        }
        out.push(b[i]);
        i += 1;
    }
    // 合并多余空行
    let mut res = String::new();
    let mut blank = 0;
    for line in out.split('\n') {
        let l = line.trim_end();
        if l.trim().is_empty() {
            blank += 1;
            if blank > 1 { continue; }
        } else {
            blank = 0;
        }
        res.push_str(l);
        res.push('\n');
    }
    res.trim().to_string()
}
// ---------------- 常驻 agent 会话（交互式对话）----------------
// 和终端不同：这里是「一问一答」模式，把用户输入写给 agent 的 stdin，
// 收集它的输出直到安静下来，再整段回给手机。

struct AgentSession {
    writer: Box<dyn std::io::Write + Send>,
    out: std::sync::Arc<Mutex<Vec<u8>>>,
    name: String,
}

static AGENT: Mutex<Option<AgentSession>> = Mutex::new(None);
static AGENT_GEN: Mutex<u64> = Mutex::new(0);

/// 设备绑定确认码：未绑定时显示在控制台并随心跳上报，小程序「账号」页输码完成绑定
static CONFIRM_CODE: Mutex<String> = Mutex::new(String::new());
/// 这一版确认码是什么时候生成的（毫秒）。到点就换一个，
/// 免得一个码从开机挂到关机，截图泄漏了也一直有效。
static CONFIRM_AT: Mutex<u64> = Mutex::new(0);
/// 确认码有效期：10 分钟
const CONFIRM_TTL_MS: u64 = 600_000;

// Read only top-level JSON booleans. Command payloads and nested objects
// in a sync response are not authoritative binding metadata.
fn top_bool(body: &str, key: &str) -> Option<bool> {
    let body = body.trim();
    if !body.starts_with('{') || !body.ends_with('}') { return None; }
    let mut depth = 0usize;
    let mut start = None;
    let mut escaped = false;
    for (i, c) in body.char_indices() {
        if let Some(begin) = start {
            if escaped { escaped = false; continue; }
            if c == '\\' { escaped = true; continue; }
            if c != '"' { continue; }
            start = None;
            if depth != 1 || &body[begin..i] != key { continue; }
            let Some(rest) = body[i+1..].trim_start().strip_prefix(':') else { continue };
            return match rest.split([',', '}']).next()?.trim() {
                "true" => Some(true), "false" => Some(false), _ => None,
            };
        }
        match c {
            '"' => start = Some(i+1),
            '{' | '[' => depth += 1,
            '}' | ']' => depth = depth.checked_sub(1)?,
            _ => {}
        }
    }
    None
}

fn binding_answer(reply: &str) -> Option<bool> {
    if top_bool(reply, "ok") != Some(true) { return None; }
    top_bool(reply, "bound")
}

fn apply_binding(reply: &str) -> bool {
    let Some(bound) = binding_answer(reply) else { return false };
    let mut was = IS_BOUND.lock().unwrap_or_else(|e| e.into_inner());
    if *was != bound {
        *was = bound;
        if bound {
            println!("  ✓ 设备已绑定到你的账号");
        } else {
            *CONFIRM_AT.lock().unwrap_or_else(|e| e.into_inner()) = 0;
            println!("  设备已解绑");
        }
    }
    drop(was);
    *POLLED.lock().unwrap_or_else(|e| e.into_inner()) = true;
    true
}

/// sync 响应里有没有「要干的事」——有的话就没必要再干等，直接快跑几轮。
/// commands = 手机发的命令，termIn = 终端按键，termInList/agentIn 视服务端命名而定，
/// 一律按「出现这个键且内容不是空数组」判断。
fn resp_has_work(r: &str) -> bool {
    for key in ["commands", "termIn", "term_in", "agentIn", "agent_in"] {
        let pat = format!("\"{}\":[", key);
        if let Some(pos) = r.find(&pat) {
            let rest = &r[pos + pat.len()..];
            let trimmed = rest.trim_start();
            if !trimmed.starts_with(']') {
                return true;
            }
        }
    }
    false
}
fn confirm_state() -> (String, u64, bool) {
    let bound = *IS_BOUND.lock().unwrap_or_else(|e| e.into_inner());
    let now = now_ms() as u64;
    let mut cc = CONFIRM_CODE.lock().unwrap_or_else(|e| e.into_inner());
    let mut at = CONFIRM_AT.lock().unwrap_or_else(|e| e.into_inner());
    // 已绑定时不再换码（也用不到）；未绑定且过期就重新生成
    if cc.is_empty() || (!bound && now.saturating_sub(*at) >= CONFIRM_TTL_MS) {
        // 简单混淆一下，避免出现 350706 → 350707 这种能猜的连号
        let seed = now.wrapping_mul(2_654_435_761) ^ 0x5bf0_3635;
        *cc = format!("{:06}", seed % 1_000_000);
        *at = now;
    }
    let left = if bound {
        0
    } else {
        (CONFIRM_TTL_MS.saturating_sub(now.saturating_sub(*at))) / 1000
    };
    (cc.clone(), left, bound)
}
/// 绑定状态（由 sync 响应的 bound 字段驱动，用于状态变化提示与停止上报确认码）
static IS_BOUND: Mutex<bool> = Mutex::new(false);
/// 是否已经从云端拿到过一轮状态。没拿到之前不判断「未绑定」，
/// 否则已绑定的设备一打开控制台会先闪一下绑定页。
static POLLED: Mutex<bool> = Mutex::new(false);

/// 正常退出前主动下线用的上下文：网关地址、凭据（设备令牌/管理员 key）、配对码。
/// 由 run_gateway 拿到凭据后登记；console_lifetime::watch 在真正 exit 前调用 send_offline。
static OFFLINE_CTX: Mutex<Option<(String, String, String)>> = Mutex::new(None);

/// 退出前发一次「下线心跳」：云端只把本设备的 lastSeen 清零（保留设备资料与绑定），
/// 手机端下一次判定（首页每 20 秒复核）立刻显示离线，不用等过期窗口。
/// 最多等 2 秒，云端不通也不能拖住退出。
fn send_offline() {
    let ctx = OFFLINE_CTX.lock().unwrap_or_else(|e| e.into_inner()).clone();
    let Some((url, key, code)) = ctx else { return };
    let body = format!(
        "{{\"action\":\"heartbeat\",\"offline\":true,\"deviceCode\":\"{}\"}}",
        gw_json_url(&code)
    );
    let _ = gw_call_timeout(&url, &key, &body, 2);
}

fn agent_reset() {
    if let Ok(mut g) = AGENT.lock() {
        *g = None;
    }
    klog("    [agent] 会话已重置");
}

/// 起一个常驻 agent；name 是智能体可执行文件名
fn agent_ensure(name: &str, exe: &str) -> Result<(), String> {
    let mut g = AGENT.lock().map_err(|_| "agent lock")?;
    if let Some(s) = g.as_ref() {
        if s.name == name {
            return Ok(());
        }
    }
    *g = None; // 换智能体：丢掉旧的

    #[cfg(windows)]
    {
        // 兜底：裸命令名补上扩展名，否则 CreateProcessW 会报 183
        let mut real = exe.to_string();
        if !real.contains('\\') && !real.contains('/') && !real.to_lowercase().ends_with(".exe")
            && !real.to_lowercase().ends_with(".cmd") && !real.to_lowercase().ends_with(".bat") {
            let cands = [
                format!("{}.cmd", real),
                format!("{}.exe", real),
                format!("{}.bat", real),
            ];
            for c in cands.iter() {
                if which_exe(c).is_some() { real = which_exe(c).unwrap(); break; }
            }
        }
        // 直接传 .cmd 给 ConPTY 即可；套 cmd /C 会在命令结束后立刻退出，没法持续对话
        let cmdline = format!("\"{}\"", real);
        klog(&format!("    [agent] 启动 {}", cmdline));
        let p = match pty::spawn(&cmdline, 120, 40) {
            Ok(p) => p,
            Err(e) => return Err(format!("启动失败: {}", e)),
        };

        let out: std::sync::Arc<Mutex<Vec<u8>>> = std::sync::Arc::new(Mutex::new(Vec::new()));
        let o2 = out.clone();
        let mut reader = p.reader;
        thread::spawn(move || {
            let mut tmp = [0u8; 4096];
            loop {
                match reader.read(&mut tmp) {
                    Ok(0) => break,
                    Ok(n) => {
                        if let Ok(mut b) = o2.lock() {
                            b.extend_from_slice(&tmp[..n]);
                            // 只留最近 256KB，防止无限增长
                            if b.len() > 256 * 1024 {
                                let cut = b.len() - 256 * 1024;
                                b.drain(0..cut);
                            }
                        }
                    }
                    Err(_) => break,
                }
            }
        });

        *g = Some(AgentSession {
            writer: Box::new(p.writer),
            out: out,
            name: name.to_string(),
        });
        Ok(())
    }
    #[cfg(not(windows))]
    Err("仅支持 Windows".into())
}

/// 把一段用户输入发给 agent，等它输出安静下来后返回新增的文字
fn agent_ask(text: &str, wait_ms: u64) -> Result<String, String> {
    let out;
    let before;
    {
        let g = AGENT.lock().map_err(|_| "agent lock")?;
        let s = g.as_ref().ok_or("没有活跃的 agent 会话")?;
        out = s.out.clone();
        before = s.out.lock().map(|b| b.len()).unwrap_or(0);
    }

    // 写入单独加锁，避免持锁等待
    {
        let mut g = AGENT.lock().map_err(|_| "agent lock")?;
        let s = g.as_mut().ok_or("没有活跃的 agent 会话")?;
        s.writer
            .write_all(text.as_bytes())
            .and_then(|_| s.writer.write_all(b"\r"))
            .and_then(|_| s.writer.flush())
            .map_err(|e| format!("写入失败: {}", e))?;
    }

    // 等输出稳定：连续 700ms 没有新内容就认为说完了
    let start = std::time::Instant::now();
    let mut last_len = before;
    let mut stable = std::time::Instant::now();
    loop {
        thread::sleep(Duration::from_millis(120));
        let now_len = out.lock().map(|b| b.len()).unwrap_or(0);
        if now_len != last_len {
            last_len = now_len;
            stable = std::time::Instant::now();
        } else if stable.elapsed() > Duration::from_millis(700) {
            break;
        }
        if start.elapsed() > Duration::from_millis(wait_ms) {
            break;
        }
    }

    let buf = out.lock().map_err(|_| "读输出失败")?;
    if buf.len() <= before {
        return Ok(String::new());
    }
    let chunk = String::from_utf8_lossy(&buf[before..]).to_string();
    Ok(chunk)
}
// 取出 since 之后**最早的那一帧**，并把 seq 推到这一帧。
// 之前取「最后一帧」会跳过中间帧，打字时画面一闪就没了。
// 现在逐帧消费：客户端每次拿到一帧，下次从这帧往后取。
fn term_drain(since: u64) -> (u64, String) {
    if let Ok(g) = TERM.lock() {
        if let Some(s) = g.as_ref() {
            if let Ok(bb) = s.buf.lock() {
                for (q, t) in bb.iter() {
                    if *q > since {
                        return (*q, t.clone());
                    }
                }
            }
            // 没有新帧：把 seq 推到当前值，避免重复拉取旧帧
            let cur = *s.seq.lock().unwrap_or_else(|e| e.into_inner());
            return (cur, String::new());
        }
    }
    (since, String::new())
}

/// 终端网格尺寸：和 ensure_term2 里 pty::spawn 用的必须一致，
/// 否则客户端的 /screen 会按错的尺寸排版。
const TERM_COLS: i16 = 120;
const TERM_ROWS: i16 = 40;

/// 取最新一帧整屏快照（给客户端首次进页面用，/events 只管增量）
fn term_newest() -> (u64, String) {
    if let Ok(g) = TERM.lock() {
        if let Some(s) = g.as_ref() {
            if let Ok(bb) = s.buf.lock() {
                if let Some((q, t)) = bb.last() {
                    return (*q, t.clone());
                }
            }
        }
    }
    (0, String::new())
}

/// 把按键原样写进 ConPTY。ConPTY 的输入管道就是这台「真终端」的键盘，
/// 回车要用 \r（不是 \n），方向键要 \x1b[A —— 客户端给什么就写什么。
fn term_input(text: &str) -> Result<(), String> {
    ensure_term()?;
    let mut g = TERM.lock().map_err(|e| format!("term lock 中毒: {}", e))?;
    let s = g.as_mut().ok_or_else(|| String::from("没有终端会话"))?;
    s.writer.write_all(text.as_bytes()).map_err(|e| format!("写入失败: {}", e))?;
    s.writer.flush().map_err(|e| format!("flush 失败: {}", e))?;
    Ok(())
}

// ---------------- ConPTY：给子进程一个真终端 ----------------
#[cfg(windows)]
mod pty {
    use crate::klog;
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;
    use std::os::windows::io::FromRawHandle;
    use std::ptr;

    pub type Handle = *mut core::ffi::c_void;

    #[repr(C)]
    #[derive(Default)]
    pub struct StartupInfoW {
        pub cb: u32,
        pub lpReserved: *mut u16,
        pub lpDesktop: *mut u16,
        pub lpTitle: *mut u16,
        pub dwX: u32,
        pub dwY: u32,
        pub dwXSize: u32,
        pub dwYSize: u32,
        pub dwXCountChars: u32,
        pub dwYCountChars: u32,
        pub dwFillAttribute: u32,
        pub dwFlags: u32,
        pub wShowWindow: u16,
        pub cbReserved2: u16,
        pub lpReserved2: *mut u8,
        pub hStdInput: Handle,
        pub hStdOutput: Handle,
        pub hStdError: Handle,
    }

    #[repr(C)]
    pub struct StartupInfoExW {
        pub si: StartupInfoW,
        pub attr: *mut core::ffi::c_void,
    }

    #[repr(C)]
    #[derive(Default)]
    pub struct ProcessInformation {
        pub hProcess: Handle,
        pub hThread: Handle,
        pub pid: u32,
        pub tid: u32,
    }


    #[link(name = "kernel32")]
    extern "system" {
        pub fn FreeConsole() -> i32;
        pub fn AttachConsole(pid: u32) -> i32;
        pub fn CreateFileA(n: *const u8, acc: u32, share: u32, sec: *mut core::ffi::c_void, disp: u32, fl: u32, tmpl: Handle) -> Handle;
        pub fn SetStdHandle(kind: u32, h: Handle) -> i32;
        fn CreatePipe(r: *mut Handle, w: *mut Handle, sa: *mut core::ffi::c_void, n: u32) -> i32;
        fn CloseHandle(h: Handle) -> i32;
        fn ClosePseudoConsole(h: Handle);
        fn DeleteProcThreadAttributeList(l: *mut core::ffi::c_void);
        fn CreatePseudoConsole(size: u32, input: Handle, output: Handle, flags: u32, out: *mut Handle) -> i32;
        fn InitializeProcThreadAttributeList(l: *mut core::ffi::c_void, c: u32, f: u32, size: *mut usize) -> i32;
        fn UpdateProcThreadAttribute(l: *mut core::ffi::c_void, f: u32, attr: usize, v: *mut core::ffi::c_void, sz: usize, p: *mut core::ffi::c_void, r: *mut usize) -> i32;
        fn CreateProcessW(app: *const u16, cmd: *mut u16, pa: *mut core::ffi::c_void, ta: *mut core::ffi::c_void, inh: i32, fl: u32, env: *mut core::ffi::c_void, cwd: *const u16, si: *mut StartupInfoW, pi: *mut ProcessInformation) -> i32;
        fn WaitForSingleObject(h: Handle, ms: u32) -> u32;
        fn GetExitCodeProcess(h: Handle, code: *mut u32) -> i32;
        fn ResizePseudoConsole(hpc: Handle, size: u32) -> i32;
    }

    fn wide(s: &str) -> Vec<u16> {
        OsStr::new(s).encode_wide().chain(std::iter::once(0)).collect()
    }

    pub struct ConPty {
        pub reader: std::fs::File,
        pub writer: PtyWriter,
        pub pid: u32,
        pub running: std::sync::Arc<std::sync::atomic::AtomicBool>,
    }

    unsafe impl Send for ConPty {}

    pub struct PtyWriter {
        file: std::fs::File,
        console: usize,
    }
    impl std::io::Write for PtyWriter {
        fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
            std::io::Write::write(&mut self.file, bytes)
        }
        fn flush(&mut self) -> std::io::Result<()> { std::io::Write::flush(&mut self.file) }
    }
    impl Drop for PtyWriter {
        fn drop(&mut self) {
            let h = self.console;
            // Reader thread keeps draining while Windows tears down the console.
            // Never block the session-map lock on ClosePseudoConsole.
            std::thread::spawn(move || unsafe { ClosePseudoConsole(h as Handle); });
        }
    }

    /// 和最小复现程序完全一致的实现（已验证可用）
    pub fn spawn(cmdline: &str, cols: i16, rows: i16) -> Result<ConPty, String> {
        unsafe {
            let (mut in_r, mut in_w): (Handle, Handle) = (ptr::null_mut(), ptr::null_mut());
            let (mut out_r, mut out_w): (Handle, Handle) = (ptr::null_mut(), ptr::null_mut());
            assert!(CreatePipe(&mut in_r, &mut in_w, ptr::null_mut(), 0) != 0);
            assert!(CreatePipe(&mut out_r, &mut out_w, ptr::null_mut(), 0) != 0);

            // 低字 = 列数（宽），高字 = 行数（高）
            let size: u32 = ((rows as u32) << 16) | (cols as u32);
            let mut pc: Handle = ptr::null_mut();
            let hr = CreatePseudoConsole(size, in_r, out_w, 0, &mut pc);
            klog(&format!("    [pty] CreatePseudoConsole hr={}", hr));
            if hr != 0 {
                for h in [in_r, in_w, out_r, out_w] { CloseHandle(h); }
                return Err("CreatePseudoConsole 失败".into());
            }

            let mut list_size: usize = 0;
            InitializeProcThreadAttributeList(ptr::null_mut(), 1, 0, &mut list_size);
            let mut mem: Vec<usize> = vec![0; (list_size + 7) / 8];
            let list = mem.as_mut_ptr() as *mut core::ffi::c_void;
            let ok1 = InitializeProcThreadAttributeList(list, 1, 0, &mut list_size);
            let ok2 = UpdateProcThreadAttribute(
                list, 0, 0x0002_0016,
                pc as *mut core::ffi::c_void, std::mem::size_of::<Handle>(),
                ptr::null_mut(), ptr::null_mut(),
            );
            klog(&format!("    [pty] InitAttr={} UpdateAttr={}", ok1, ok2));

            let mut si: StartupInfoExW = std::mem::zeroed();
            si.si.cb = std::mem::size_of::<StartupInfoExW>() as u32;
            si.attr = list;
            // 关键：告诉系统「这次不要继承我的标准句柄」。
            // 本进程自己的 stdout 往往被重定向到文件/管道（服务化运行时必然如此），
            // 不显式给 INVALID_HANDLE_VALUE 的话，cmd/bash 会去用那些继承来的句柄，
            // 于是跳过伪终端绑定 → 起得来、零输出、立刻退出。
            // STARTF_USESTDHANDLES | STARTF_USESHOWWINDOW
            // 多出来的那个 SHOWWINDOW 位 + wShowWindow=SW_HIDE，是给
            // 「Win11 把 conhost 交给 Windows Terminal」擦屁股的：不加的话
            // 起会话会弹出一个可见的终端窗口抢焦点。
            si.si.dwFlags = 0x0000_0100 | 0x0000_0001;
            si.si.wShowWindow = 0; // SW_HIDE
            let invalid: Handle = usize::MAX as Handle;
            si.si.hStdInput = invalid;
            si.si.hStdOutput = invalid;
            si.si.hStdError = invalid;
            let mut pi: ProcessInformation = std::mem::zeroed();

            let mut cmd = wide(cmdline);
            let inh: i32 = if std::env::var("KC_PTY_INH").map(|v| v == "1").unwrap_or(false) { 1 } else { 0 };
            let close_mode = std::env::var("KC_PTY_CLOSE").unwrap_or_else(|_| String::from("post"));
            let close_pre = close_mode == "pre";
            let close_post = close_mode != "keep" && !close_pre;
            if close_pre {
                CloseHandle(in_r);
                CloseHandle(out_w);
            }
            let ok = CreateProcessW(
                ptr::null(), cmd.as_mut_ptr(), ptr::null_mut(), ptr::null_mut(), inh,
                0x0008_0000,
                ptr::null_mut(), ptr::null(), &mut si.si, &mut pi,
            );
            DeleteProcThreadAttributeList(list);
            klog(&format!("    [pty] CreateProcessW={} pid={}", ok, pi.pid));
            if ok == 0 {
                let error = std::io::Error::last_os_error();
                if !close_pre { CloseHandle(in_r); CloseHandle(out_w); }
                CloseHandle(in_w);
                CloseHandle(out_r);
                ClosePseudoConsole(pc);
                return Err(format!("CreateProcessW 失败: {:?}", error));
            }

            // 诊断：伪终端句柄是否还有效（有效则 Resize 返回 0）
            let rs = ResizePseudoConsole(pc, size);
            klog(&format!("    [pty] Resize hr={} pc={:?}", rs, pc));

            // 诊断：盯住子进程，死了就把退出码写进日志。
            // 0xC0000142 = STATUS_DLL_INIT_FAILED，通常是子进程拿不到可用的控制台。
            let running = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(true));
            {
                let hp = pi.hProcess as usize;
                let alive = running.clone();
                std::thread::spawn(move || {
                    let h = hp as Handle;
                    let w = WaitForSingleObject(h, u32::MAX);
                    let mut code: u32 = 0;
                    GetExitCodeProcess(h, &mut code);
                    if w == 0 { alive.store(false, std::sync::atomic::Ordering::SeqCst); }
                    klog(&format!("    [pty] 子进程退出 wait={} code=0x{:08X}", w, code));
                    CloseHandle(h);
                });
            }

            // 这两端已经交给伪终端，主进程必须关掉自己的副本。
            // 不关的话，子进程 fork 出的孙进程会继承到错误句柄（Bad file descriptor）。
            if close_post {
                CloseHandle(in_r);
                CloseHandle(out_w);
            }
            CloseHandle(pi.hThread);

            Ok(ConPty {
                reader: std::fs::File::from_raw_handle(out_r as _),
                writer: PtyWriter { file: std::fs::File::from_raw_handle(in_w as _), console: pc as usize },
                pid: pi.pid,
                running,
            })
        }
    }
}


// ---------------- 极简 VT 终端：在电脑端维护屏幕网格 ----------------
// ---- ANSI 颜色 → RGB ----
fn basic_color(i: usize) -> u32 {
    const P: [u32; 16] = [
        0x000000, 0xcd3131, 0x0dbc79, 0xe5e510, 0x2472c8, 0xbc3fbc, 0x11a8cd, 0xe5e5e5,
        0x666666, 0xf14c4c, 0x23d18b, 0xf5f543, 0x3b8eea, 0xd670d6, 0x29b8db, 0xffffff,
    ];
    P[i % 16]
}

fn xterm256(n: usize) -> u32 {
    if n < 16 { return basic_color(n); }
    if n < 232 {
        let i = n - 16;
        let r = (i / 36) as u32;
        let g = ((i % 36) / 6) as u32;
        let b = (i % 6) as u32;
        let f = |v: u32| if v == 0 { 0 } else { 55 + v * 40 };
        return (f(r) << 16) | (f(g) << 8) | f(b);
    }
    let v = (8 + (n - 232) as u32 * 10).min(255);
    (v << 16) | (v << 8) | v
}
mod vt {
    pub struct Screen {
        rows: usize,
        cols: usize,
        grid: Vec<Vec<(char, u32)>>,
        cur_r: usize,
        cur_c: usize,
        state: u8, // 0=ground 1=esc 2=csi 3=osc
        params: String,
        dirty: bool,
        cur_fg: u32,
        need_clear: bool,
        line_end: usize,
        alt: Option<Vec<Vec<(char, u32)>>>,
    }

    impl Screen {
        pub fn new(cols: usize, rows: usize) -> Self {
            Screen {
                rows,
                cols,
                grid: vec![vec![(' ', 0u32); cols]; rows],
                cur_r: 0,
                cur_c: 0,
                state: 0,
                params: String::new(),
                dirty: true,
                cur_fg: 0u32,
                need_clear: false,
                line_end: 0,
                alt: None,
            }
        }

        fn scroll(&mut self) {
            self.grid.remove(0);
            self.grid.push(vec![(' ', 0u32); self.cols]);
            self.line_end = 0;
        }

        fn put(&mut self, ch: char) {
            if self.cur_r >= self.rows {
                self.cur_r = self.rows - 1;
            }
            // 写到行尾就换行（标准终端的延迟折行）
            if self.cur_c >= self.cols {
                self.newline();
            }
            // readline 重绘：回到行首后第一次写入，先擦掉本行旧内容
            if self.need_clear {
                for c in self.cur_c..self.cols {
                    self.grid[self.cur_r][c] = (' ', 0u32);
                }
                self.need_clear = false;
            }
            self.grid[self.cur_r][self.cur_c] = (ch, self.cur_fg);
            self.cur_c += 1;
            if self.cur_c > self.line_end {
                self.line_end = self.cur_c;
            }
            self.dirty = true;
        }

        fn newline(&mut self) {
            // 换行了：上一行的重绘标记和行尾记录都归零
            self.need_clear = false;
            self.line_end = 0;
            // 关键：列也要归零。bash 在这条 pty 上只发 \n，
            // 不归零的话下一行会接着上一行的列位继续写（造成内容粘连）
            self.cur_c = 0;
            self.cur_r += 1;
            if self.cur_r >= self.rows {
                self.scroll();
                self.cur_r = self.rows - 1;
            }
            self.dirty = true;
        }

        fn csi(&mut self, fin: char) {
            // 参数里可能混着中间字节（空格等），先全部剔掉再按 ; 拆
            let clean: String = self
                .params
                .chars()
                .filter(|c| c.is_ascii_digit() || *c == ';')
                .collect();
            let nums: Vec<usize> = clean
                .split(';')
                .map(|s| s.parse::<usize>().unwrap_or(0))
                .collect();
            match fin {
                'H' | 'f' => {
                    let r = nums.first().copied().unwrap_or(1).max(1) - 1;
                    let c = nums.get(1).copied().unwrap_or(1).max(1) - 1;
                    self.cur_r = r.min(self.rows - 1);
                    self.cur_c = c.min(self.cols - 1);
                }
                'A' => self.cur_r = self.cur_r.saturating_sub(nums.first().copied().unwrap_or(1).max(1)),
                'B' => self.cur_r = (self.cur_r + nums.first().copied().unwrap_or(1).max(1)).min(self.rows - 1),
                'C' => self.cur_c = (self.cur_c + nums.first().copied().unwrap_or(1).max(1)).min(self.cols - 1),
                'D' => self.cur_c = self.cur_c.saturating_sub(nums.first().copied().unwrap_or(1).max(1)),
                'J' => {
                    let mode = nums.first().copied().unwrap_or(0);
                    if mode == 2 || mode == 3 {
                        for r in 0..self.rows {
                            for c in 0..self.cols {
                                self.grid[r][c] = (' ', 0u32);
                            }
                        }
                    } else {
                        for c in self.cur_c..self.cols {
                            self.grid[self.cur_r][c] = (' ', 0u32);
                        }
                        for r in self.cur_r + 1..self.rows {
                            for c in 0..self.cols {
                                self.grid[r][c] = (' ', 0u32);
                            }
                        }
                    }
                    self.dirty = true;
                }
                'K' => {
                    let mode = nums.first().copied().unwrap_or(0);
                    let start = if mode == 1 { 0 } else { self.cur_c };
                    let end = if mode == 0 { self.cols } else { self.cols };
                    for c in start..end {
                        if c < self.cols {
                            self.grid[self.cur_r][c] = (' ', 0u32);
                        }
                    }
                    self.dirty = true;
                }
                'm' => {
                    // SGR：只处理前景色（0/39 复位，30-37/90-97 基本色，38;5;n 256 色）
                    let mut i = 0usize;
                    while i < nums.len() {
                        match nums[i] {
                            0 | 39 => self.cur_fg = 0u32,
                            30..=37 => self.cur_fg = super::basic_color(nums[i] - 30),
                            90..=97 => self.cur_fg = super::basic_color(nums[i] - 90 + 8),
                            38 => {
                                if i + 2 < nums.len() && nums[i + 1] == 5 {
                                    self.cur_fg = super::xterm256(nums[i + 2]);
                                    i += 2;
                                }
                            }
                            _ => {}
                        }
                        i += 1;
                    }
                    self.dirty = true;
                }
                'h' | 'l' => {
                    // TUI 程序的备用屏：进入时保存主屏，退出时恢复。
                    // 不同程序用不同编号：1049 / 1047 / 47 都要认
                    let is_alt = self.params.contains("1049")
                        || self.params.contains("1047")
                        || self.params.contains("47");
                    if is_alt {
                        if fin == 'h' {
                            self.alt = Some(self.grid.clone());
                            for r in 0..self.rows {
                                for c in 0..self.cols {
                                    self.grid[r][c] = (' ', 0u32);
                                }
                            }
                            self.cur_r = 0;
                            self.cur_c = 0;
                        } else if let Some(saved) = self.alt.take() {
                            if saved.len() == self.rows {
                                self.grid = saved;
                            }
                            self.cur_r = 0;
                            self.cur_c = 0;
                        }
                        self.dirty = true;
                    }
                }
                _ => {}
            }
            self.params.clear();
        }

        pub fn feed(&mut self, text: &str) {
            for ch in text.chars() {
                match self.state {
                    0 => match ch {
                        '\u{1b}' => { self.state = 1; }
                        '\r' => {
                            // readline 重绘：回到行首。本行原有内容长度记下来，
                            // 重绘完如果更短，快照阶段由 line_end 兜底补空格。
                            self.need_clear = true;
                            self.cur_c = 0;
                            self.dirty = true;
                        }
                        '\n' => { self.newline(); }
                        '\u{8}' => { self.cur_c = self.cur_c.saturating_sub(1); }
                        '\t' => {
                            let next = ((self.cur_c / 8) + 1) * 8;
                            self.cur_c = next.min(self.cols - 1);
                        }
                        c if (c as u32) >= 0x20 => { self.put(c); }
                        _ => {}
                    },
                    1 => match ch {
                        '[' => { self.state = 2; self.params.clear(); }
                        ']' => { self.state = 3; }
                        // ESC ( ) * + # % 后面还要吃掉一个字符（字符集/编码切换），
                        // 不吃的话那个字符会被当成正文打印出来
                        '(' | ')' | '*' | '+' | '#' | '%' => { self.state = 4; }
                        _ => { self.state = 0; }
                    },
                    2 => {
                        // CSI 标准规则：参数字节 0x20-0x3F 一直累积，
                        // 直到终止字节 0x40-0x7E 才结束。
                        // 之前用「非数字即结束」，遇到 ESC[4 q 这种就散架了，
                        // 剩下的字符会被当正文打印（屏幕上those 4 / m 就是这么来的）。
                        let code = ch as u32;
                        if (0x20..=0x3F).contains(&code) {
                            self.params.push(ch);
                        } else if (0x40..=0x7E).contains(&code) {
                            self.csi(ch);
                            self.state = 0;
                        } else {
                            self.state = 0;
                        }
                    }
                    3 => {
                        // OSC：BEL 或 ESC \ (ST) 结束
                        if ch == '\u{7}' {
                            self.state = 0;
                        } else if ch == '\u{1b}' {
                            self.state = 5;
                        }
                    }
                    4 => { self.state = 0; }   // 吞掉 ESC( 后面的那一个字符
                    5 => { self.state = 0; }   // 吞掉 OSC 的 ST 结尾
                    _ => { self.state = 0; }
                }
            }
        }

        /// 整屏快照：每行去掉尾部空格
        pub fn snapshot(&mut self) -> String {
            self.dirty = false;
            let mut out = String::new();
            for r in 0..self.rows {
                let line: String = self.grid[r].iter().map(|(c, _)| *c).collect();
                out.push_str(line.trim_end());
                if r + 1 < self.rows {
                    out.push('\n');
                }
            }
            // 去掉末尾空行
            while out.ends_with('\n') {
                out.pop();
            }
            // 颜色块：按行做游程编码，只列非默认色的片段
            // 格式：行:起-止:RRGGBB;...
            let mut colors = String::new();
            for r in 0..self.rows {
                let mut c = 0usize;
                while c < self.cols {
                    let fg = self.grid[r][c].1;
                    if fg == 0 {
                        c += 1;
                        continue;
                    }
                    let start = c;
                    while c < self.cols && self.grid[r][c].1 == fg {
                        c += 1;
                    }
                    if !colors.is_empty() {
                        colors.push(';');
                    }
                    colors.push_str(&format!("{}:{}-{}:{:06x}", r, start, c - 1, fg));
                }
            }
            if !colors.is_empty() {
                out.push('\n');
                out.push_str("#K");
                out.push_str(&colors);
            }
            out
        }

        pub fn take_if_dirty(&mut self) -> Option<String> {
            if self.dirty {
                let body = self.snapshot();
                // 头部带上光标位置，手机端据此决定「正在输入的内容」画在哪一行。
                // 不带的话，TUI 里文字会被拼到最后一行（状态栏），位置就错了。
                Some(format!("#C{};{}\n{}", self.cur_r, self.cur_c, body))
            } else {
                None
            }
        }
    }
}

// 屏幕按会话分开：终端一块、智能体一块。
// 以前整个进程只有一块屏（SCREEN），agent 一旦在 PTY 里跑起来就会把
// 终端画面顶掉；分片之后两边各认各的画面。
static SCREENS: std::sync::OnceLock<Mutex<std::collections::HashMap<String, vt::Screen>>> =
    std::sync::OnceLock::new();
static SCREEN_GENS: std::sync::OnceLock<Mutex<std::collections::HashMap<String, u64>>> =
    std::sync::OnceLock::new();

fn screens() -> &'static Mutex<std::collections::HashMap<String, vt::Screen>> {
    SCREENS.get_or_init(|| Mutex::new(std::collections::HashMap::new()))
}
fn screen_gens() -> &'static Mutex<std::collections::HashMap<String, u64>> {
    SCREEN_GENS.get_or_init(|| Mutex::new(std::collections::HashMap::new()))
}

/// 给某个会话换代：旧线程即使还活着，也不会再往这块屏上画
fn vt_gen_bump(key: &str) -> u64 {
    let mut g = screen_gens().lock().unwrap_or_else(|e| e.into_inner());
    let e = g.entry(key.to_string()).or_insert(0);
    *e += 1;
    *e
}

fn vt_gen_get(key: &str) -> u64 {
    let g = screen_gens().lock().unwrap_or_else(|e| e.into_inner());
    *g.get(key).unwrap_or(&0)
}

fn vt_clear(key: &str) {
    if let Ok(mut m) = screens().lock() {
        m.remove(key);
    }
}

fn vt_feed(key: &str, gen: u64, text: &str) -> Option<String> {
    if vt_gen_get(key) != gen {
        return None; // 这是旧会话的残留线程，丢弃
    }
    let mut m = screens().lock().unwrap_or_else(|e| e.into_inner());
    let s = m
        .entry(key.to_string())
        .or_insert_with(|| vt::Screen::new(TERM_COLS as usize, TERM_ROWS as usize));
    s.feed(text);
    s.take_if_dirty()
}


#[cfg(test)]
mod cfg_tests {
    use super::*;

    #[test]
    fn only_explicit_successful_binding_answers_change_ownership() {
        assert_eq!(binding_answer(r#"{"ok": true, "bound": false}"#), Some(false));
        assert_eq!(binding_answer(r#"{"ok":true,"commands":[{"bound":false}],"bound":true}"#), Some(true));
        assert_eq!(binding_answer(r#"{"ok":false,"bound":false}"#), None);
        assert_eq!(binding_answer(r#"{"ok":true,"nested":{"bound":true}}"#), None);
        assert_eq!(binding_answer(r#"{"ok":true,"msg":"\"bound\":true"}"#), None);
        assert_eq!(binding_answer("timeout"), None);
    }

    #[test]
    fn pairing_first_run_and_restart_share_one_code() {
        let (code, token) = pairing_values(String::new(), String::new(), None);
        assert_eq!(code.len(), 6);
        assert!(code.bytes().all(|b| b.is_ascii_digit()));
        assert_eq!(code, token);
        let again = pairing_values(String::new(), String::new(), Some(code.clone()));
        assert_eq!(again, (code, token));
    }

    #[test]
    fn pairing_respects_explicit_credentials() {
        let (code, token) = pairing_values("123456".into(), "local-only".into(), Some("654321".into()));
        assert_eq!(code, "123456");
        assert_eq!(token, "local-only");
    }

    #[test]
    fn terminal_frame_sequences_increase_within_same_millisecond() {
        let buf = Arc::new(Mutex::new(Vec::new()));
        let seq = Arc::new(Mutex::new((now_ms() as u64) + 1000));
        push_chunk(&buf, &seq, "first".to_string());
        push_chunk(&buf, &seq, "second".to_string());
        let frames = buf.lock().unwrap();
        assert_eq!(frames.len(), 2);
        assert!(frames[1].0 > frames[0].0);
    }

    #[test]
    fn truncate_never_splits_a_char() {
        // 7 个汉字 = 21 字节；切在 20 会落在第三个字中间
        let s = "一二三四五六七";
        let cut = truncate_bytes(s, 20);
        assert_eq!(cut, "一二三四五六");
        // 原始写法会 panic，这里确认安全版本不会
        let t = tail_bytes(s, 20);
        assert!(t.is_char_boundary(0));
        assert_eq!(t, "二三四五六七");
        // 截断点正好在边界上时不多切
        assert_eq!(truncate_bytes(s, 21), s);
        assert_eq!(truncate_bytes("abc", 99), "abc");
    }

    #[test]
    fn mask_hides_secret_values() {
        let orig = "{\n  \"env\": {\n    \"ANTHROPIC_AUTH_TOKEN\": \"sk-abc123\",\n    \"MODEL\": \"foo\"\n  }\n}";
        let masked = mask_secrets(orig);
        assert!(masked.contains(MASK), "应该出现占位符");
        assert!(!masked.contains("sk-abc123"), "真实密钥不能出现在输出里");
        assert!(masked.contains("foo"), "非敏感值要原样保留");
    }

    #[test]
    fn restore_puts_secret_back() {
        let orig = "{\n  \"env\": {\n    \"ANTHROPIC_AUTH_TOKEN\": \"sk-abc123\",\n    \"MODEL\": \"foo\"\n  }\n}";
        let masked = mask_secrets(orig);
        let restored = restore_masked(&masked, orig);
        assert!(restored.contains("sk-abc123"), "写回时密钥必须还原");
        assert!(!restored.contains(MASK), "不能把占位符写进文件");
        assert!(restored.contains("foo"));
    }

    #[test]
    fn restore_keeps_user_edit() {
        // 用户把 model 改了，密钥仍要被还原
        let orig = "{\n  \"ANTHROPIC_AUTH_TOKEN\": \"sk-abc123\",\n  \"MODEL\": \"old\"\n}";
        let masked = mask_secrets(orig);
        let edited = masked.replace("\"old\"", "\"new\"");
        let restored = restore_masked(&edited, orig);
        assert!(restored.contains("sk-abc123"), "密钥要还原");
        assert!(restored.contains("\"new\""), "用户的修改要保留");
        assert!(!restored.contains("\"old\""));
    }

    #[test]
    fn plain_text_untouched() {
        let s = "# 只是注释\n没有等号也没有冒号的一行\n";
        assert_eq!(mask_secrets(s), s);
    }

    #[test]
    fn missing_cli_output_is_not_a_version() {
        // Qoder IDE 的分发器常驻 PATH，--version 只会回这句
        assert!(looks_missing("Qoder CLI is not installed. Install: https://qoder.com"));
        assert!(looks_missing("'qoder' is not recognized as an internal or external command"));
        assert!(looks_missing("bash: foo: command not found"));
        assert!(looks_missing("无法将“xxx”项识别为 cmdlet"));
        // 真版本号不能被误伤
        assert!(!looks_missing("2.1.316 (Claude Code)"));
        assert!(!looks_missing("codex-cli 0.150.1"));
        assert!(!looks_missing("Hermes Agent v0.20.6 (2026.8.27) · upstream fcd"));
        assert!(!looks_missing("ollama version is 0.5.4-wacos-bridge"));
        assert!(!looks_missing("0.2.0-rc.2"));
    }
}
