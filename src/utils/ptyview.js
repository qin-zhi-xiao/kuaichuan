// 把「一块 VT 屏幕的文本快照」变成对话流 + 待确认项。
//
// 为什么这么绕：
//   智能体（Claude Code 这类）在终端里跑，问题打在屏幕上、回答是敲键盘。
//   我们没有各家的协议接口，但屏幕文本我们拿得到（/screen），
//   所以「它问了什么」「有哪几个选项」全靠这一层从文本里读出来。
//
// 两条硬规则：
//   1) 只认看起来稳定的行；光标所在行/进度条这种会原地刷新的行不算新消息。
//   2) 认不出就不弹按钮 —— 宁可少提示，不可替用户按错键。

// “按了就要付代价”的确认句。宁可漏，不要误伤日常输出。
var ASK_RE = [
  /\(y\/n\)/i, /\[y\/n\]/i, /\[Y\/n\]/i, /\[y\/N\]/i, /\(yes\/no\)/i,
  /do you want to (proceed|continue|allow|run|apply)/i,
  /would you like to/i,
  /are you sure/i,
  /allow .{0,40} to (run|edit|write|execute|delete)/i,
  /press (enter|any key)/i,
  /waiting for (your )?(approval|confirmation|input)/i
];

// 编号选项：1. Yes / 2) No / → 3 - Allow
var OPT_RE = /^\s*(?:[❯❮›>»\-*•]\s*)?(\d{1,2})\s*[.)、\]]\s*(.+?)\s*$/;

// TUI 用的盒线/装饰字符，出现在行首行尾都要剥掉再判断
var DECO_RE = /^[\s│┃|║╭╮╰╯─━┄┈▶►❯❮✓✔✗✘▌▐●○◆◇]+|[\s│┃|║╭╮╰╯─━┄┈]+$/g;

function clean(line) {
  return String(line == null ? '' : line).replace(DECO_RE, '').trim();
}

// 屏幕文本 -> 干净行数组（去掉首行光标标记 #Cr;c 与空行尾巴）
function toLines(screen) {
  var s = String(screen || '');
  var i = s.indexOf('\n');
  if (s.charAt(0) === '#' && i > 0) s = s.slice(i + 1);   // 第一行是 #C<row>;<col>
  var raw = s.split('\n');
  var out = [];
  for (var k = 0; k < raw.length; k++) {
    // 电脑端在快照末尾追加一行颜色表（#K行:起-止:RRGGBB;…），
    // 它是给终端页上色用的元数据，绝不能当成智能体的输出念出来。
    if (raw[k].slice(0, 2) === '#K' || raw[k].slice(0, 2) === '#C') continue;
    var c = clean(raw[k]);
    if (c) out.push(c);
  }
  return out;
}

// 与上一帧比较，取「新增的行」。
// 用「上一帧最后一行在新帧里的位置」来对齐：找得到就取它之后，找不到就只取尾部几行。
function newLines(prev, cur) {
  if (!cur || !cur.length) return [];
  if (!prev || !prev.length) return cur.slice(0, 40);
  var lastPrev = prev[prev.length - 1];
  var at = -1;
  for (var i = cur.length - 1; i >= 0; i--) {
    if (cur[i] === lastPrev) { at = i; break; }
  }
  if (at >= 0) return cur.slice(at + 1);
  // 对齐失败（画面被整体重绘）：只取最后两行，避免把整屏再吐一遍
  return cur.slice(Math.max(0, cur.length - 2));
}

// 方向键选择的菜单（Claude Code 的信任目录、权限确认都是这种）：
//   > No, exit
//     Yes, I trust this folder
//   Enter to confirm · Esc to cancel
// 没有编号，回答方式是「上下移光标 + 回车」，所以单独认一次。
function detectMenu(lines) {
  var n = lines.length;
  var footAt = -1;
  for (var i = n - 1; i >= Math.max(0, n - 8); i--) {
    if (/enter to confirm|press enter/i.test(lines[i] || '')) { footAt = i; break; }
  }
  if (footAt < 2) return null;
  var opts = [];
  var k = footAt - 1;
  while (k >= 0 && opts.length < 6) {
    var t = String(lines[k] || '').trim();
    if (!t) break;
    if (/esc to cancel|^security guide$|^quick safety|^claude code/i.test(t)) break;
    if (t.length > 90) break;
    var sel = /^[>❯›»]\s*/.test(t);
    var txt = t.replace(/^[>❯›»]\s*/, '').trim();
    opts.unshift({ n: '', text: txt, sel: sel });
    if (sel) break; // 光标那一行是最上面一条
    k--;
  }
  if (opts.length < 2) return null;
  var hitSel = false;
  for (var s = 0; s < opts.length; s++) if (opts[s].sel) hitSel = true;
  if (!hitSel) return null;
  // 问句：选项块上方最近的一行非空文本；优先找带问号的那句
  var q = '';
  for (var j = k - 1; j >= 0 && j > k - 8; j--) {
    var t2 = String(lines[j] || '').trim();
    if (!t2) continue;
    if (/\?|？|check:/.test(t2)) { q = t2; break; }
    if (!q) q = t2;
  }
  if (!q) for (var j2 = k - 1; j2 >= 0 && j2 > k - 8; j2--) {
    var t3 = String(lines[j2] || '').trim();
    if (t3) { q = t3; break; }
  }
  if (q.length > 90) q = q.slice(0, 90);
  var cur = 0;
  for (var o = 0; o < opts.length; o++) {
    opts[o].n = String(o + 1);
    if (opts[o].sel) cur = o;
  }
  return { q: q, opts: opts, yn: false, kind: 'menu', cur: cur };
}

// 屏尾扫一遍：是不是在等我们回答？有哪几个选项？
function detectPending(lines) {
  if (!lines || !lines.length) return null;
  var tail = lines.slice(Math.max(0, lines.length - 14));
  var askAt = -1;
  for (var i = tail.length - 1; i >= 0; i--) {
    for (var r = 0; r < ASK_RE.length; r++) {
      if (ASK_RE[r].test(tail[i])) { askAt = i; break; }
    }
    if (askAt >= 0) break;
  }
  // 编号选项往往紧跟在问句下面，也可能问句和选项在同一屏块里
  var opts = [];
  for (var j = askAt >= 0 ? askAt : 0; j < tail.length; j++) {
    var m = OPT_RE.exec(tail[j]);
    if (m) opts.push({ n: m[1], text: m[2].replace(/[│┃|║]+$/g, '').trim() });
  }
  var yn = askAt >= 0 && !opts.length && /(y\/n|yes\/no|\[Y\/n\]|\[y\/N\])/i.test(tail[askAt]);
  if (!opts.length && !yn) {
    var menu = detectMenu(tail);
    if (menu) return menu;
  }
  if (askAt < 0 && !opts.length) return null;
  var q = askAt >= 0 ? tail[askAt] : tail[tail.length - 1];
  return {
    q: q,
    opts: opts.slice(0, 6),
    // 没有编号、但问句带 (y/n) 的，给一对默认按钮
    yn: yn
  };
}

module.exports = {
  toLines: toLines,
  newLines: newLines,
  detectPending: detectPending,
  detectMenu: detectMenu
};
