var relay = require('../../utils/relay.js');
var net = require('../../utils/net.js');
var link = require('../../utils/link.js');
// 屏幕解析：本文件内联了一份（线上编辑器里新建文件容易把树点乱，先自包含）

var STORE = 'kc_chats';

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
    // #C 光标行、#K 颜色表都是电脑端附带的元数据，不是智能体说的话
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
  var q = '';
  for (var j = k - 1; j >= 0 && j > k - 8; j--) {
    var t2 = String(lines[j] || '').trim();
    if (!t2) continue;
    if (/\?|？|check:/.test(t2)) { q = t2; break; }
    if (!q) q = t2;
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
  var ynTail = askAt >= 0 && !opts.length && /(y\/n|yes\/no|\[Y\/n\]|\[y\/N\])/i.test(tail[askAt]);
  if (!opts.length && !ynTail) {
    var menu = detectMenu(tail);
    if (menu) return menu;
  }
  if (askAt < 0 && !opts.length) return null;
  var q = askAt >= 0 ? tail[askAt] : tail[tail.length - 1];
  return {
    q: q,
    opts: opts.slice(0, 6),
    // 没有编号、但问句带 (y/n) 的，给一对默认按钮
    yn: askAt >= 0 && !opts.length && /(y\/n|yes\/no|\[Y\/n\]|\[y\/N\])/i.test(q)
  };
}


// TUI 型智能体：它们要人「在终端里回一句」才能继续，
// headless 那条路问不出来，所以走「接管屏幕」。
// 命令用常见安装名；找不到就让用户自己在终端里敲。
var LAUNCH = { 'Claude Code': 'claude', 'Codex CLI': 'codex', 'DeepSeek Harness': 'dsh', 'Hermes': 'hermes' };

// 从回复里抽文件路径，做成小标签
// 只认常见的代码/文本扩展名，避免把普通英文单词当文件名
var FILE_RE = /(?:^|[\s`"'(\[])((?:[\w.@-]+[\/\\])*[\w.@-]+\.(?:js|ts|jsx|tsx|json|md|py|rs|go|java|kt|c|cpp|h|hpp|cs|rb|php|sh|ps1|bat|yml|yaml|toml|ini|cfg|conf|txt|html|css|scss|vue|sql|xml))(?=[\s`"'),;:\]\}]|$)/g;

function extractFiles(text) {
  if (!text) return [];
  var seen = {};
  var out = [];
  var m;
  FILE_RE.lastIndex = 0;
  while ((m = FILE_RE.exec(text)) !== null) {
    var f = m[1];
    // 太长的多半是误匹配
    if (f.length > 80) continue;
    if (seen[f]) continue;
    seen[f] = 1;
    out.push(f);
    if (out.length >= 6) break;
  }
  return out;
}
var SID_SEQ = 1;

function nowTime() {
  var d = new Date();
  var h = d.getHours(), m = d.getMinutes();
  return (h < 10 ? '0' : '') + h + ':' + (m < 10 ? '0' : '') + m;
}

function initialOf(name) {
  var s = String(name || '?').replace(/[^A-Za-z\u4e00-\u9fa5]/g, '');
  return (s.charAt(0) || '?').toUpperCase();
}

Page({
  data: {
    agents: [],
    online: false,
    deviceName: '',
    sessions: [],
    currentId: '',
    currentAgent: '',
    messages: [],
    draft: '',
    busy: false,
    drawerOpen: false,
    pickerOpen: false,
    modeLabel: '',
    pushQuota: 0,
    busySec: 0,
    busyText: '对方正在输入…',
    anchor: 'end',
    ptyOn: false,
    ptyHint: '',
    pending: null,
    fileView: null
  },

  // ---- 文件回看：点 chip 拉文件内容 ----
  openFile: function (e) {
    var path = e.currentTarget.dataset.path || '';
    if (!path) return;
    var self = this;
    this.setData({ fileView: { name: path.split(/[\\/]/).pop(), path: path, content: '', loading: true, error: '', truncated: false } });
    net.lanRequest('/file_read', 'POST', { path: path }).then(function (r) {
      if (!r || !r.ok) throw new Error((r && r.error) || '读取失败');
      self.setData({ fileView: {
        name: r.name || path.split(/[\\/]/).pop(),
        path: path,
        content: r.content || '',
        loading: false,
        error: '',
        truncated: !!r.truncated,
        masked: !!r.masked
      } });
    }).catch(function (err) {
      var v = self.data.fileView || {};
      v.loading = false;
      v.error = (err && err.message) || '读取失败';
      self.setData({ fileView: v });
    });
  },

  closeFile: function () { this.setData({ fileView: null }); },

  copyFile: function () {
    var v = this.data.fileView;
    if (!v || !v.content) return;
    wx.setClipboardData({ data: v.content, success: function () {
      wx.showToast({ title: '已复制全文', icon: 'none' });
    } });
  },

  onLoad: function (options) {
    var tabSid = (options && options.sid) || '';
    var saved = wx.getStorageSync(STORE) || [];
    var pick = null;
    // 标签带 sid 时，优先打开「和这个标签同一个 id」的对话。
    // 以前不管点哪个 Agent 标签都只显示 saved[0]，
    // 所以多个标签看起来是同一个窗口 —— 那才是「任务栏摆设」。
    if (tabSid) {
      for (var i = 0; i < saved.length; i++) {
        if (saved[i].id === tabSid) { pick = saved[i]; break; }
      }
      if (!pick) {
        // 这个标签是新的：给它建一条对话，id 就用标签的 sid
        pick = { id: tabSid, agent: '', preview: '', messages: [] };
        saved = saved.concat([pick]);
        wx.setStorageSync(STORE, saved);
      }
    } else {
      pick = saved[0] || null;
    }
    this.setData({ sid: tabSid || 'a1' });
    if (pick) {
      this.setData({
        sessions: saved,
        currentId: pick.id,
        currentAgent: pick.agent || '',
        messages: pick.messages || []
      });
    } else {
      this.setData({ sessions: saved });
    }
    this.loadAgents();
  },

  onHide: function () { this.stopBusyTimer(); this._clearTimer(); },
  onUnload: function () { this.stopBusyTimer(); this._clearTimer(); },

  onShow: function () {
    this.loadAgents();
    this.refreshMode();
    this.refreshPush();
    // 切走再回来：接着读屏幕（智能体在电脑那边没停）
  },

  goConfig: function () {
    this.setData({ drawerOpen: false });
    wx.navigateTo({ url: '/pages/agentcfg/agentcfg' });
  },

  // 点某一家 Agent 右侧的齿轮，直达它的专属设置页
  goAgentConfig: function (e) {
    var name = e.currentTarget.dataset.name || '';
    this.setData({ pickerOpen: false, drawerOpen: false });
    wx.navigateTo({ url: '/pages/agentcfg/agentcfg' + (name ? '?agent=' + encodeURIComponent(name) : '') });
  },

  goCurrentAgentConfig: function () {
    var name = this.data.currentAgent || '';
    wx.navigateTo({ url: '/pages/agentcfg/agentcfg' + (name ? '?agent=' + encodeURIComponent(name) : '') });
  },

  // ---- 跑完叫我 ----
  // 小程序订阅消息在教育体验版不可用（云端实测 -501001），
  // 所以这里是「预约一次提醒」，由云函数通过 webhook 推出来。
  tapBell: function () {
    var self = this;
    wx.showModal({
      title: '跑完叫我',
      content: '预约一次提醒：agent 回话时通过推送通道通知你，微信里能收到。每次预约提醒一次。',
      confirmText: '预约',
      success: function (res) {
        if (!res.confirm) return;
        relay.pushGrant().then(function (r) {
          var q = (r && r.quota) || 0;
          self.setData({ pushQuota: q });
          if (r && r.templateReady === false) {
            wx.showModal({
              title: '通知通道没配',
              content: '云端还没填 PUSH_CHANNEL / PUSH_KEY（Server酱或 PushPlus 的 key），所以现在发不出来。额度已经记下了，配好就能用。',
              showCancel: false
            });
            return;
          }
          wx.showToast({ title: '已预约，剩 ' + q + ' 次', icon: 'success' });
        }).catch(function (e) {
          wx.showToast({ title: '预约失败', icon: 'none' });
        });
      }
    });
  },

  refreshPush: function () {
    var self = this;
    relay.pushStatus().then(function (r) {
      self.setData({ pushQuota: (r && r.quota) || 0 });
    }).catch(function () {});
  },
  refreshMode: function () {
    var self = this;
    var net = require('../../utils/net.js');
    net.pick().then(function (mode) {
      self.setData({ modeLabel: mode === 'lan' ? '局域网直连' : '云端中转' });
    });
  },

  loadAgents: function () {
    var self = this;
    var net = require('../../utils/net.js');
    var code = relay.getDeviceCode();

    function toItem(a) {
      var exe = a.path || a.exe || '';
      var lower = String(exe).toLowerCase();
      // 支持「单次提问→纯文本」的智能体都标直连。权限模式由各家配置文件决定，
      // 手机端可在 agentcfg 页面编辑各家原生配置（Kimi config.toml / Qoder settings.json 等）。
      var headless = /codex|hermes|kimi|qoder|opencode|agy|antigravity|zcode|gemini|aider|cursor/.test(lower) ? '1' : '0';
      return {
        name: a.name,
        exe: exe,
        version: a.version,
        initial: initialOf(a.name),
        headless: headless,
        ok: a.ok !== false,
        note: a.note || ''
      };
    }

    // 「装了」不等于「能用」：电脑端会带回 ok/note，这里把不能对话的挑出去
    function usable(list) {
      var all = (list || []).map(toItem);
      var keep = all.filter(function (x) { return x.ok; });
      return { list: keep, skipped: all.length - keep.length };
    }

    // 局域网优先：/agents 直接问电脑，不依赖云端有没有这台设备。
    // （以前这里只看云端 devices 列表，局域网点进来就一直是「未连接到电脑」）
    function useLan() {
      net.lanRequest('/agents', 'GET').then(function (r) {
        if (!r || !r.ok || !r.agents) throw new Error('本机没报智能体');
        var u = usable(r.agents);
        self.setData({
          agents: u.list,
          skippedAgents: u.skipped,
          online: true,
          deviceName: net.getLanHost()
        });
        self.refreshMode();
      }).catch(function () { useCloud(); });
    }

    function useCloud() {
      relay.listDevices().then(function (list) {
        // 只认当前绑定的那台设备 —— 以前「列表里随便拿第一台」会把别人的
        // 智能体列出来，还把在线状态点亮，这是首页/终端状态打架的源头之一。
        var hit = link.findDevice(list, code);
        self.setData({
          agents: usable(hit && hit.agents).list,
          deviceName: hit ? (hit.name || hit.deviceCode) : ''
        });
        link.check(true).then(function (st) {
          self.setData({ online: !!st.online });
        }).catch(function () {});
        // 顺手自动发现局域网，通了就切直连，不用用户配
        net.autoDiscover(list).then(function () { self.refreshMode(); }).catch(function () {});
      }).catch(function () {});
    }

    if (net.getLanHost()) useLan();
    else useCloud();
  },

  // ---- 会话 ----
  persist: function () {
    var s = this.data.sessions;
    for (var i = 0; i < s.length; i++) {
      if (s[i].id === this.data.currentId) {
        s[i].messages = this.data.messages;
        var last = this.data.messages[this.data.messages.length - 1];
        s[i].preview = last ? last.text.slice(0, 20) : '';
      }
    }
    this.setData({ sessions: s });
    wx.setStorageSync(STORE, s);
  },

  newChatFor: function (agentName) {
    var id = 's' + (SID_SEQ++) + '_' + Date.now();
    var sess = { id: id, agent: agentName, preview: '', messages: [] };
    var list = [sess].concat(this.data.sessions);
    this.setData({
      sessions: list,
      currentId: id,
      currentAgent: agentName,
      messages: [],
      drawerOpen: false
    });
    wx.setStorageSync(STORE, list);
  },

  newChat: function () {
    this.setData({ drawerOpen: false });
    if (!this.data.currentAgent && this.data.agents.length) {
      this.newChatFor(this.data.agents[0].name);
    } else if (this.data.currentAgent) {
      this.newChatFor(this.data.currentAgent);
    } else {
      this.setData({ pickerOpen: true });
    }
  },

  switchChat: function (e) {
    var id = e.currentTarget.dataset.id;
    var s = null;
    for (var i = 0; i < this.data.sessions.length; i++) {
      if (this.data.sessions[i].id === id) s = this.data.sessions[i];
    }
    if (!s) return;
    this.setData({
      currentId: id,
      currentAgent: s.agent,
      messages: s.messages || [],
      drawerOpen: false
    });
    this.scrollEnd();
  },

  openDrawer: function () { this.setData({ drawerOpen: true }); },
  closeDrawer: function () { this.setData({ drawerOpen: false }); },

  // ---- 智能体 ----
  openPicker: function () { this.setData({ pickerOpen: true }); },
  closePicker: function () { this.setData({ pickerOpen: false }); },

  pickAgent: function (e) {
    var name = e.currentTarget.dataset.name;
    var exe = e.currentTarget.dataset.exe;
    var hl = e.currentTarget.dataset.headless || '0';
    this.setData({ pickerOpen: false });
    this.rememberAgent(name, exe, hl);
    // 换成该智能体最近一个会话，没有就新建
    for (var i = 0; i < this.data.sessions.length; i++) {
      if (this.data.sessions[i].agent === name) {
        this.setData({
          currentId: this.data.sessions[i].id,
          currentAgent: name,
          messages: this.data.sessions[i].messages || []
        });
        this.scrollEnd();
        return;
      }
    }
    this.newChatFor(name);
  },

  exeOf: function (name, exe) {
    this.exeMap = this.exeMap || {};
    this.exeMap[name] = exe;
  },

  rememberAgent: function (name, exe, headless) {
    this.exeMap = this.exeMap || {};
    this.exeHeadless = this.exeHeadless || {};
    this.exeMap[name] = exe;
    this.exeHeadless[name] = headless;
  },

  // ---- 接管屏幕（TUI 智能体） ----
  // 原理：智能体在电脑那条 PTY 里跑，问题打在屏幕上、回答是敲键盘。
  // 我们不去对接各家协议，只读 /screen 的文本，把「新增的行」当对话，
  // 把「看起来在等确认的那句」变成按钮。
  // ---- 接管：走 claude 的结构化事件流，不再从屏幕刮文本 ----
  // 电脑端跑 `claude -p <text> --output-format stream-json --verbose`，
  // stdout 每行一个 JSON 事件（system/assistant/result…），这里按 type 渲染。
  togglePty: function () {
    if (this.data.ptyOn) {
      this.stopPty();
      this.setData({ ptyOn: false, pending: null, ptyHint: '' });
      return;
    }
    if (!net.getLanHost()) {
      wx.showToast({ title: '先在设备页连上电脑', icon: 'none' });
      return;
    }
    if (!this.data.currentAgent) {
      wx.showToast({ title: '先选一个智能体', icon: 'none' });
      return;
    }
    this._ev = 0;
    this.setData({ ptyOn: true, ptyHint: '已接管 ' + this.data.currentAgent + ' · 事件流', pending: null });
  },

  _clearTimer: function () {
    if (this._ptyTimer) { clearInterval(this._ptyTimer); this._ptyTimer = null; }
  },

  // 发一条给电脑端；事件流模式下由 send() 调这里
  agentRun: function (text) {
    var self = this;
    this._ev = 0;
    // 不带 --resume，改用「最近几条对话 + 这句」当一次 prompt，效果一样更好预测
    var msgs = this.data.messages || [];
    var ctx = [];
    for (var i = Math.max(0, msgs.length - 6); i < msgs.length; i++) {
      if (msgs[i].role === 'me') ctx.push('我：' + msgs[i].text);
      else if (msgs[i].role === 'ai' && msgs[i].text) ctx.push('你：' + msgs[i].text);
    }
    var prompt = ctx.length ? ('前面的对话：\n' + ctx.join('\n') + '\n\n现在回答这个：' + text) : text;
    this.setData({ ptyHint: '正在跑…' });
    net.lanRequest('/agent/run', 'POST', { text: prompt }).then(function (r) {
      if (!r || !r.ok) {
        self.pushAi('（没能启动：' + ((r && r.error) || '电脑端没响应') + '）');
        self.setData({ ptyHint: '' });
        return;
      }
      self.startEvPoll();
    }).catch(function (err) {
      var msg = (err && (err.message || err.errMsg)) || '未知错误';
      self.pushAi('（发送失败：' + msg + '）');
      self.setData({ ptyHint: '' });
    });
  },

  startEvPoll: function () {
    var self = this;
    this._clearTimer();
    this._ptyTimer = setInterval(function () { self.evTick(); }, 350);
  },

  evTick: function () {
    var self = this;
    net.lanRequest('/agent/events?since=' + this._ev, 'GET').then(function (r) {
      if (!r || !r.ok) return;
      if (r.now) self._ev = r.now;
      var evs = r.events || [];
      for (var i = 0; i < evs.length; i++) {
        var o = null;
        try { o = JSON.parse(evs[i].line); } catch (e) { continue; }
        self.onAgentEvent(o);
      }
      if (!r.busy && evs.length === 0 && self.data.ptyHint === '正在跑…') {
        self._clearTimer();
        self.setData({ ptyHint: '已接管 ' + (self.data.currentAgent || '') + ' · 事件流' });
      }
      if (!r.busy && evs.length > 0 && self.data.ptyHint !== '') {
        // 这一轮已经收完（result 之后），停掉轮询
      }
    }).catch(function () {});
  },

  onAgentEvent: function (o) {
    if (!o) return;
    if (o.type === 'assistant') {
      var c = (o.message && o.message.content) || [];
      for (var i = 0; i < c.length; i++) {
        if (c[i].type === 'text' && c[i].text) this.pushAi(c[i].text);
        else if (c[i].type === 'tool_use') this.pushAi('· 调用 ' + c[i].name);
      }
      return;
    }
    if (o.type === 'result') {
      var txt = o.result || '';
      var last = this.data.messages[this.data.messages.length - 1];
      if (txt && (!last || last.text !== txt)) this.pushAi(txt);
      this._clearTimer();
      this.setData({ ptyHint: '已接管 ' + (this.data.currentAgent || '') + ' · 事件流' });
      return;
    }
    if (o.type === 'stderr' && o.text) {
      // claude 对自定义模型名每次都会吐一条无害告警，别让它占着气泡
      var t = String(o.text);
      if (t.indexOf('unrecognized_model') >= 0 ||
          t.indexOf("doesn't recognize the model") >= 0 ||
          t.indexOf('assumes a context window') >= 0) {
        return;
      }
      this.pushAi('（诊断）' + t);
    }
  },

  pushAi: function (text) {
    var t = String(text || '').trim();
    if (!t) return;
    var msgs = this.data.messages.concat([{
      id: 'e' + Date.now() + Math.floor(Math.random() * 1000),
      role: 'ai',
      text: t,
      time: nowTime()
    }]);
    if (msgs.length > 120) msgs = msgs.slice(msgs.length - 120);
    this.setData({ messages: msgs });
    this.scrollEnd();
  },

  stopPty: function () {
    this._clearTimer();
    this._ev = 0;
    if (net.getLanHost()) net.lanRequest('/agent/stop', 'POST', {}).catch(function () {});
  },

  tapOpt: function (e) {
    var n = e.currentTarget.dataset.n;
    if (!n) return;
    var p = this.data.pending || {};
    this._answered = { q: p.q || '', until: Date.now() + 45000 };
    var keys;
    if (p.kind === 'menu') {
      // 方向键菜单：先把光标移到目标项，再回车
      var want = Number(n) - 1;
      var cur = Number(p.cur || 0);
      var down = '\u001b[B', up = '\u001b[A';
      var seq = '';
      for (var i = cur; i < want; i++) seq += down;
      for (var j = cur; j > want; j--) seq += up;
      keys = seq + '\r';
    } else {
      keys = n + '\r';
    }
    wx.showToast({ title: '事件流模式不用点这里', icon: 'none' });
    this.setData({ pending: null, ptyHint: '' });
  },

  tapYN: function (e) {
    var v = e.currentTarget.dataset.v;
    this._answered = { q: (this.data.pending && this.data.pending.q) || '', until: Date.now() + 45000 };
    wx.showToast({ title: '事件流模式不用点这里', icon: 'none' });
    this.setData({ pending: null, ptyHint: '' });
  },

  // ---- 发送 ----
  onInput: function (e) { this.setData({ draft: e.detail.value }); },

  send: function () {
    var self = this;
    var text = (this.data.draft || '').trim();
    if (!text) return;
    if (!this.data.currentAgent) {
      this.setData({ pickerOpen: true });
      return;
    }
    if (!this.data.currentId) this.newChatFor(this.data.currentAgent);

    // 接管模式：一条消息 = 一次 claude -p 调用，回答从事件流里读
    if (this.data.ptyOn) {
      var mine = { id: 'm' + Date.now(), role: 'me', text: text, time: nowTime() };
      this.setData({ messages: this.data.messages.concat([mine]), draft: '' });
      this.scrollEnd();
      this.agentRun(text);
      return;
    }

    var msg = { id: 'm' + Date.now(), role: 'me', text: text, time: nowTime() };
    var list = this.data.messages.concat([msg]).concat([
      { id: 'r' + Date.now(), role: 'ai', text: '', time: '' }
    ]);
    this.setData({ messages: list, draft: '', busy: true, anchor: 'end', busySec: 0, busyText: '对方正在输入…' });
    this.startBusyTimer();
    this.persist();

    // 自动分流：同一局域网走本地直连，否则走云端中转
    var exe = (this.exeMap && this.exeMap[this.data.currentAgent]) || this.data.currentAgent;
    relay.agentAsk(this.data.currentAgent, exe, text).then(function (r) {
      if (!r || !r.ok) {
        self.fillReply('（发送失败：' + ((r && r.error) || '未知错误') + '）');
        return;
      }
      self.setData({ modeLabel: r.mode === 'lan' ? '局域网直连' : '云端中转' });
      if (r.mode === 'lan') {
        // 本地一次就拿到答案，不用轮询
        self.fillReply(r.reply);
      } else {
        self.pollAgent(r.id);
      }
    }).catch(function (err) {
      self.fillReply('（发送失败：' + (err && err.message ? err.message : err) + '）');
    });
  },

  pollAgent: function (id) {
    var self = this;
    var tries = 0;
    var timer = setInterval(function () {
      tries++;
      relay.agentResult(id).then(function (r) {
        var doc = (r && r.doc) || {};
        if (doc.status === 'done') {
          clearInterval(timer);
          self.fillReply((doc.reply || '').trim() || '（没有输出）');
        } else if (tries > 360) {
          clearInterval(timer);
          self.fillReply('（超时，电脑端没有回应）');
        }
      }).catch(function () {});
    }, 500);
  },

  pollResult: function (recId, myId) {
    var self = this;
    var tries = 0;
    var timer = setInterval(function () {
      tries++;
      var r = relay.getRecord(recId);
      if (r && (r.status === 'done' || r.status === 'error' || r.status === 'timeout')) {
        clearInterval(timer);
        var out = (r.stdout || '').trim() || (r.stderr || '').trim() || '（没有输出）';
        self.fillReply(out);
      } else if (tries > 60) {
        clearInterval(timer);
        self.fillReply('（超时，电脑端没有回应）');
      }
    }, 1000);
  },

  // 跑起来的时候显示已耗时，让人知道它没死
  startBusyTimer: function () {
    var self = this;
    this.stopBusyTimer();
    var t0 = Date.now();
    this._busyTimer = setInterval(function () {
      var sec = Math.floor((Date.now() - t0) / 1000);
      self.setData({
        busySec: sec,
        busyText: sec < 3 ? '对方正在输入…' : (sec < 20 ? '正在干活…' : '还在跑，别急…')
      });
    }, 1000);
  },

  stopBusyTimer: function () {
    if (this._busyTimer) {
      clearInterval(this._busyTimer);
      this._busyTimer = null;
    }
  },

  fillReply: function (text) {
    this.stopBusyTimer();
    var files = extractFiles(text);
    var msgs = this.data.messages.slice();
    if (msgs.length && msgs[msgs.length - 1].role === 'ai') {
      msgs[msgs.length - 1].text = text;
      msgs[msgs.length - 1].time = nowTime();
      msgs[msgs.length - 1].files = files;
    } else {
      msgs.push({ id: 'a' + Date.now(), role: 'ai', text: text, time: nowTime(), files: files });
    }
    this.setData({ messages: msgs, busy: false, busySec: 0 });
    this.persist();
    this.scrollEnd();
  },

  scrollEnd: function () {
    var self = this;
    this.setData({ anchor: '' });
    setTimeout(function () {
      var msgs = self.data.messages;
      self.setData({ anchor: msgs.length ? 'end' : '' });
    }, 60);
  }
});
