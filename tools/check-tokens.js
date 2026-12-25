// 校验：所有 var(--x) 引用的变量都有定义
const fs = require('fs');
const path = require('path');

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (/\.(wxss|wxml)$/.test(e.name)) out.push(p);
  }
  return out;
}

const files = walk('.');
const defined = new Set();
const used = new Map(); // var -> [files]

for (const f of files) {
  const s = fs.readFileSync(f, 'utf8');
  for (const m of s.matchAll(/(--[a-z0-9-]+)\s*:/gi)) defined.add(m[1]);
  for (const m of s.matchAll(/var\(\s*(--[a-z0-9-]+)/gi)) {
    const v = m[1];
    if (!used.has(v)) used.set(v, new Set());
    used.get(v).add(f);
  }
}

let bad = 0;
for (const [v, fs_] of used) {
  if (!defined.has(v)) {
    bad++;
    console.log('未定义:', v, '-> 用于', [...fs_].join(', '));
  }
}
console.log(`\n定义变量 ${defined.size} 个，引用 ${used.size} 个，未定义 ${bad} 个`);

const unused = [...defined].filter(d => !used.has(d));
if (unused.length) console.log('定义但未使用:', unused.join(', '));
