# -*- coding: utf-8 -*-
"""把 agent.js 里那段「PTY 刮屏」实现整体换成「结构化事件流」。

做法：定位 `togglePty: function () {` 到 `tapOpt: function (e) {` 之间，
整段替换。替换后保留 tapOpt/tapYN（暂时没有调用点，留给以后的确认按钮）。
"""
import io

PATH = r"C:\Users\覃庆培\Documents\SCP_欧米茄协议\工作区\快传\src\pages\agent\agent.js"

NEW = '''  // ---- 接管：走 claude 的结构化事件流，不再从屏幕刮文本 ----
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
    this.setData({ ptyHint: '正在跑…' });
    net.lanRequest('/agent/run', 'POST', { text: text }).then(function (r) {
      if (!r || !r.ok) {
        self.pushAi('（没能启动：' + ((r && r.error) || '电脑端没响应') + '）');
        self.setData({ ptyHint: '' });
        return;
      }
      self.startEvPoll();
    }).catch(function () {
      self.pushAi('（连不上电脑端）');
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
      this.pushAi('（stderr）' + o.text);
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

'''

with io.open(PATH, encoding="utf-8") as f:
    src = f.read()

start = src.index("  togglePty: function () {")
end = src.index("  tapOpt: function (e) {")
out = src[:start] + NEW + src[end:]

with io.open(PATH, "w", encoding="utf-8", newline="\n") as f:
    f.write(out)

print("replaced", len(src), "->", len(out))
