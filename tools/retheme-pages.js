/* 剩余页面 Apple 化：描边卡片 -> 白卡 + 淡阴影，圆角放大，控件胶囊化 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', 'src');

// { 文件: [[旧, 新], ...] }
const JOBS = {
  'pages/shell/shell.wxss': [
    // 列表项：白卡 + 阴影，大圆角
    [`.shell-item {
  display: flex; align-items: center;
  padding: 28rpx 24rpx; margin-bottom: var(--sp-3);
  background: var(--c-surface); border: 1rpx solid var(--c-line); border-radius: 14rpx;
}
.shell-item:active { background: var(--c-surface-2); }
.shell-on { border-color: var(--c-text); background: var(--c-surface-2); }`,
     `.shell-item {
  display: flex; align-items: center;
  padding: 28rpx 24rpx; margin-bottom: var(--sp-3);
  background: var(--c-surface); border-radius: var(--r-lg);
  box-shadow: var(--shadow-card);
  transition: background var(--dur-fast) var(--ease);
}
.shell-item:active { background: var(--c-surface-2); }
/* 选中态：黑描边 + 保持白底（不用深色块） */
.shell-on { border: 2rpx solid var(--c-accent); padding: 27rpx 23rpx; }`],
    // 图标方块：浅灰底 + 黑字，圆角更大
    [`.shell-icon {
  width: 76rpx; height: 76rpx; border-radius: var(--r-md);`,
     `.shell-icon {
  width: 76rpx; height: 76rpx; border-radius: 20rpx;`],
    // 徽标：胶囊
    [`.shell-badge {
  margin-left: var(--sp-2);
  padding: 0 8rpx;
  font-size: var(--fs-xs);
  line-height: 26rpx;
  color: var(--sh-badge-fg);
  border: 1rpx solid var(--sh-badge-line);
  border-radius: var(--r-sm);
}`,
     `.shell-badge {
  margin-left: var(--sp-2);
  padding: 0 12rpx;
  font-size: var(--fs-xs);
  line-height: 28rpx;
  color: var(--sh-badge-fg);
  border: 1rpx solid var(--sh-badge-line);
  border-radius: var(--r-full);
}`],
  ],

  'pages/login/login.wxss': [
    // logo：白底 + 阴影，去描边
    [`.login-logo {
  width: 120rpx; height: 120rpx;
  border-radius: 32rpx;
  background: var(--lg-logo-bg);
  border: 1rpx solid var(--c-line-2);
  color: var(--c-text);`,
     `.login-logo {
  width: 120rpx; height: 120rpx;
  border-radius: 32rpx;
  background: var(--lg-logo-bg);
  box-shadow: var(--shadow-card);
  color: var(--c-text);`],
    // 登录按钮：胶囊
    [`.lg-btn {
  height: 92rpx;
  border-radius: var(--r-lg);
  display: flex; align-items: center; justify-content: center;
  font-size: var(--fs-md);
  background: var(--lg-btn-bg);
  border: 1rpx solid var(--c-line-2);
  color: var(--c-text-2);
}
.lg-primary { background: var(--c-text); color: var(--c-bg); border-color: var(--c-text); font-weight: 600; }`,
     `.lg-btn {
  height: 92rpx;
  border-radius: var(--r-full);
  display: flex; align-items: center; justify-content: center;
  font-size: var(--fs-md);
  background: var(--lg-btn-bg);
  border: 1rpx solid var(--c-line-2);
  color: var(--c-text-2);
  transition: opacity var(--dur-fast) var(--ease);
}
.lg-btn:active { opacity: 0.72; }
.lg-primary { background: var(--c-invert-bg); color: var(--c-invert-text); border-color: var(--c-invert-bg); font-weight: 600; }`],
    // 输入框：圆角放大
    [`.lg-input {
  height: 88rpx;
  margin-bottom: var(--sp-4);
  padding: 0 24rpx;
  box-sizing: border-box;
  background: var(--c-surface);
  border: 1rpx solid var(--c-line);
  border-radius: 14rpx;`,
     `.lg-input {
  height: 88rpx;
  margin-bottom: var(--sp-4);
  padding: 0 28rpx;
  box-sizing: border-box;
  background: var(--c-surface);
  border: 1rpx solid var(--c-line);
  border-radius: var(--r-md);`],
    // 验证码按钮：胶囊
    [`.lg-code-btn {
  flex-shrink: 0;
  height: 88rpx;
  padding: 0 26rpx;
  display: flex; align-items: center; justify-content: center;
  background: var(--lg-btn-bg); border: 1rpx solid var(--c-line-2); border-radius: 14rpx;
  color: var(--c-info); font-size: var(--fs-sm);
}`,
     `.lg-code-btn {
  flex-shrink: 0;
  height: 88rpx;
  padding: 0 30rpx;
  display: flex; align-items: center; justify-content: center;
  background: var(--lg-btn-bg); border: 1rpx solid var(--c-line-2); border-radius: var(--r-full);
  color: var(--c-text-2); font-size: var(--fs-sm);
}`],
    // "即将开放"小标签：胶囊
    [`.lg-soon { margin-left: var(--sp-2); font-size: var(--fs-xs); color: var(--c-text-5); border: 1rpx solid var(--c-line-2); border-radius: 4rpx; padding: 1rpx 8rpx; }`,
     `.lg-soon { margin-left: var(--sp-2); font-size: var(--fs-xs); color: var(--c-text-4); border: 1rpx solid var(--c-line-2); border-radius: var(--r-full); padding: 2rpx 12rpx; }`],
    // 分隔线文字：之前误用了错误描边色
    [`.lg-divider text { padding: 0 24rpx; font-size: var(--fs-xs); color: var(--lg-err-line); }`,
     `.lg-divider text { padding: 0 24rpx; font-size: var(--fs-xs); color: var(--c-text-5); }`],
  ],

  'pages/index/index.wxss': [
    // 主视觉设备卡：白卡 + 阴影
    [`.dev-main {
  margin-top: var(--sp-1);
  padding: var(--sp-7) var(--sp-6);
  background: var(--c-surface);
  border: 1rpx solid var(--c-line);
  border-radius: var(--r-xl);
}`,
     `.dev-main {
  margin-top: var(--sp-1);
  padding: var(--sp-7) var(--sp-6);
  background: var(--c-surface);
  box-shadow: var(--shadow-card);
  border-radius: var(--r-xl);
}`],
    // 链路选择项：白卡 + 阴影；选中态黑描边
    [`.route-item {
  margin-top: var(--sp-2);
  padding: var(--sp-5) var(--sp-6);
  border: 1rpx solid var(--c-line);
  border-radius: var(--r-lg);
  background: var(--c-surface);
  transition: border-color var(--dur-fast) var(--ease),
              background var(--dur-fast) var(--ease);
}
.route-item.on {
  border-color: var(--c-accent);
  background: var(--c-accent-soft);
}`,
     `.route-item {
  margin-top: var(--sp-2);
  padding: var(--sp-5) var(--sp-6);
  border: 2rpx solid transparent;
  border-radius: var(--r-lg);
  background: var(--c-surface);
  box-shadow: var(--shadow-card);
  transition: border-color var(--dur-fast) var(--ease),
              background var(--dur-fast) var(--ease);
}
.route-item.on {
  border-color: var(--c-accent);
  padding: calc(var(--sp-5) - 1rpx) calc(var(--sp-6) - 1rpx);
}`],
    // 头像：去描边
    [`.avatar-sm {
  width: 64rpx;
  height: 64rpx;
  border-radius: var(--r-full);
  background: var(--c-surface-3);
  border: 1rpx solid var(--c-line-2);
  color: var(--c-text-2);`,
     `.avatar-sm {
  width: 64rpx;
  height: 64rpx;
  border-radius: var(--r-full);
  background: var(--c-surface-3);
  color: var(--c-text-2);`],
  ],

  'pages/account/account.wxss': [
    [`.avatar {
  width: 112rpx;
  height: 112rpx;
  border-radius: 56rpx;
  background: var(--c-surface-3);
  border: 1rpx solid var(--c-line-2);
  color: var(--c-text-2);`,
     `.avatar {
  width: 112rpx;
  height: 112rpx;
  border-radius: 56rpx;
  background: var(--c-surface-3);
  color: var(--c-text-2);`],
    // 操作按钮：胶囊
    [`.dev-act {
  font-size: var(--fs-sm);
  color: var(--c-info);
  padding: 6rpx 18rpx;
  border: 1rpx solid var(--c-line-2);
  border-radius: var(--r-sm);
  margin-right: var(--sp-2);
}`,
     `.dev-act {
  font-size: var(--fs-sm);
  color: var(--c-text-2);
  padding: 8rpx 22rpx;
  border: 1rpx solid var(--c-line-2);
  border-radius: var(--r-full);
  margin-right: var(--sp-2);
}`],
  ],

  'pages/agentcfg/agentcfg.wxss': [
    [`.cfg-editor {
  width: 100%;
  height: 760rpx;
  margin-top: var(--sp-3);
  padding: 20rpx;
  box-sizing: border-box;
  background: var(--c-surface);
  border: 1rpx solid var(--c-line);
  border-radius: var(--r-md);
  color: var(--c-text-2);
  font-size: var(--fs-sm);
  line-height: 1.6;
  font-family: Consolas, Menlo, monospace;
}`,
     `.cfg-editor {
  width: 100%;
  height: 760rpx;
  margin-top: var(--sp-3);
  padding: 24rpx;
  box-sizing: border-box;
  background: var(--c-inset);
  border-radius: var(--r-md);
  color: var(--c-text);
  font-size: var(--fs-sm);
  line-height: 1.6;
  font-family: "SF Mono", Consolas, Menlo, monospace;
}`],
  ],
};

let total = 0, hit = 0;
for (const [rel, pairs] of Object.entries(JOBS)) {
  const file = path.join(ROOT, rel);
  const raw = fs.readFileSync(file, 'utf8');
  const isCRLF = raw.includes('\r\n');
  let s = raw.replace(/\r\n/g, '\n');
  let n = 0;

  for (const [a, b] of pairs) {
    if (s.includes(a)) { s = s.replace(a, b); n++; }
    else { console.log('  未匹配 ' + rel + ': ' + a.slice(0, 50).replace(/\n/g, ' ')); }
  }
  fs.writeFileSync(file, isCRLF ? s.replace(/\n/g, '\r\n') : s, 'utf8');
  console.log(rel + ': ' + n + '/' + pairs.length);
  total += pairs.length; hit += n;
}
console.log(`\n合计 ${hit}/${total} 处`);
