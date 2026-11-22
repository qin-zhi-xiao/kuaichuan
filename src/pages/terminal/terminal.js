var relay = require('../../utils/relay.js');

// 命令台：一条命令 -> 一次执行 -> 输出追加。
// 走 relay.run（commands 集合），不再依赖 ConPTY 的整屏快照。
//
// 多开：每个标签带一个 sid，电脑端按 sid 各起一条独立 shell
// （各自的 cwd / export）。本地的输出记录也按 sid 分开存，
// 切回某个标签还能看到它之前跑过什么。
var MAX = 400;

function logKey(sid) { return 'kc_tlog_' + sid; }

Page({
  data: {
    log: [],
    input: '',
    busy: false,
    anchor: '',
    shell: '',
    sid: 'main',
    confirmCode: ''
  },

  onLoad: function (options) {
    var self = this;
    var sid = (options && options.sid) || 'main';
    var saved = [];
    try { saved = wx.getStorageSync(logKey(sid)) || []; } catch (e) { saved = []; }
    this.setData({ sid: sid, log: saved, anchor: 'end' });
    try { this.data.confirmCode = wx.getStorageSync('kc_confirm_code') || ''; } catch (e) {}

    relay.termGetShell().then(function (r) {
      self.setData({ shell: (r && r.shell) || '' });
    }).catch(function () {});

    if (!saved.length) {
      this.append({ kind: 'sys', text: '新会话 ' + sid + '，输入命令后按发送。' });
    }
  },

  onUnload: function () { this.saveLog(); },

  saveLog: function () {
    try { wx.setStorageSync(logKey(this.data.sid), this.data.log); } catch (e) {}
  },

  append: function (e) {
    e.k = e.k || ('k' + Date.now() + Math.floor(Math.random() * 10000));
    var log = this.data.log.concat([e]);
    if (log.length > MAX) log = log.slice(log.length - MAX);
    this.setData({ log: log, anchor: 'end' });
    this.saveLog();
  },

  onInput: function (e) { this.setData({ input: e.detail.value }); },
  onEnter: function () { this.send(); },

  send: function () {
    var self = this;
    if (this.data.busy) return;
    var cmd = String(this.data.input || '').trim();
    if (!cmd) return;

    this.setData({ input: '', busy: true });
    this.append({ kind: 'cmd', text: cmd });

    relay.run(cmd, this.data.confirmCode, this.data.sid).then(function (rec) {
      self.setData({ busy: false });
      var out = (rec && rec.stdout) || '';
      var err = (rec && rec.stderr) || '';
      var st = (rec && rec.status) || 'done';

      if (out) self.append({ kind: 'out', text: out.replace(/\s+$/, '') });
      if (err) self.append({ kind: 'err', text: err.replace(/\s+$/, '') });
      if (!out && !err) self.append({ kind: 'sys', text: '（无输出）' });

      if (st !== 'done') {
        self.append({ kind: 'err', text: '[' + (relay.STATUS_TEXT[st] || st) + ']' });
      } else if (typeof rec.exitCode === 'number' && rec.exitCode !== 0) {
        self.append({ kind: 'err', text: 'exit ' + rec.exitCode });
      }
    }).catch(function (e) {
      self.setData({ busy: false });
      self.append({ kind: 'err', text: '失败：' + ((e && e.message) || e) });
    });
  },

  onRetry: function () {
    var self = this;
    var last = '';
    for (var i = this.data.log.length - 1; i >= 0; i--) {
      if (this.data.log[i].kind === 'cmd') { last = this.data.log[i].text; break; }
    }
    if (!last) return;
    this.setData({ input: last }, function () { self.send(); });
  },

  // 清空当前会话的记录（不动电脑上的 shell）
  onClear: function () {
    var self = this;
    wx.showModal({
      title: '清空输出',
      content: '只清掉这个窗口显示的内容，电脑上的会话还在。',
      success: function (r) {
        if (!r.confirm) return;
        self.setData({ log: [] });
        self.saveLog();
      }
    });
  }
});
