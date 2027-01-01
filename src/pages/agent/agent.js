var relay = require('../../utils/relay.js');
var net = require('../../utils/net.js');
var link = require('../../utils/link.js');
// 屏幕解析：本文件内联了一份（线上编辑器里新建文件容易把树点乱，先自包含）

var work = require('../../utils/work.js');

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

// 对话内调控：直接读写当前 Agent 的原生配置，用的仍是 agentcfg 页同一套接口
// （agent_profiles / profile_read / profile_write），只是摆到了对话页上。
var CTRL_TTL = 20000;

function merge(a, b) {
  var out = {};
  Object.keys(a || {}).forEach(function (k) { out[k] = a[k]; });
  Object.keys(b || {}).forEach(function (k) { out[k] = b[k]; });
  return out;
}

// 折叠时的一句话摘要：只挑真的设了的项
function ctrlSummaryOf(fields) {
  var parts = [];
  for (var i = 0; i < fields.length; i++) {
    var f = fields[i];
    if (!f.value) continue;
    var v = f.value;
    if (f.kind === 'bool') v = v === 'true' ? '开' : '关';
    parts.push(f.label + ' ' + v);
  }
  if (!parts.length) return '这家的设置还没定，点开选';
  var s = parts.join(' · ');
  return s.length > 32 ? s.slice(0, 31) + '…' : s;
}

// 展开后的面板高度（scroll-view 必须有确定高度才能滚动）
function ctrlHeightOf(fields) {
  var h = 122;
  for (var i = 0; i < fields.length; i++) {
    var f = fields[i];
    h += 112 + (f.hint ? 34 : 0) + (f.kind === 'bool' ? 0 : 86);
  }
  if (h < 260) h = 260;
  if (h > 760) h = 760;
  return h;
}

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
    bound: false,
    deviceName: '',
    archived: false,
    chatRows: [],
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
    fileView: null,
    // 对话内调控面板
    ctrlFields: [],
    ctrlOpen: false,
    ctrlSummary: '',
    ctrlDirty: false,
    ctrlSaving: false,
    ctrlLoading: false,
    ctrlErr: '',
    ctrlBodyH: 320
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
    var self = this;
    var sid = (options && options.sid) || 'a1';
    this._space = work.space();
    var tab = work.find(work.tabs(this._space), sid);
    var id = (tab && tab.chatId) || sid;
    this.setData({ sid:sid });
    this._unwatchChats = work.watch(this._space, function (kind) {
      if (kind === 'chats' && !self._hidden) self.refreshChats();
    });
    var target = work.find(work.chats(this._space), id);
    if (target && !target.archived) this.selectChat(id);
    else this.newChatFor('', target ? work.uid() : id);
    // 先用本地存储里的绑定痕迹顶上顶栏（「名字 · 离线」），不等云端/电脑端检测
    var ls = link.localState();
    if (ls.bound) {
      this.setData({ bound: true, deviceName: this.data.deviceName || ls.name || ls.code });
    }
  },

  onHide: function () {
    this._hidden = true;
    if (this._blur) this._blur();
    this.flushDraft();
    this.stopBusyTimer();
    this._clearTimer();
    this.stopOnlineWatch();
    if (this._stream) this.endStream(null, 'unknown');
  },
  onUnload: function () {
    this.onHide();
    if (this._unwatchChats) this._unwatchChats();
  },

  onShow: function () {
    if (this._space !== work.space()) return wx.redirectTo({url:'/pages/index/index'});
    this._hidden = false;
    this._blur = work.focus(this._space, this.data.currentId);
    this.refreshChats();
    work.markRead(this._space, this.data.currentId);
    this.loadAgents();
    this.refreshMode();
    this.refreshPush();
    this.loadCtrl();
    this.startOnlineWatch();
    if (this.data.ptyOn) this.setData({ptyHint:'事件流已暂停，未收到结果的任务请核实'});
  },

  // 页面开着时每 10 秒复核一次在线状态：电脑退出后顶栏自动翻「离线」，
  // 不用退出重进或点刷新。
  startOnlineWatch: function () {
    var self = this;
    if (this._onlineTimer) return;
    this._onlineTimer = setInterval(function () { self.pollOnline(); }, 10000);
  },
  stopOnlineWatch: function () {
    if (this._onlineTimer) { clearInterval(this._onlineTimer); this._onlineTimer = null; }
  },
  pollOnline: function () {
    var self = this;
    link.check(true).then(function (st) {
      if (!self._onlineTimer) return;
      var patch = { online: !!st.online, bound: !!st.bound || !!self.data.bound };
      if (st.name) patch.deviceName = st.name;
      else if (st.bound && !self.data.deviceName) patch.deviceName = link.savedName() || '';
      self.setData(patch);
    }).catch(function () {});
  },

  goConfig: function () {
    this.setData({ drawerOpen: false });
    wx.navigateTo({ url: '/pages/agentcfg/agentcfg' });
  },

  // ---- 对话内调控：当前 Agent 的原生设置直接摆在对话页 ----
  // 元数据（有哪些字段）走 agent_profiles，值逐项 profile_read。
  // 切换智能体 / 进入页面时按 TTL 缓存，展开时如果失败可点「重读」。
  loadCtrl: function (force) {
    var self = this;
    var name = this.data.currentAgent || '';
    this._ctrlCache = this._ctrlCache || {};
    this._ctrlProfiles = this._ctrlProfiles || {};
    var switched = this._ctrlAgent !== name;
    this._ctrlAgent = name;
    if (!name) {
      this._ctrlLoadingFor = null;
      this.setData({ ctrlFields: [], ctrlSummary: '', ctrlOpen: false, ctrlDirty: false, ctrlErr: '', ctrlLoading: false });
      return;
    }
    // onLoad 与 onShow 紧挨着触发，别把同一家的读取发两遍
    if (!force && this._ctrlLoadingFor === name) return;
    var hit = this._ctrlCache[name];
    if (!force && hit && Date.now() - hit.at < CTRL_TTL) {
      this._ctrlProfiles[name] = hit.profile;
      this.setData({
        ctrlFields: hit.fields,
        ctrlSummary: hit.summary,
        ctrlBodyH: ctrlHeightOf(hit.fields),
        ctrlErr: '',
        ctrlLoading: false,
        ctrlDirty: false,
        ctrlOpen: switched ? false : this.data.ctrlOpen
      });
      return;
    }
    this._ctrlLoadingFor = name;
    this.setData({ ctrlLoading: true, ctrlErr: '', ctrlSummary: '读取中…', ctrlOpen: switched ? false : this.data.ctrlOpen, ctrlDirty: false });
    relay.configRequest('agent_profiles', {}).then(function (r) {
      if (!r || !r.ok) throw new Error((r && r.error) || '读取失败');
      if (self.data.currentAgent !== name) return null;
      var all = r.profiles || [];
      var p = null;
      for (var i = 0; i < all.length; i++) {
        if (all[i].id === name) { p = all[i]; break; }
      }
      if (!p) {
        self._ctrlLoadingFor = null;
        self.setData({ ctrlLoading: false, ctrlFields: [], ctrlSummary: '', ctrlErr: '', ctrlOpen: false });
        return null;
      }
      self._ctrlProfiles[name] = p;
      var items = (p.fields || []).map(function (f) {
        return {
          key: f.key, label: f.label, kind: f.kind, options: f.options || [], hint: f.hint || '',
          value: '', exists: false, optionIndex: 0, changed: false
        };
      });
      return Promise.all(items.map(function (f) {
        return relay.configRequest('profile_read', { configId: p.configId, field: f.key })
          .then(function (rr) {
            return (rr && rr.ok) ? { value: rr.value || '', exists: !!rr.exists } : null;
          }).catch(function () { return null; });
      })).then(function (vals) {
        if (self.data.currentAgent !== name) { self._ctrlLoadingFor = null; return; }
        self._ctrlLoadingFor = null;
        var any = false;
        var next = items.map(function (f, idx) {
          var v = vals[idx];
          if (v) any = true;
          v = v || { value: '', exists: false };
          var oi = (f.options || []).indexOf(v.value);
          return merge(f, {
            value: v.value, exists: v.exists,
            optionIndex: oi >= 0 ? oi : 0, changed: false
          });
        });
        var summary = any ? ctrlSummaryOf(next) : '读不到当前值，点开重试';
        self._ctrlCache[name] = { fields: next, summary: summary, profile: p, at: Date.now() };
        self.setData({
          ctrlLoading: false,
          ctrlFields: next,
          ctrlSummary: summary,
          ctrlBodyH: ctrlHeightOf(next),
          ctrlErr: any ? '' : '读不到当前值，点「重读」再试',
          ctrlDirty: false
        });
      });
    }).catch(function (e) {
      if (self.data.currentAgent !== name) return;
      self._ctrlLoadingFor = null;
      self.setData({
        ctrlLoading: false,
        ctrlFields: [],
        ctrlSummary: '调控读取失败',
        ctrlErr: '调控读取失败：' + ((e && e.message) ? e.message : e)
      });
    });
  },

  toggleCtrl: function () {
    var open = !this.data.ctrlOpen;
    if (open && !this.data.ctrlFields.length && !this.data.ctrlLoading) this.loadCtrl(true);
    this.setData({ ctrlOpen: open, ctrlBodyH: ctrlHeightOf(this.data.ctrlFields) });
  },

  reloadCtrl: function () {
    this.loadCtrl(true);
  },

  patchCtrl: function (idx, patch) {
    var fields = this.data.ctrlFields.slice();
    if (!fields[idx]) return;
    fields[idx] = merge(patch ? merge(fields[idx], patch) : fields[idx], { changed: true });
    var dirty = false;
    for (var i = 0; i < fields.length; i++) if (fields[i].changed) dirty = true;
    this.setData({ ctrlFields: fields, ctrlDirty: dirty, ctrlErr: '' });
  },

  onCtrlPicker: function (e) {
    var idx = Number(e.currentTarget.dataset.i);
    var f = this.data.ctrlFields[idx];
    if (!f) return;
    var val = (f.options || [])[Number(e.detail.value)] || '';
    this.patchCtrl(idx, { value: val, optionIndex: Number(e.detail.value) });
  },

  onCtrlSwitch: function (e) {
    this.patchCtrl(Number(e.currentTarget.dataset.i), { value: e.detail.value ? 'true' : 'false' });
  },

  onCtrlInput: function (e) {
    this.patchCtrl(Number(e.currentTarget.dataset.i), { value: e.detail.value });
  },

  // 串行写：每次 profile_write 都是「读原文件 → 改一键 → 写回」，并发会互相覆盖
  saveCtrl: function () {
    var self = this;
    var name = this.data.currentAgent || '';
    var p = (this._ctrlProfiles || {})[name];
    if (!p || this.data.ctrlSaving) return;
    var changes = this.data.ctrlFields.filter(function (f) { return f.changed; });
    if (!changes.length) {
      wx.showToast({ title: '没有改动', icon: 'none' });
      return;
    }
    wx.showModal({
      title: '保存到电脑？',
      content: '只改你调整过的字段，写前会自动备份原文件，密钥与其他配置不动。',
      confirmText: '保存',
      success: function (res) {
        if (!res.confirm) return;
        self.setData({ ctrlSaving: true, ctrlErr: '' });
        var chain = Promise.resolve();
        for (var i = 0; i < changes.length; i++) {
          (function (f) {
            chain = chain.then(function () {
              return relay.configRequest('profile_write', { configId: p.configId, field: f.key, value: f.value });
            }).then(function (r) {
              if (!r || !r.ok) throw new Error((r && r.error) || '写入失败');
            });
          })(changes[i]);
        }
        chain.then(function () {
          self.setData({ ctrlSaving: false, ctrlDirty: false });
          wx.showToast({ title: '已保存', icon: 'success' });
          if (self._ctrlCache) delete self._ctrlCache[name];
          self.loadCtrl(true);
        }).catch(function (e) {
          self.setData({ ctrlSaving: false });
          wx.showToast({ title: '保存失败：' + ((e && e.message) ? e.message : e), icon: 'none' });
        });
      }
    });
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
          bound: true,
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
        if (hit) link.rememberName(hit.name || hit.deviceCode);
        self.setData({
          agents: usable(hit && hit.agents).list,
          bound: !!hit,
          deviceName: hit ? (hit.name || hit.deviceCode) : (link.localBound(code) ? link.savedName() : '')
        });
        link.check(true, list).then(function (st) {
          self.setData({
            online: !!st.online,
            bound: !!st.bound || !!self.data.bound,
            deviceName: st.name || self.data.deviceName
          });
        }).catch(function () {});
        // 顺手自动发现局域网，通了就切直连，不用用户配
        net.autoDiscover(list).then(function () { self.refreshMode(); }).catch(function () {});
      }).catch(function () {
        // 云端拉不到列表（没网/没令牌）时仍要认出「有绑定但离线」，
        // 否则界面只会含糊地显示「未连接」
        link.check(true).then(function (st) {
          self.setData({
            online: !!st.online,
            bound: !!st.bound,
            deviceName: st.name || self.data.deviceName || (st.bound ? link.savedName() : '')
          });
        }).catch(function () {});
      });
    }

    if (net.getLanHost()) useLan();
    else useCloud();
  },

  // ---- 会话 ----
  refreshChats: function () {
    var rows = work.chats(this._space);
    var chat = work.find(rows, this.data.currentId);
    var archived = this.data.archived;
    var visible = rows.filter(function (c) { return !!c.archived === archived; });
    visible.sort(function (a,b) { return Number(!!b.pinned) - Number(!!a.pinned); });
    var patch = {chatRows:visible.map(function (c) {
      return {id:c.id, name:c.title || c.agent || '新对话', pinned:!!c.pinned,
        unread:c.messages.some(function (m) { return m.task && m.task.unread; }),
        preview:c.draft ? '[草稿] ' + c.draft.slice(0,30) : c.preview};
    })};
    if (chat) {
      patch.messages = chat.messages;
      patch.busy = !!work.running(chat);
      if (patch.busy && !this._busyTimer && !this._hidden) {
        this.startBusyTimer(chat.messages.filter(function (m) { return m.task; }).pop().task.start);
      }
      if (!patch.busy) this.stopBusyTimer();
    }
    this.setData(patch);
  },

  flushDraft: function () {
    clearTimeout(this._draftTimer);
    if (!this._draftDirty) return true;
    var text = this.data.draft;
    if (!work.saveDraft(this._space, this.data.currentId, text)) return false;
    this._draftDirty = false;
    return true;
  },
  selectChat: function (id) {
    if (this._stream || !this.flushDraft()) return;
    var chat = work.find(work.chats(this._space), id);
    if (!chat || chat.archived) return;
    var tabs = work.tabs(this._space);
    var tab = work.find(tabs, this.data.sid);
    if (tab && tab.chatId !== id) {
      tab.chatId = id;
      work.setTabs(this._space, tabs);
    }
    this.stopBusyTimer();
    this._blur = work.focus(this._space, id);
    this.setData({currentId:id, currentAgent:chat.agent, draft:chat.draft || '', archived:false,
      busySec:0, busyText:'等待回复…', drawerOpen:false, pickerOpen:false});
    work.markRead(this._space, id);
    this.refreshChats();
    this.loadCtrl();
    this.scrollEnd();
  },
  newChatFor: function (agentName, id) {
    if (this._stream || !this.flushDraft()) return;
    id = id || work.uid();
    if (work.edit(this._space, id, function (c) { c.agent = agentName; }, true)) this.selectChat(id);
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
    if (this.data.archived) return this.chatMenu(e);
    this.selectChat(e.currentTarget.dataset.id);
  },
  toggleArchive: function () {
    this.setData({archived:!this.data.archived});
    this.refreshChats();
  },
  chatMenu: function (e) {
    var self = this;
    var id = e.currentTarget.dataset.id;
    var c = work.find(work.chats(this._space), id);
    if (!c || !this.flushDraft()) return;
    function change(fn) { return work.edit(self._space, id, fn); }
    function afterRemoval() {
      if (self.data.currentId !== id) return;
      var next = work.chats(self._space).filter(function (x) { return !x.archived; })[0];
      if (next) self.selectChat(next.id);
      else self.newChatFor('');
    }
    wx.showActionSheet({
      itemList:['重命名',c.pinned ? '取消置顶' : '置顶',c.archived ? '恢复对话' : '归档','删除本地对话'],
      success:function (r) {
        if (r.tapIndex === 0) {
          wx.showModal({title:'重命名对话', editable:true, content:c.title || c.agent,
            placeholderText:'最多 30 个字', success:function (v) {
              var name = String(v.content || '').trim().slice(0,30);
              if (v.confirm && name) change(function (x) { x.title = name; });
            }});
        } else if (r.tapIndex === 1) {
          change(function (x) { x.pinned = !x.pinned; });
        } else if (work.running(c)) {
          wx.showToast({title:'请等本轮回复结束',icon:'none'});
        } else if (r.tapIndex === 2) {
          if (change(function (x) { x.archived = !x.archived; }) && !c.archived) afterRemoval();
        } else if (r.tapIndex === 3) {
          wx.showModal({title:'删除本地对话？',content:'这条对话的消息、收藏、草稿和任务记录都将删除，无法恢复。',
            confirmText:'删除',success:function (v) {
              if (v.confirm && work.remove(self._space,id)) afterRemoval();
            }});
        }
      }
    });
  },
  messageMenu: function (e) {
    var self = this;
    var id = this.data.currentId;
    var msg = work.find(this.data.messages,e.currentTarget.dataset.id);
    if (!msg) return;
    var actions = ['复制',msg.starred ? '取消收藏' : '收藏'];
    if (msg.role === 'me') actions.push('重新编辑');
    wx.showActionSheet({itemList:actions, success:function (r) {
      if (r.tapIndex === 0) wx.setClipboardData({data:msg.text});
      if (r.tapIndex === 1) work.edit(self._space,id,function (c) {
        var m = work.find(c.messages,msg.id);
        if (m) m.starred = !m.starred;
      });
      if (r.tapIndex === 2) {
        function useDraft() {
          if (self.data.currentId === id) self.onInput({detail:{value:msg.text}});
        }
        if (!self.data.draft) return useDraft();
        wx.showModal({title:'替换当前草稿？',content:'只放入输入框，不会发送。',success:function (v) {
          if (v.confirm) useDraft();
        }});
      }
    }});
  },
  showHistory: function () {
    this.closeDrawer();
    wx.navigateTo({url:'/pages/tasks/tasks?history=1'});
  },

  openDrawer: function () {
    if (this._stream) return wx.showToast({title:'本轮事件流结束后再切换',icon:'none'});
    this.flushDraft();
    this.refreshChats();
    this.setData({ drawerOpen: true });
  },
  closeDrawer: function () { this.setData({ drawerOpen: false }); },

  // ---- 智能体 ----
  openPicker: function () {
    if (this._stream) return wx.showToast({title:'本轮事件流结束后再切换',icon:'none'});
    this.setData({ pickerOpen: true });
  },
  closePicker: function () { this.setData({ pickerOpen: false }); },

  pickAgent: function (e) {
    if (!this.data.online) {
      this.setData({ pickerOpen: false });
      wx.showToast({ title: this.data.bound ? '电脑离线，先启动 kuaichuan.exe' : '还没连上电脑', icon: 'none', duration: 2000 });
      this.pollOnline();
      return;
    }
    var name = e.currentTarget.dataset.name;
    var exe = e.currentTarget.dataset.exe;
    var hl = e.currentTarget.dataset.headless || '0';
    this.setData({ pickerOpen: false });
    this.rememberAgent(name, exe, hl);
    // 新标签第一次选智能体时保留自己的对话和草稿，不复用别的窗口。
    if (!this.data.currentAgent && this.data.currentId) {
      if (work.edit(this._space, this.data.currentId, function (c) { c.agent = name; })) this.selectChat(this.data.currentId);
      return;
    }
    if (name === this.data.currentAgent) return;
    var saved = work.chats(this._space);
    for (var i = 0; i < saved.length; i++) {
      if (!saved[i].archived && saved[i].agent === name) return this.selectChat(saved[i].id);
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
    var job = this._stream;
    this._ev = 0;
    // 不带 --resume，改用「最近几条对话 + 这句」当一次 prompt，效果一样更好预测
    var msgs = this.data.messages.slice(0,-1);
    var ctx = [];
    for (var i = Math.max(0, msgs.length - 6); i < msgs.length; i++) {
      if (msgs[i].role === 'me') ctx.push('我：' + msgs[i].text);
      else if (msgs[i].role === 'ai' && msgs[i].text) ctx.push('你：' + msgs[i].text);
    }
    var prompt = ctx.length ? ('前面的对话：\n' + ctx.join('\n') + '\n\n现在回答这个：' + text) : text;
    this.setData({ ptyHint: '正在跑…' });
    net.lanRequest('/agent/run', 'POST', { text: prompt }).then(function (r) {
      if (self._stream !== job) return;
      if (!r || !r.ok) {
        self.endStream('没能启动：' + ((r && r.error) || '电脑端没响应'), 'failed');
        return;
      }
      self.startEvPoll();
    }).catch(function (err) {
      if (self._stream !== job) return;
      var msg = (err && (err.message || err.errMsg)) || '未知错误';
      self.endStream('未能确认启动：' + msg, 'unknown');
    });
  },

  startEvPoll: function () {
    var self = this;
    this._clearTimer();
    this._ptyTimer = setInterval(function () { self.evTick(); }, 350);
  },

  evTick: function () {
    var self = this;
    var job = this._stream;
    if (!job || this._reading === job) return;
    this._reading = job;
    net.lanRequest('/agent/events?since=' + this._ev, 'GET').then(function (r) {
      if (job !== self._stream) return;
      if (!r || !r.ok) return self.endStream('未能读取任务结果', 'unknown');
      if (r.now) self._ev = r.now;
      var evs = r.events || [];
      for (var i = 0; i < evs.length && self._stream === job; i++) {
        var o = null;
        try { o = JSON.parse(evs[i].line); } catch (e) { continue; }
        self.onAgentEvent(o);
      }
      if (!r.busy && !evs.length) self.endStream(null, 'unknown');
    }).catch(function () {
      if (job === self._stream) self.endStream('连接中断，结果待核实', 'unknown');
    }).then(function () { if (self._reading === job) self._reading = null; });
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
      var failed = o.is_error || /^error/.test(o.subtype || '');
      this.endStream(last && last.role === 'ai' && last.text === txt ? null : txt, failed ? 'failed' : 'done');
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
    if (!t || !this._stream) return;
    work.record(this._stream, {role:'ai', text:t, time:nowTime()});
    this.scrollEnd();
  },

  endStream: function (text, state) {
    var job = this._stream;
    if (!job) return;
    this._clearTimer();
    this._stream = null;
    this.fillReply(job, text, state);
    if (!this._hidden) this.setData({ptyHint:state === 'done' ? '已收到结果' : '请查看任务记录'});
  },

  stopPty: function () {
    this.endStream('已停止跟踪，请在电脑上核实结果', 'unknown');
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
  onInput: function (e) {
    var self = this;
    this.setData({ draft: e.detail.value });
    this._draftDirty = true;
    clearTimeout(this._draftTimer);
    this._draftTimer = setTimeout(function () { self.flushDraft(); }, 400);
  },

  send: function () {
    var self = this;
    var text = (this.data.draft || '').trim();
    if (!text || !this._space || this.data.busy || this._space !== work.space()) return;
    // 离线不发送：顶栏已经显示「离线」，这里明说并触发一次复核
    if (!this.data.online) {
      wx.showToast({ title: this.data.bound ? '电脑离线，先启动 kuaichuan.exe' : '还没连上电脑', icon: 'none', duration: 2000 });
      this.pollOnline();
      return;
    }
    if (!this.data.currentAgent) {
      this.setData({ pickerOpen: true });
      return;
    }
    if (!this.data.currentId) this.newChatFor(this.data.currentAgent);
    var job = work.begin(this._space, this.data.currentId, text, nowTime());
    if (!job) return;
    clearTimeout(this._draftTimer);
    this._draftDirty = false;
    this.setData({draft:'', busy:true, busySec:0, busyText:'等待回复…'});
    this.scrollEnd();

    // 接管模式：一条消息 = 一次 claude -p 调用，回答从事件流里读
    if (this.data.ptyOn) {
      this._stream = job;
      this.agentRun(text);
      return;
    }

    // 自动分流：同一局域网走本地直连，否则走云端中转
    var exe = (this.exeMap && this.exeMap[this.data.currentAgent]) || this.data.currentAgent;
    return relay.agentAsk(this.data.currentAgent, exe, text).then(function (r) {
      if (!r || !r.ok) {
        self.fillReply(job, '发送失败：' + ((r && r.error) || '未知错误'), 'failed');
        return;
      }
      if (!self._hidden && self.data.currentId === job.chat) self.setData({ modeLabel: r.mode === 'lan' ? '局域网直连' : '云端中转' });
      if (r.mode === 'lan') {
        // 本地一次就拿到答案，不用轮询
        self.fillReply(job, r.reply || '（没有输出）', 'done');
      } else if (r.id) self.pollAgent(r.id, job);
      else self.fillReply(job, '没有收到任务编号', 'unknown');
    }).catch(function (err) {
      var reason = (err && err.message) || '未知错误';
      var uncertain = /超时|timeout|断开|网络|request:fail/i.test(reason);
      self.fillReply(job, (uncertain ? '结果待核实：' : '发送失败：') + reason, uncertain ? 'unknown' : 'failed');
    });
  },

  pollAgent: function (id, job) {
    var self = this;
    var until = Date.now() + 180000;
    function poll() {
      if (job.space !== work.space() || Date.now() >= until) {
        return self.fillReply(job, '未收到结果，请核实电脑端状态', 'unknown');
      }
      relay.agentResult(id).then(function (r) {
        var doc = (r && r.doc) || {};
        if (doc.status === 'done') {
          self.fillReply(job, (doc.reply || '').trim() || '（没有输出）', 'done');
        } else if (doc.status === 'error' || doc.status === 'failed') {
          self.fillReply(job, doc.error || '任务失败', 'failed');
        } else if (doc.status === 'timeout') {
          self.fillReply(job, '等待超时，请核实电脑端状态', 'unknown');
        } else setTimeout(poll, 500);
      }, function () { setTimeout(poll, 1500); });
    }
    setTimeout(poll, 500);
  },

  // 跑起来的时候显示已耗时，让人知道它没死
  startBusyTimer: function (start) {
    var self = this;
    this.stopBusyTimer();
    var t0 = start || Date.now();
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

  fillReply: function (job, text, state) {
    var visible = !this._hidden && this.data.currentId === job.chat && job.space === work.space();
    var message = text ? {role:'ai', text:String(text), time:nowTime(), files:extractFiles(text)} : null;
    var saved = work.record(job, message, state);
    if (!visible) return;
    if (!saved) {
      this.refreshChats();
      if (message) this.setData({messages:this.data.messages.concat([message])});
      return;
    }
    if (state !== 'done') wx.showToast({title:state === 'failed' ? '任务失败' : '任务结果待核实',icon:'none'});
    this.scrollEnd();
  },

  scrollEnd: function () {
    var self = this;
    this.setData({ anchor: '' });
    setTimeout(function () {
      if (self._hidden) return;
      var msgs = self.data.messages;
      self.setData({ anchor: msgs.length ? 'end' : '' });
    }, 60);
  }
});
