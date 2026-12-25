// 生成换肤预览页：把 rpx 按 1rpx = 0.5px（750rpx = 375px）换算，
// 让浏览器能完整渲染圆角/阴影/间距等依赖 rpx 的属性。
// 用法：cd src && node ../tools/make-preview.js
const fs = require('fs');

const read = p => fs.readFileSync(p, 'utf8');
const app = read('app.wxss');
const tok = read('styles/tokens.wxss');
const pageCss = {
  index: read('pages/index/index.wxss'),
  shell: read('pages/shell/shell.wxss'),
  agent: read('pages/agent/agent.wxss'),
  terminal: read('pages/terminal/terminal.wxss'),
  login: read('pages/login/login.wxss'),
  kctabs: read('components/kctabs/kctabs.wxss'),
};

const rpx2px = s => s.replace(/(\d+(?:\.\d+)?)rpx/g, (m, n) => (parseFloat(n) * 0.5) + 'px');

// page{} 选择器在 html 里要转成 :root；局部令牌块也要转（它们也写在 page{} 里）
const toHtml = css => rpx2px(
  css.replace(/@import\s+"[^"]+";/g, '')
     .replace(/(^|\n)page\s*\{/g, '$1:root {')
);

const css = [tok, app, ...Object.values(pageCss)].map(toHtml).join('\n');

const dev = (label, inner) => `
<div class="col">
  <div class="label">${label}</div>
  <div class="dev">${inner}</div>
</div>`;

const html = `<!DOCTYPE html>
<html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<style>
${css}
/* 小程序里 view 默认 border-box，这里模拟 */
.view, view, text, span, input { box-sizing: border-box; }
body{margin:0;background:#d9dbe0;display:flex;flex-wrap:wrap;gap:28px;padding:28px;
  font-family:-apple-system,"PingFang SC","Microsoft YaHei",sans-serif}
.col{flex:0 0 auto}
.dev{width:375px;height:720px;border-radius:20px;overflow:hidden;background:#f5f5f7;
  box-shadow:0 8px 30px rgba(0,0,0,.12)}
.label{color:#333;font-size:13px;margin-bottom:10px;font-weight:600}
</style></head><body>

${dev('首页 · 已连上电脑', `
<div class="page">
  <div class="inner">
    <div class="dev-main">
      <div class="row">
        <span class="dot dot-on"></span>
        <span class="dev-name">这台电脑</span>
        <span class="dev-state">在线</span>
      </div>
      <div class="row" style="margin-top:var(--sp-2)">
        <span class="sub mono" style="font-size:var(--fs-sm)">KC-8F2A</span>
        <span class="sub" style="font-size:var(--fs-sm)">局域网直连</span>
      </div>
    </div>
    <div class="route-panel">
      <div class="route-item on">
        <div class="row"><span class="route-name">局域网直连</span><span class="sub">可用</span></div>
        <div class="sub" style="margin-top:var(--sp-1);font-size:var(--fs-xs)">192.168.1.10:8765</div>
      </div>
      <div class="route-item">
        <div class="row"><span class="route-name">云端中转</span><span class="sub">任何网络</span></div>
        <div class="sub" style="margin-top:var(--sp-1);font-size:var(--fs-xs)">走云端排队转发，慢一点但一定能通</div>
      </div>
    </div>
    <div class="sec-title">窗口</div>
    <div class="box box-press sess-row">
      <div class="row"><span class="sess-name">终端 1</span><span class="sub mono" style="font-size:var(--fs-xs)">终端</span></div>
    </div>
    <div class="box box-press" style="margin-top:var(--sp-3)">
      <div class="row"><span class="title-md">＋ 新建窗口</span><span class="sub">终端 / 智能体 ›</span></div>
      <div class="sub" style="margin-top:var(--sp-1);font-size:var(--fs-sm)">每开一个窗口，电脑上就是一条独立的会话</div>
    </div>
    <div class="btn-ghost" style="margin-top:var(--sp-7)">切换设备</div>
  </div>
</div>`)}

${dev('首页 · 配置连接', `
<div class="page">
  <div class="inner"><div class="stack">
    <div class="title-lg">配置连接</div>
    <div class="sub" style="text-align:center;margin-top:var(--sp-3)">还没有配置过电脑。在电脑上运行 kuaichuan.exe，然后点下面的「添加设备」。</div>
    <div class="box box-press" style="margin-top:var(--sp-5)">
      <div class="row"><span class="mono" style="font-size:var(--fs-md)">我的电脑</span><span class="sub mono">KC-8F2A</span></div>
    </div>
    <div class="btn-primary" style="margin-top:var(--sp-6)">添加设备</div>
    <div class="box box-press" style="margin-top:var(--sp-3)">
      <div class="row"><span class="title-md">电脑端程序</span><span class="sub">kuaichuan.exe ›</span></div>
      <div class="sub" style="margin-top:var(--sp-1);font-size:var(--fs-sm)">第一次用先看这里：从哪下载、怎么双击</div>
    </div>
    <div class="btn-ghost" style="margin-top:var(--sp-7)">切换设备</div>
    <div class="sub" style="text-align:center;margin-top:var(--sp-1);font-size:var(--fs-xs);color:var(--c-text-5)">build 1.5.0</div>
  </div></div>
</div>`)}

${dev('选择终端环境', `
<div class="page">
  <div class="tabwrap">
    <div class="kt">
      <div class="kt-tab on"><span class="kt-t">终端 1</span><span class="kt-x">×</span></div>
      <div class="kt-tab"><span class="kt-t">智能体</span></div>
      <div class="kt-add">＋</div>
    </div>
  </div>
  <div class="inner"><div class="stack">
    <div class="title-lg">选择终端环境</div>
    <div class="sub" style="text-align:center;margin-top:var(--sp-2)">
      <span class="dot dot-on"></span>这台电脑
      <span style="margin-left:var(--sp-2);color:var(--c-text-4)">· 已检测本机</span>
    </div>
    <div class="shell-list">
      <div class="shell-item shell-on">
        <div class="shell-icon gitbash-icon">&gt;_</div>
        <div class="shell-text">
          <div class="shell-name">Git Bash</div>
          <div class="shell-desc">Linux 风格命令行，工具链最全</div>
        </div>
        <div class="shell-check">✓</div>
      </div>
      <div class="shell-item">
        <div class="shell-icon cmd-icon">C:\\</div>
        <div class="shell-text">
          <div class="shell-name">命令提示符</div>
          <div class="shell-desc">Windows 自带 cmd</div>
        </div>
      </div>
      <div class="shell-item">
        <div class="shell-icon ps-icon">PS</div>
        <div class="shell-text">
          <div class="shell-name">PowerShell</div>
          <div class="shell-desc">功能更强的 Windows 脚本环境</div>
        </div>
      </div>
      <div class="shell-item shell-off">
        <div class="shell-icon ps-icon">WSL</div>
        <div class="shell-text">
          <div class="shell-name">WSL</div>
          <div class="shell-desc">本机未安装</div>
        </div>
        <div class="shell-badge">未装</div>
      </div>
    </div>
  </div></div>
</div>`)}

${dev('智能体对话', `
<div class="chat">
  <div class="topbar">
    <span class="topbar-menu">☰</span>
    <div class="topbar-mid">
      <span class="topbar-title">Claude Code</span>
      <span class="topbar-sub">这台电脑 · 局域网</span>
    </div>
    <span class="topbar-pick">切换 ›</span>
  </div>
  <div class="msgs">
    <div class="msg">
      <div class="bubble bubble-me">帮我看看 src 目录下有哪些文件</div>
      <div class="msg-time">22:41</div>
    </div>
    <div class="msg">
      <div class="bubble bubble-ai">我看一下目录结构。

主要文件：
· main.rs — 电脑端全部逻辑
· net.js — 接口层</div>
      <div class="chips">
        <span class="chip">src/main.rs</span>
        <span class="chip">src/utils/net.js</span>
      </div>
      <div class="msg-time">22:41</div>
    </div>
    <div class="msg">
      <div class="bubble bubble-ai bubble-wait">正在思考…</div>
    </div>
  </div>
  <div class="ask">
    <span class="ask-q">要覆盖已有的 main.rs 吗？</span>
    <div class="ask-opts">
      <div class="ask-btn ask-yes"><span class="ask-n">1</span><span class="ask-t">是，覆盖</span></div>
      <div class="ask-btn"><span class="ask-n">2</span><span class="ask-t">否，先备份</span></div>
    </div>
  </div>
  <div class="composer">
    <div class="composer-input">继续<span class="ph">　说点什么…</span></div>
    <div class="composer-send send-on">发送</div>
  </div>
</div>`)}

${dev('终端', `
<div class="page">
  <div class="head">
    <span class="dot live"></span>
    <span class="st">已连接</span>
    <span class="cur">~/project</span>
    <span class="note">Git Bash</span>
    <span class="re">重连</span>
  </div>
  <div class="screen">
    <div class="grid">
      <div class="row mono">user@PC ~/project $ ls</div>
      <div class="row mono">Cargo.toml  src  target</div>
      <div class="row mono">user@PC ~/project $ cargo build</div>
      <div class="row mono">   Compiling kuaichuan v1.5.0</div>
      <div class="row mono">    Finished release [optimized]</div>
      <div class="row mono">user@PC ~/project $ █</div>
    </div>
  </div>
  <div class="keys">
    <div class="key">Tab</div>
    <div class="key">Ctrl+C</div>
    <div class="key">Esc</div>
    <div class="key">↑</div>
    <div class="key">↓</div>
  </div>
  <div class="bar">
    <div class="inp">cargo test<span class="ph">　输入命令…</span></div>
    <div class="go">发送</div>
  </div>
</div>`)}

${dev('登录', `
<div class="login">
  <div class="login-brand">
    <div class="login-logo">蓬</div>
    <div class="login-name">云上蓬莱</div>
    <div class="login-sub">手机远程接管电脑终端与智能体</div>
  </div>
  <div class="login-body">
    <div class="lg-input">福_禄_寿<span class="lg-ph">　账号</span></div>
    <div class="lg-input">••••••••<span class="lg-ph">　密码</span></div>
    <div class="lg-btn lg-primary">登录</div>
    <div class="lg-divider"><span>或</span></div>
    <div class="lg-code-row">
      <div class="lg-input" style="flex:1;margin-bottom:0">验证码<span class="lg-ph">　6 位</span></div>
      <div class="lg-code-btn">获取验证码</div>
    </div>
    <div class="login-hint">验证码登录暂未开放，请先用账号密码登录。</div>
    <div class="lg-lan">云端连不上？直接连电脑（局域网）→</div>
    <div class="lg-lan" style="margin-top:var(--sp-3);color:var(--c-text-4)">电脑端程序在哪下载？›</div>
  </div>
</div>`)}

</body></html>`;

fs.writeFileSync('../tools/_preview.html', html, 'utf8');
console.log('preview written', html.length, 'chars (rpx -> px)');
