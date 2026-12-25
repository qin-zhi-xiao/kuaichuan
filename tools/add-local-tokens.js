// 给各页面 wxss 加局部令牌块，并把该页独有语义色收进局部变量
const fs = require('fs');

const configs = {
  'pages/shell/shell.wxss': {
    block: `/* ---------- 局部令牌：终端环境品牌色 ---------- */
page {
  --sh-git-bg:     #1f2b22;
  --sh-git-fg:     #23d18b;
  --sh-cmd-bg:     #10202e;
  --sh-cmd-fg:     #3b8eea;
  --sh-ps-bg:      #1a1f36;
  --sh-ps-fg:      #7aa2f7;
  --sh-desc:       #7d848c;
  --sh-badge-fg:   #ffb4a2;
  --sh-badge-line: #6b3a33;
}

`,
    map: [
      ['#1f2b22', 'var(--sh-git-bg)'], ['#23d18b', 'var(--sh-git-fg)'],
      ['#10202e', 'var(--sh-cmd-bg)'], ['#3b8eea', 'var(--sh-cmd-fg)'],
      ['#1a1f36', 'var(--sh-ps-bg)'],  ['#7aa2f7', 'var(--sh-ps-fg)'],
      ['#7d848c', 'var(--sh-desc)'],   ['#ffb4a2', 'var(--sh-badge-fg)'],
      ['#6b3a33', 'var(--sh-badge-line)'],
    ],
  },
  'pages/login/login.wxss': {
    block: `/* ---------- 局部令牌：登录页品牌色 ---------- */
page {
  --lg-logo-bg:  #1a1f26;
  --lg-btn-bg:   #151a21;
  --lg-err-bg:   #1a1315;
  --lg-err-line: #3f454c;
  --lg-link:     #6f9dbd;
  --lg-link-2:   #9fc3d8;
}

`,
    map: [
      ['#1a1f26', 'var(--lg-logo-bg)'], ['#151a21', 'var(--lg-btn-bg)'],
      ['#1a1315', 'var(--lg-err-bg)'],  ['#3f454c', 'var(--lg-err-line)'],
      ['#6f9dbd', 'var(--lg-link)'],    ['#9fc3d8', 'var(--lg-link-2)'],
    ],
  },
  'pages/terminal/terminal.wxss': {
    block: `/* ---------- 局部令牌：终端专属配色 ---------- */
page {
  --tm-head-bg:    #1b1f24;
  --tm-key-bg:     #14181d;
  --tm-key-press:  #1d242b;
  --tm-line:       #2c343d;
  --tm-text:       #d7e0e8;
  --tm-text-2:     #cfdae5;
  --tm-text-3:     #9fb0c0;
  --tm-text-4:     #8b97a3;
  --tm-text-5:     #6b7683;
  --tm-text-6:     #5c6773;
  --tm-ph:         #4d5764;
  --tm-input-fg:   #e6eef6;
  --tm-ok:         #3ddc84;
  --tm-ok-press:   #34c173;
  --tm-ok-text:    #07120c;
  --tm-down:       #ff6b6b;
}

`,
    map: [
      ['#1b1f24', 'var(--tm-head-bg)'],   ['#14181d', 'var(--tm-key-bg)'],
      ['#1d242b', 'var(--tm-key-press)'], ['#2c343d', 'var(--tm-line)'],
      ['#d7e0e8', 'var(--tm-text)'],      ['#cfdae5', 'var(--tm-text-2)'],
      ['#9fb0c0', 'var(--tm-text-3)'],    ['#8b97a3', 'var(--tm-text-4)'],
      ['#6b7683', 'var(--tm-text-5)'],    ['#5c6773', 'var(--tm-text-6)'],
      ['#4d5764', 'var(--tm-ph)'],        ['#e6eef6', 'var(--tm-input-fg)'],
      ['#3ddc84', 'var(--tm-ok)'],        ['#34c173', 'var(--tm-ok-press)'],
      ['#07120c', 'var(--tm-ok-text)'],   ['#ff6b6b', 'var(--tm-down)'],
    ],
  },
  'pages/agent/agent.wxss': {
    block: `/* ---------- 局部令牌：对话气泡与代码块 ---------- */
page {
  --ag-bubble:       #151a21;
  --ag-bubble-2:     #1b1f26;
  --ag-code-bg:      #0e1013;
  --ag-code-fg:      #b8c0c8;
  --ag-muted:        #565c63;
  --ag-user-bg:      #1b2320;
  --ag-user-line:    #2b3f37;
  --ag-user-fg:      #cfe9df;
  --ag-accent-2:     #7ee2b8;
  --ag-accent-3:     #8fd3b6;
  --ag-accent-line:  #2f4a3f;
  --ag-accent-deep:  #34524a;
  --ag-accent-bg:    #22302a;
  --ag-accent-fg:    #e8f3ee;
  --ag-ok-line:      #3d6b52;
  --ag-ok-fg:        #7c8f88;
  --ag-warn-bg:      #1e1a12;
  --ag-warn-line:    #3a3020;
  --ag-warn-fg:      #c9a35a;
  --ag-diff-add:     #23402f;
}

`,
    map: [
      ['#151a21', 'var(--ag-bubble)'],      ['#1b1f26', 'var(--ag-bubble-2)'],
      ['#0e1013', 'var(--ag-code-bg)'],     ['#b8c0c8', 'var(--ag-code-fg)'],
      ['#565c63', 'var(--ag-muted)'],       ['#1b2320', 'var(--ag-user-bg)'],
      ['#2b3f37', 'var(--ag-user-line)'],   ['#cfe9df', 'var(--ag-user-fg)'],
      ['#7ee2b8', 'var(--ag-accent-2)'],    ['#8fd3b6', 'var(--ag-accent-3)'],
      ['#2f4a3f', 'var(--ag-accent-line)'], ['#34524a', 'var(--ag-accent-deep)'],
      ['#22302a', 'var(--ag-accent-bg)'],   ['#e8f3ee', 'var(--ag-accent-fg)'],
      ['#3d6b52', 'var(--ag-ok-line)'],     ['#7c8f88', 'var(--ag-ok-fg)'],
      ['#1e1a12', 'var(--ag-warn-bg)'],     ['#3a3020', 'var(--ag-warn-line)'],
      ['#c9a35a', 'var(--ag-warn-fg)'],     ['#23402f', 'var(--ag-diff-add)'],
    ],
  },
};

for (const [path, cfg] of Object.entries(configs)) {
  let s = fs.readFileSync(path, 'utf8');
  for (const [from, to] of cfg.map) {
    s = s.split(from).join(to);
  }
  s = cfg.block + s;
  fs.writeFileSync(path, s, 'utf8');
  const left = (s.match(/#[0-9a-fA-F]{3,8}/g) || []).length;
  console.log(`${path}: 剩余硬编码 ${left}`);
}
