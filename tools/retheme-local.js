/* ============================================================
 * 局部令牌换肤：把各页面独有语义色从「深色 + 彩色」转为「黑白灰」
 * ------------------------------------------------------------
 * 用法：node tools/retheme-local.js
 * 作用：在各页 wxss 顶部的局部令牌块里，把深色值替换为浅色体系的值。
 *       只改令牌定义块内的色值，不动正文（正文已全部走 var()）。
 * ============================================================ */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', 'src');

// 每个文件：{ 变量名: 新色值 }
const MAP = {
  'pages/shell/shell.wxss': {
    '--sh-git-bg': '#f0f0f2', '--sh-git-fg': '#1d1d1f',
    '--sh-cmd-bg': '#f0f0f2', '--sh-cmd-fg': '#1d1d1f',
    '--sh-ps-bg':  '#f0f0f2', '--sh-ps-fg':  '#1d1d1f',
    '--sh-desc':   '#6e6e73',
    '--sh-badge-fg':   '#ff3b30',
    '--sh-badge-line': '#ffd2cf',
  },
  'pages/login/login.wxss': {
    '--lg-logo-bg':  '#ffffff',
    '--lg-btn-bg':   '#ffffff',
    '--lg-err-bg':   '#fff5f5',
    '--lg-err-line': '#ffd2cf',
    '--lg-link':     '#424245',
    '--lg-link-2':   '#1d1d1f',
  },
  'pages/terminal/terminal.wxss': {
    '--tm-head-bg':    '#ebebf0',
    '--tm-key-bg':     '#ffffff',
    '--tm-key-press':  '#ebebf0',
    '--tm-line':       '#d2d2d7',
    '--tm-text':       '#1d1d1f',
    '--tm-text-2':     '#1d1d1f',
    '--tm-text-3':     '#424245',
    '--tm-text-4':     '#6e6e73',
    '--tm-text-5':     '#86868b',
    '--tm-text-6':     '#aeaeb2',
    '--tm-ph':         '#aeaeb2',
    '--tm-input-fg':   '#1d1d1f',
    '--tm-ok':         '#1d1d1f',
    '--tm-ok-press':   '#3a3a3c',
    '--tm-ok-text':    '#ffffff',
    '--tm-down':       '#ff3b30',
  },
  'pages/agent/agent.wxss': {
    '--ag-bubble':      '#ffffff',
    '--ag-bubble-2':    '#f0f0f2',
    '--ag-code-bg':     '#f5f5f7',
    '--ag-code-fg':     '#424245',
    '--ag-muted':       '#aeaeb2',
    '--ag-user-bg':     '#1d1d1f',
    '--ag-user-line':   '#1d1d1f',
    '--ag-user-fg':     '#ffffff',
    '--ag-accent-2':    '#1d1d1f',
    '--ag-accent-3':    '#424245',
    '--ag-accent-line': '#d2d2d7',
    '--ag-accent-deep': '#424245',
    '--ag-accent-bg':   '#ebebf0',
    '--ag-accent-fg':   '#1d1d1f',
    '--ag-ok-line':     '#d2d2d7',
    '--ag-ok-fg':       '#6e6e73',
    '--ag-warn-bg':     '#f5f5f7',
    '--ag-warn-line':   '#d2d2d7',
    '--ag-warn-fg':     '#6e6e73',
    '--ag-diff-add':    '#e9f5ec',
  },
};

let ok = 0;
for (const [rel, vars] of Object.entries(MAP)) {
  const file = path.join(ROOT, rel);
  let s = fs.readFileSync(file, 'utf8');
  const before = s;

  for (const [name, val] of Object.entries(vars)) {
    // 只匹配令牌定义行：  --name:  #old;   （允许值里有空格/逗号）
    const re = new RegExp('(' + name.replace(/[-]/g, '\\-') + '\\s*:\\s*)([^;]+)(;)', 'g');
    s = s.replace(re, (m, a, _old, c) => a + val + c);
  }

  if (s === before) {
    console.log('未改动（未匹配到令牌定义）: ' + rel);
    continue;
  }
  fs.writeFileSync(file, s, 'utf8');
  ok++;
  console.log('已换肤: ' + rel + '（' + Object.keys(vars).length + ' 个令牌）');
}
console.log('\n完成，共处理 ' + ok + ' 个文件');
