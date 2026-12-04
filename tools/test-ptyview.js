// node tools/test-ptyview.js —— 纯逻辑自测（不连电脑端、不花云端额度）
var v = require('../src/utils/ptyview.js');

var pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra ? '  → ' + JSON.stringify(extra) : '')); }
}

// ---- 1. Claude 风格确认框 ----
var s1 = [
  '#C12;3',
  '● 我来改一下 src/app.js',
  '│ Edit(src/app.js)',
  '│   - let a = 1',
  '│   + let a = 2',
  '╭─────────────────────────────────────────╮',
  '│ Do you want to proceed?                 │',
  '│ ❯ 1. Yes                                │',
  '│   2. Yes, and don\'t ask again for this  │',
  '│   3. No, and tell Claude what to do     │',
  '╰─────────────────────────────────────────╯'
].join('\n');
var lines1 = v.toLines(s1);
var p1 = v.detectPending(lines1);
console.log('case1 toLines:', JSON.stringify(lines1.slice(0, 3)));
ok('识别出问句', p1 && /proceed/i.test(p1.q), p1);
ok('解析出 3 个选项', p1 && p1.opts.length === 3, p1 && p1.opts);
ok('选项文本去掉了右边框', p1 && p1.opts[0].text === 'Yes', p1 && p1.opts[0]);

// ---- 2. 普通输出不该误报 ----
var s2 = ['#C20;0', 'bash-5.3$ ls', 'dist  docs  src', 'bash-5.3$'].join('\n');
ok('普通输出无 pending', v.detectPending(v.toLines(s2)) === null);

// ---- 3. (y/n) 型 ----
var s3 = ['#C5;0', '安装依赖需要 120MB，继续吗? (y/n)'].join('\n');
var p3 = v.detectPending(v.toLines(s3));
ok('(y/n) 型识别', p3 && p3.yn === true, p3);

// ---- 4. 增量对齐 ----
ok('普通追加', JSON.stringify(v.newLines(['a', 'b', 'c'], ['a', 'b', 'c', 'd'])) === '["d"]');
ok('滚动后仍对齐', JSON.stringify(v.newLines(['a', 'b', 'c'], ['b', 'c', 'd'])) === '["d"]');
ok('整屏重绘只吐尾巴', JSON.stringify(v.newLines(['a', 'b', 'c'], ['x', 'y'])) === '["x","y"]');

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
