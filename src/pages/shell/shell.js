var relay = require('../../utils/relay.js');
var net = require('../../utils/net.js');
var link = require('../../utils/link.js');
var work = require('../../utils/work.js');

var LABELS = { gitbash: 'Git Bash', cmd: 'CMD', powershell: 'PowerShell' };

// 三个环境的默认描述（检测结果只是覆盖 ok 字段）
var META = {
  gitbash: { id: 'gitbash', label: 'Git Bash', desc: 'MINGW64 · 支持 git、node、npm' },
  cmd: { id: 'cmd', label: 'CMD', desc: 'Windows 命令提示符' },
  powershell: { id: 'powershell', label: 'PowerShell', desc: '对象管道 · 管理脚本' }
};

function buildShells(det) {
  // det: { cur, list:[{id,ok}] }，没检测到就当作都可用
  var out = [];
  var map = {};
  var list = (det && det.list) || [];
  for (var i = 0; i < list.length; i++) map[list[i].id] = !!list[i].ok;
  Object.keys(META).forEach(function (k) {
    var m = META[k];
    out.push({
      id: m.id,
      label: m.label,
      desc: m.desc,
      ok: det ? (map[m.id] !== false) : true,
      known: !!det
    });
  });
  return out;
}

Page({
  data: {
    shell: 'gitbash',
    shells: buildShells(null),
    online: false,
    bound: false,
    connectedName: '',
    hint: '',
    detected: false
  },

  onLoad: function () {
    var saved = wx.getStorageSync('kc_shell') || 'gitbash';
    this.setData({ shell: saved });
    // 本地先按「已绑定」显示名字 · 离线，link.check 回来再校正在线状态
    var ls = link.localState();
    if (ls.bound) this.setData({ bound: true, connectedName: ls.name || ls.code });
    this.detect();
    this.refreshOnline();
  },

  // 自动检测：问电脑端 /info 要 shells（有局域网地址才问得到）
  detect: function () {
    var self = this;
    var host = net.getLanHost();
    if (!host) {
      this.setData({ hint: '未配置电脑地址，先按默认值选', detected: false });
      return;
    }
    net.lanRequest('/info', 'GET').then(function (d) {
      var shells = buildShells(d && d.shells);
      var saved = self.data.shell;
      var cur = shells.filter(function (x) { return x.id === saved; })[0];
      var patch = { shells: shells, detected: true };
      // 存的那个本机没装 → 自动跳到第一个可用的，并说明原因
      if (cur && !cur.ok) {
        var firstOk = shells.filter(function (x) { return x.ok; })[0];
        if (firstOk) {
          patch.shell = firstOk.id;
          patch.hint = '本机没装 ' + LABELS[saved] + '，已自动选 ' + firstOk.label;
          wx.setStorageSync('kc_shell', firstOk.id);
        } else {
          patch.hint = '这台电脑没检测到可用的终端环境';
        }
      } else {
        patch.hint = '';
      }
      self.setData(patch);
    }).catch(function () {
      self.setData({ hint: '检测失败：电脑端没响应，先按默认值选', detected: false });
    });
  },

  refreshOnline: function () {
    var self = this;
    link.check(true).then(function (st) {
      self.setData({
        online: !!st.online,
        bound: !!st.bound,
        connectedName: st.name || (st.bound ? link.savedName() : '')
      });
    }).catch(function () {});
  },

  pick: function (e) {
    var sh = e.currentTarget.dataset.shell;
    var hit = this.data.shells.filter(function (x) { return x.id === sh; })[0];
    if (hit && hit.ok === false) {
      this.setData({ hint: '这台电脑没装 ' + (LABELS[sh] || sh) });
      return;
    }
    var self = this;
    this.setData({ shell: sh, hint: '正在切换…' });
    var space = work.space();
    var sid = 's' + Date.now().toString(36) + Math.floor(Math.random() * 100).toString(36);
    wx.setStorageSync('kc_shell', sh);
    // 和终端页同一口径：先真判链路，局域网不通就回落云端，别只看地址填没填
    link.check(true).then(function (st) {
      if (!st.online) throw new Error(st.reason || '电脑不在线');
      if (st.mode === 'lan') return net.lanRequest('/shell', 'POST', { shell: sh, sid: sid });
      return relay.termOperation('shell', sid, { shell: sh });
    }).then(function () {
      if (space !== work.space()) return;
      self.setData({ hint: '已切到 ' + (LABELS[sh] || sh) });
      self.openTerminal(sid);
    }).catch(function (err) {
      var why = (err && (err.errMsg || err.error || err.msg || err.message)) || '电脑端没响应';
      self.setData({ hint: '切换失败：' + why });
    });
  },

  // 建一个终端窗口并进去（和首页「新建窗口」同一套 sid 规则）
  openTerminal: function (sid) {
    var space = work.space();
    var s = work.tabs(space);
    var n = s.filter(function (x) { return x.type === 'terminal'; }).length + 1;
    s.push({ type: 'terminal', id: sid, title: '终端 ' + n });
    if (!work.setTabs(space, s)) return;
    wx.redirectTo({ url: '/pages/terminal/terminal?sid=' + sid });
  },

  back: function () { wx.navigateBack(); }
});
