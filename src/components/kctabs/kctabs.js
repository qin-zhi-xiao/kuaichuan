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
      wx.redirectTo({ url: this.urlOf(t) });
    },
    addTab: function () {
      // 不再弹 actionSheet 直接建窗口：进「新建窗口」页当面选
      // （终端 / 智能体），选完才是真正的对话页。
      wx.redirectTo({ url: '/pages/index/index?new=1' });
    },
    closeTab: function (e) {
      var id = e.currentTarget.dataset.id;
      var all = load();
      var gone = null;
      var s = all.filter(function (x) { return x.id !== id; });
      for (var i = 0; i < all.length; i++) {
        if (all[i].id === id) gone = all[i];
      }
      // 关标签顺手通知电脑端把那条 shell 也关掉，别让进程在后台一直挂着。
      // 失败无所谓：电脑端下次重启自然会清掉。
      if (gone && gone.type === 'terminal' && id !== 'main') {
        try {
          var net = require('../../utils/net.js');
          net.lanRequest('/session_close', 'POST', { sid: id }).catch(function () {});
        } catch (err) {}
      }
      // 允许全关。以前这里 `if (!s.length) s = defaults();`，删光就自动塞回
      // 「终端 + Agent」两个标签，看起来像删不掉。现在关完只剩「状态」。
      wx.setStorageSync(KEY, s);
      try { wx.removeStorageSync('kc_tlog_' + id); } catch (err) {}
      this.setData({ sessions: s });
      var cur = this.data.active;
      if (cur.indexOf(':') >= 0 && cur.split(':')[1] === id) {
        // 关掉的是当前窗口：还有别的就切过去，没有了就回状态页
        wx.redirectTo({ url: s.length ? this.urlOf(s[0]) : '/pages/index/index' });
      }
    }
  }
});
