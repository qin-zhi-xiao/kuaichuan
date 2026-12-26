var net = require('../../utils/net.js');
var relay = require('../../utils/relay.js');
var link = require('../../utils/link.js');

// 真终端：直连电脑端 exe 的 ConPTY。
//   /screen  → 首屏快照（整屏 + 光标）
//   /events  → SSE 长连接，每帧一个整屏快照（带 seq 续传）
//   /input   → 按键原样写进伪终端（回车是 \r，方向键是 \x1b[A）
//
// 断线不用重建会话：重连时带上 since=最后的 seq，
// 电脑端会从环形缓冲里把这几帧补给你（最多 800 帧）。
var RECONNECT_MS = 700;
var RENDER_MS = 80; // 输出猛的时候别每帧都 setData

// ---------------- UTF-8 ----------------
// SSE 是字节流，一个汉字可能被切在两次回调的边界上，
// 所以未解码完的尾巴要留到下一块拼起来。
function utf8Decode(u8, carry) {
  var bytes = u8;
  if (carry && carry.length) {
    var merged = new Uint8Array(carry.length + bytes.length);
    merged.set(carry, 0);
    merged.set(bytes, carry.length);
    bytes = merged;
  }
  var out = '';
  var i = 0;
  var n = bytes.length;
  while (i < n) {
    var b = bytes[i];
    if (b < 0x80) { out += String.fromCharCode(b); i++; continue; }
    var need, cp;
    if ((b & 0xe0) === 0xc0) { need = 1; cp = b & 0x1f; }
    else if ((b & 0xf0) === 0xe0) { need = 2; cp = b & 0x0f; }
    else if ((b & 0xf8) === 0xf0) { need = 3; cp = b & 0x07; }
    else { i++; continue; } // 非法起始字节，丢掉
    if (i + need >= n) break; // 不完整，留到下一块
    var ok = true;
    for (var k = 1; k <= need; k++) {
      var c = bytes[i + k];
      if ((c & 0xc0) !== 0x80) { ok = false; break; }
      cp = (cp << 6) | (c & 0x3f);
    }
    if (!ok) { i++; continue; }
    i += need + 1;
    if (cp > 0xffff) {
      cp -= 0x10000;
      out += String.fromCharCode(0xd800 + (cp >> 10), 0xdc00 + (cp & 0x3ff));
    } else {
      out += String.fromCharCode(cp);
    }
  }
  return { text: out, rest: bytes.slice(i) };
}

// 电脑端送来的整屏文本首行是光标位置：#C<行>;<列>
function splitCursor(screen) {
  if (screen && screen.indexOf('#C') === 0) {
    var nl = screen.indexOf('\n');
    if (nl > 0) {
      var head = screen.slice(2, nl);
      if (/^\d+;\d+$/.test(head)) return { cursor: head, body: screen.slice(nl + 1) };
    }
  }
  return { cursor: '', body: screen || '' };
}

// ---------------- 上色 ----------------
// 电脑端在整屏文本末尾追加一行颜色表，格式：
//   #K行:起-止:RRGGBB;行:起-止:RRGGBB;…
// 行号、列号都从 0 起，是「游程编码」——只列非默认色的片段，
// 所以一整屏通常几十条就够，比逐格传省得多。
// 电脑端没解析到颜色时不会有这一行，客户端也要能照常显示。
function parseColors(s) {
  var map = {};
  var parts = String(s || '').split(';');
  for (var i = 0; i < parts.length; i++) {
    var p = parts[i];
    if (!p) continue;
    var c1 = p.indexOf(':');
    if (c1 < 0) continue;
    var c2 = p.indexOf(':', c1 + 1);
    if (c2 < 0) continue;
    var r = parseInt(p.slice(0, c1), 10);
    var ab = p.slice(c1 + 1, c2).split('-');
    var a = parseInt(ab[0], 10);
    var b = parseInt(ab[1], 10);
    var col = p.slice(c2 + 1).toLowerCase();
    if (isNaN(r) || isNaN(a) || isNaN(b) || !/^[0-9a-f]{6}$/.test(col)) continue;
    if (!map[r]) map[r] = [];
    map[r].push({ a: a, b: b, c: col });
  }
  return map;
}

// 把「整屏文本 + 颜色表」切成一行一行的色块数组。
// 输出形如 [[{t:'abc',c:'cd3131'},{t:' def'}], …]，WXML 逐段渲染。
function buildRows(text, map) {
  var lines = String(text || '').split('\n');
  var out = [];
  for (var r = 0; r < lines.length; r++) {
    var line = lines[r];
    var spans = map && map[r];
    if (!spans || !spans.length) {
      out.push([{ t: line }]);
      continue;
    }
    var segs = [];
    var pos = 0;
    for (var i = 0; i < spans.length; i++) {
      var sp = spans[i];
      var a = Math.max(0, sp.a);
      var b = Math.min(line.length - 1, sp.b);
      if (b < a) continue;
      if (a > pos) segs.push({ t: line.slice(pos, a) });
      var seg = line.slice(a, b + 1);
      if (seg) segs.push({ t: seg, c: sp.c });
      pos = b + 1;
    }
    if (pos < line.length) segs.push({ t: line.slice(pos) });
    out.push(segs.length ? segs : [{ t: '' }]);
  }
  return out;
}

function parseScreen(body) {
  var s = String(body || '');
  var at = s.lastIndexOf('\n#K');
  var text = s;
  var map = null;
  if (at >= 0) {
    text = s.slice(0, at);
    map = parseColors(s.slice(at + 3));
  } else if (s.slice(0, 2) === '#K') {
    text = '';
    map = parseColors(s.slice(2));
  }
  return { text: text.replace(/\s+$/, ''), rows: buildRows(text.replace(/\s+$/, ''), map) };
}

Page({
  data: {
    sid: 'main',
    rows: [],        // 每行是一个色块数组：[{t:'文本', c:'rrggbb'}]
    cursor: '',
    conn: 'idle', // idle | connecting | live | down
    offLabel: '未连接', // 断开时的文案：有绑定设备就显示「名字 · 离线」
    input: '',
    note: '',
    scrollTop: 0
  },

  onLoad: function (options) {
    this.setData({ sid: (options && options.sid) || 'main' });
    // 本地有绑定痕迹就先备好离线文案，别等网络判定完才从「未连接」跳成「名字 · 离线」
    var ls = link.localState();
    if (ls.bound) this.setData({ offLabel: (ls.name || ls.code || '已绑定电脑') + ' · 离线' });
    this.rx = '';        // 已解码但还没切完的文本
    this.tail = null;    // 半个 UTF-8 字符
    this.lastSeq = 0;
    this.task = null;
    this.timer = null;
    this.alive = true;
    this.connect();
  },

  onUnload: function () {
    this.alive = false;
    this.epoch = (this.epoch || 0) + 1;
    this.closeStream();
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    if (this.rtimer) { clearTimeout(this.rtimer); this.rtimer = null; }
  },

  // ---------------- 连接 ----------------
  // 走全应用统一的链路判定：局域网不通就回退云端，不再因为「填了地址但连不上」
  // 就直接判死刑。以前首页看云端列表说在线、这里看地址在就直连，两套标准打架。
  connect: function () {
    var self = this;
    this.closeStream();
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    var epoch = this.epoch = (this.epoch || 0) + 1;
    this.setData({ conn: 'connecting', note: '' });
    link.check(true).then(function (st) {
      if (!self.alive || self.epoch !== epoch) return;
      if (!st.online) {
        self.cloudMode = false;
        var off = st.bound ? ((st.name || '已绑定电脑') + ' · 离线') : '未连接';
        self.setData({ conn: 'down', note: st.reason || '连不上电脑', offLabel: off });
        return;
      }
      if (st.mode === 'lan') {
        self.cloudMode = false;
        self.connectLan();
        return;
      }
      self.cloudMode = true;
      self.connectCloud();
    }).catch(function (e) {
      if (!self.alive || self.epoch !== epoch) return;
      self.setData({ conn: 'down', note: '判定失败：' + ((e && e.message) || e) });
    });
  },

  connectLan: function () {
    var self = this;
    var epoch = this.epoch;
    this.base = net.lanBase();
    net.lanRequest('/screen?sid=' + encodeURIComponent(this.data.sid), 'GET').then(function (d) {
      if (!self.alive || self.epoch !== epoch) return;
      if (d.sessionProtocol !== 1) throw new Error('请先升级电脑端以支持独立终端');
      self.lastSeq = (d && d.seq) || 0;
      self.paint(screen0(d));
      self.setData({ conn: 'live', note: '' });
      self.openStream(self.lastSeq);
      self.showRunning(d);
    }).catch(function (e) {
      if (!self.alive || self.epoch !== epoch) return;
      // 判定说局域网在线、真连却失败（防火墙、exe 重启），回落云端再试一次
      if (relay.cloudToken && relay.cloudToken()) {
        self.cloudMode = true;
        self.setData({ note: '直连失败，已切云端中转' });
        self.connectCloud();
        return;
      }
      self.setData({ conn: 'down', note: '连不上电脑：' + ((e && e.message) || e) });
    });
  },

  // ---------------- 云端终端（中继轮询） ----------------
  connectCloud: function () {
    var self = this;
    var epoch = this.epoch;
    this.cloudBuf = '';
    this.cloudSeq = 0;
    this.setData({ conn: 'connecting', note: '云端中继' });
    var tick = function () {
      if (!self.alive || !self.cloudMode || self.epoch !== epoch) return;
      relay.call('term_read', { deviceCode: relay.getDeviceCode(), sid: self.data.sid, from: self.cloudSeq }).then(function (r) {
        if (!self.alive || self.epoch !== epoch) return;
        if (r.sessionProtocol !== 1) throw new Error('请先升级云端中继以支持独立终端');
        var txt = (r && r.text) || '';
        if (txt) {
          self.cloudSeq = (r && r.seq) || self.cloudSeq;
          self.paintCloud(txt);
        }
        self.showRunning(r);
        self.timer = setTimeout(tick, 300);
      }).catch(function (e) {
        if (!self.alive || self.epoch !== epoch) return;
        self.setData({ conn: 'down', note: '云端读不到：' + ((e && e.message) || e) });
        self.timer = setTimeout(tick, 1500);
      });
    };
    relay.termOperation('open', this.data.sid).then(function () {
      if (self.alive && self.epoch === epoch) tick();
    }).catch(function (e) {
      if (self.alive && self.epoch === epoch) self.setData({ conn: 'down', note: e.message || '终端启动失败' });
    });
  },

  // 云端推的也是整屏快照（term_push 里就是 take_if_dirty 的结果），
  // 所以直接替换、不要往上叠 —— 叠了画面会一屏一屏往下重复。
  paintCloud: function (txt) {
    this.cloudBuf = String(txt);
    this.paint(this.cloudBuf);
  },

  reconnect: function () {
    this.closeStream();
    this.connect();
  },
  restart: function () {
    var self = this;
    wx.showModal({
      title: '重启当前终端？',
      content: '当前窗口中运行的程序会结束，其他终端不受影响。',
      success: function (r) {
        if (!r.confirm) return;
        var work = self.cloudMode ? relay.termOperation('restart', self.data.sid) :
          net.lanRequest('/session_restart', 'POST', { sid: self.data.sid });
        work.then(function () { if (self.alive) self.reconnect(); }).catch(function (e) {
          if (self.alive) self.setData({ note: '重启失败：' + e.message });
        });
      }
    });
  },

  closeStream: function () {
    if (this.task) {
      var task = this.task;
      this.task = null;
      try { if (typeof task.abort === 'function') task.abort(); } catch (e) {}
    }
  },

  openStream: function (since) {
    var self = this;
    var url = this.base + '/events?sid=' + encodeURIComponent(this.data.sid) + '&since=' + (since || 0);
    var epoch = this.epoch;
    this.rx = '';
    this.tail = null;
    var task = null;
    try {
      task = wx.request({
        url: url,
        method: 'GET',
        enableChunked: true,
        timeout: 600000,
        header: { 'X-KC-Token': net.getLanToken() },
        complete: function () {
          if (!self.alive || self.epoch !== epoch || self.task !== task) return;
          self.task = null;
          self.setData({ conn: 'down', note: '连接断了，正在重连…' });
          self.scheduleReconnect();
        }
      });
    } catch (e) {
      this.setData({ conn: 'down', note: '建立长连接失败：' + ((e && e.message) || e) });
      this.scheduleReconnect();
      return;
    }

    if (!task || typeof task.onChunkReceived !== 'function') {
      if (task && task.abort) task.abort();
      // 基础库太老：退化成轮询 /screen（手感差，但画面是对的）
      this.setData({ conn: 'live', note: '基础库不支持流式，已切轮询模式' });
      this.pollLoop();
      return;
    }

    this.task = task;
    task.onChunkReceived(function (res) {
      if (self.task === task && self.epoch === epoch) self.onChunk(res && res.data);
    });
    this.setData({ conn: 'live', note: '' });
  },

  scheduleReconnect: function () {
    var self = this;
    if (!this.alive) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(function () {
      self.timer = null;
      if (!self.alive) return;
      self.openStream(self.lastSeq);
    }, RECONNECT_MS);
  },

  // 老基础库的兜底：每 300ms 拉一次快照
  pollLoop: function () {
    var self = this;
    var epoch = this.epoch;
    if (!this.alive) return;
    net.lanRequest('/screen?sid=' + encodeURIComponent(this.data.sid), 'GET').then(function (d) {
      if (!self.alive || self.epoch !== epoch) return;
      if (d && d.seq && d.seq !== self.lastSeq) {
        self.lastSeq = d.seq;
        self.paint(screen0(d));
      }
      self.showRunning(d);
      self.timer = setTimeout(function () { self.pollLoop(); }, 300);
    }).catch(function () {
      if (!self.alive || self.epoch !== epoch) return;
      self.setData({ conn: 'down', note: '轮询失败，重试中…' });
      self.timer = setTimeout(function () { self.pollLoop(); }, 1000);
    });
  },

  // ---------------- 收帧 ----------------
  onChunk: function (data) {
    if (!this.alive || !data) return;
    var u8 = data instanceof Uint8Array ? data : new Uint8Array(data);
    var dec = utf8Decode(u8, this.tail);
    this.tail = dec.rest;
    this.rx += dec.text;

    var idx;
    while ((idx = this.rx.indexOf('\n\n')) >= 0) {
      var block = this.rx.slice(0, idx);
      this.rx = this.rx.slice(idx + 2);
      this.onEvent(block);
    }
  },

  onEvent: function (block) {
    var lines = block.split('\n');
    var id = 0;
    var payload = '';
    for (var i = 0; i < lines.length; i++) {
      var ln = lines[i];
      if (ln.indexOf('id: ') === 0) id = parseInt(ln.slice(4), 10) || 0;
      else if (ln.indexOf('data: ') === 0) payload += ln.slice(6);
      // 以 ':' 开头的是心跳注释，直接忽略
    }
    if (!payload) return;
    var obj = null;
    try { obj = JSON.parse(payload); } catch (e) { return; }
    if (!obj) return;
    if (id) this.lastSeq = id;
    else if (obj.seq) this.lastSeq = obj.seq;
    if (typeof obj.screen === 'string') this.paint(obj.screen);
    this.showRunning(obj);
  },
  showRunning: function (frame) {
    if (frame && typeof frame.running === 'boolean') this.processExited = !frame.running;
    this.setData({
      conn: this.processExited ? 'down' : 'live',
      note: this.processExited ? '终端进程已退出，可重启此窗口' : ''
    });
  },

  // 攒到下一帧再画，输出猛的时候省一半 setData
  paint: function (screen) {
    var self = this;
    var sp = splitCursor(screen);
    // 同一帧不重画：颜色表跟着文本一起比，光标挪了也算变化
    var sig = sp.cursor + '|' + sp.body;
    if (sig === this.lastSig) return;
    this.lastSig = sig;
    var parsed = parseScreen(sp.body);
    this.pending = { rows: parsed.rows, cursor: sp.cursor };
    if (this.rtimer) return;
    this.rtimer = setTimeout(function () {
      self.rtimer = null;
      if (!self.alive || !self.pending) return;
      var next = self.pending;
      // 每次给个更大的 scroll-top，跟着输出滚到底（同一个值不会触发滚动）
      self.tick = (self.tick || 0) + 1;
      next.scrollTop = next.rows && next.rows.length ? 900000 + self.tick : 0;
      self.setData(next);
    }, RENDER_MS);
  },

  // ---------------- 输入 ----------------
  onInput: function (e) { this.setData({ input: e.detail.value }); },
  onEnter: function () { this.send(); },

  send: function () {
    var self = this;
    var text = String(this.data.input || '');
    this.setData({ input: '' });
    this.write(text + '\r').catch(function (e) {
      self.setData({ note: '发送失败：' + ((e && e.message) || e) });
    });
  },

  // Esc / Tab / Ctrl-C / 上下方向键
  key: function (e) {
    var self = this;
    var map = {
      esc: '\x1b',
      tab: '\t',
      ctrlc: '\x03',
      up: '\x1b[A',
      down: '\x1b[B',
      left: '\x1b[D',
      right: '\x1b[C'
    };
    var k = map[e.currentTarget.dataset.k];
    if (!k) return;
    this.write(k).catch(function (err) {
      self.setData({ note: '发送失败：' + ((err && err.message) || err) });
    });
  },

  write: function (text) {
    if (this.cloudMode) {
      return relay.termOperation('input', this.data.sid, { data: text });
    }
    return net.lanRequest('/input', 'POST', { text: text, sid: this.data.sid });
  }
});

function screen0(d) {
  if (d && typeof d.screen === 'string') return d.screen;
  return '';
}
