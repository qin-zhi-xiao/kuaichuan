// kctabs · 顶部窗口标签栏（多开版）
// 会话列表存本地 storage（kc_sessions），每个标签带一个 sid；
// sid 就是电脑端那条 shell 的编号 —— 不同标签是真正互相独立的会话，
// 不再是「同一个页面换了个标题」。
var KEY = 'kc_sessions';

function defaults() {
  return [
    { type: 'terminal', id: 'main', title: '终端' },
    { type: 'agent', id: 'a1', title: 'Agent' }
  ];
}

function load() {
  var s = wx.getStorageSync(KEY);
  // 只有「从来没存过」才给默认标签。空数组是合法的 —— 用户自己全关掉了，
  // 下次进来应该还是空的，不能又变回「终端 + Agent」。
  if (!Array.isArray(s)) {
    s = defaults();
    wx.setStorageSync(KEY, s);
  }
  return s;
}

var link = require('../../utils/link.js');

function newSid() {
  return 's' + Date.now().toString(36) + Math.floor(Math.random() * 100).toString(36);
}

Component({
  properties: {
    // 'status' | 'terminal:<id>' | 'agent:<id>'
    active: { type: String, value: 'status' }
  },
  data: {
    sessions: []
  },
  lifetimes: {
    attached: function () {
      this.setData({ sessions: load() });
    }
  },
  methods: {
    urlOf: function (s) {
      var u = '/pages/' + s.type + '/' + s.type;
      return u + '?sid=' + s.id;
    },
    tapTab: function (e) {
      var t = e.currentTarget.dataset.t;
      if (t === 'status') {
        if (this.data.active !== 'status') wx.redirectTo({ url: '/pages/index/index' });
        return;
      }
      var key = t.type + ':' + t.id;
      if (this.data.active === key) return;
      var url = this.urlOf(t);
      // 切到终端/Agent 标签也走统一门禁：离线别进死页面。
      // 页内互切（active 已经是 terminal:/agent:）用 4 秒缓存，不会每次都真探。
      link.check(true).then(function (st) {
        if (st.online) { wx.redirectTo({ url: url }); return; }
        wx.showToast({
          title: st.reason || '电脑不在线，先启动 kuaichuan.exe',
          icon: 'none',
          duration: 2500
        });
      }).catch(function () {
        wx.showToast({ title: '连不上电脑，请检查网络', icon: 'none' });
      });
    },
    addTab: function () {
      // 不再弹 actionSheet 直接建窗口：进「新建窗口」页当面选
      // （终端 / 智能体），选完才是真正的对话页。
      wx.redirectTo({ url: '/pages/index/index?new=1' });
    },
    closeTab: function (e) {
      var self = this;
      if (this.closing) return;
      var id = e.currentTarget.dataset.id;
      var all = load();
      var gone = null;
      var s = all.filter(function (x) { return x.id !== id; });
      for (var i = 0; i < all.length; i++) {
        if (all[i].id === id) gone = all[i];
      }
      // 电脑确认关闭后再删标签；失败保留标签，方便用户重试。
      var closing = Promise.resolve();
      if (gone && gone.type === 'terminal' && id !== 'main') {
        var net = require('../../utils/net.js');
        var relay = require('../../utils/relay.js');
        closing = net.pick().then(function (mode) {
          if (mode === 'lan') return net.lanRequest('/session_close', 'POST', { sid: id });
          return relay.termOperation('close', id);
        });
      }
      this.closing = true;
      return closing.then(function () {
      // 允许全关。以前这里 `if (!s.length) s = defaults();`，删光就自动塞回
      // 「终端 + Agent」两个标签，看起来像删不掉。现在关完只剩「状态」。
      wx.setStorageSync(KEY, s);
      try { wx.removeStorageSync('kc_tlog_' + id); } catch (err) {}
      self.setData({ sessions: s });
      var cur = self.data.active;
      if (cur.indexOf(':') >= 0 && cur.split(':')[1] === id) {
        // 关掉的是当前窗口：还有别的就切过去，没有了就回状态页
        wx.redirectTo({ url: s.length ? self.urlOf(s[0]) : '/pages/index/index' });
      }
      }).catch(function (err) {
        wx.showToast({ title: '关闭未完成：' + (err.message || err), icon: 'none', duration: 3000 });
      }).then(function () { self.closing = false; });
    }
  }
});
