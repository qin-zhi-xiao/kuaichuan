// 快传 · 通道选择器
// 每次请求先探测本地 exe 是否可达：
//   - 可达  → 走局域网直连（快，不花钱，不看云端余额）
//   - 不可达 → 回退云函数中转（异地可用）
// 探测结果缓存一小段时间，避免每条消息都多打一次请求。

var KEYS = { lanHost: 'kc_lan_host', lanToken: 'kc_lan_token', lastMode: 'kc_last_mode' };

var LAN_TTL = 3000; // 探测结果缓存 3 秒
var LAN_TIMEOUT = 1200; // 单次探测超时

var lanCache = { at: 0, ok: false };
var lanGeneration = 0;
var listeners = [];

function getLanHost() { return wx.getStorageSync(KEYS.lanHost) || ''; }
function setLanHost(h) {
  lanGeneration++;
  wx.setStorageSync(KEYS.lanHost, h || '');
  lanCache = { at: 0, ok: false };
}
function getLanToken() {
  var t = wx.getStorageSync(KEYS.lanToken) || '';
  // 令牌和配对码是同一个东西的两份存储：电脑端 exe 的 --code 就是它。
  // 配对码换过之后 kc_lan_token 会留旧值（曾经只写不改），直连就会 401 token mismatch，
  // 所以这里以 kc_device_code（认领/连接时写入的最新事实）为准纠偏。
  var code = '';
  try { code = wx.getStorageSync('kc_device_code') || ''; } catch (e) {}
  if (code && code !== t) {
    wx.setStorageSync(KEYS.lanToken, code);
    return code;
  }
  return t || code;
}
function setLanToken(t) {
  wx.setStorageSync(KEYS.lanToken, t || '');
  lanCache.at = 0;
}

function lanBase() {
  var h = getLanHost();
  if (!h) return '';
  if (h.indexOf('http') === 0) return h.replace(/\/+$/, '');
  return 'http://' + h.replace(/\/+$/, '');
}

// ---- 当前模式 ----
function currentMode() {
  return lanCache.ok ? 'lan' : 'cloud';
}
function modeLabel() {
  return lanCache.ok ? '局域网直连' : '云端中转';
}
function onChange(fn) { if (typeof fn === 'function') listeners.push(fn); }
function emit() {
  for (var i = 0; i < listeners.length; i++) {
    try { listeners[i](currentMode()); } catch (e) {}
  }
}

// ---- 探测：本地 exe 的 /ping 是否需要 token 都能通 ----
function probeLan() {
  var generation = lanGeneration;
  var base = lanBase();
  if (!base) return Promise.resolve(false);

  return new Promise(function (resolve) {
    var settled = false;
    function done(ok) {
      if (settled) return;
      settled = true;
      if (generation !== lanGeneration) return resolve(false);
      var changed = ok !== lanCache.ok;
      lanCache = { at: Date.now(), ok: ok };
      if (changed) emit();
      resolve(ok);
    }

    var timer = setTimeout(function () { done(false); }, LAN_TIMEOUT);
    try {
      wx.request({
        url: base + '/ping',
        method: 'GET',
        timeout: LAN_TIMEOUT,
        success: function (res) {
          clearTimeout(timer);
          done(!!(res && res.statusCode === 200 && res.data && res.data.ok));
        },
        fail: function () { clearTimeout(timer); done(false); }
      });
    } catch (e) {
      clearTimeout(timer);
      done(false);
    }
  });
}

// 带缓存的探测；force=true 时强制重探
function pick(force) {
  var base = lanBase();
  if (!base) return Promise.resolve('cloud');
  if (!force && Date.now() - lanCache.at < LAN_TTL) {
    return Promise.resolve(currentMode());
  }
  return probeLan().then(function (ok) { return ok ? 'lan' : 'cloud'; });
}

// ---- 本地请求 ----
function lanRequest(path, method, data) {
  var base = lanBase();
  return new Promise(function (resolve, reject) {
    wx.request({
      url: base + path,
      method: method || 'GET',
      data: data || {},
      timeout: 60000,
      header: {
        'Content-Type': 'application/json',
        'X-KC-Token': getLanToken()
      },
      success: function (res) {
        var d = res && res.data;
        if (res.statusCode === 200 && d) resolve(d);
        else reject(new Error((d && d.error) || ('本地请求失败 ' + res.statusCode)));
      },
      fail: function (e) { reject(new Error('本地连接断开')); }
    });
  });
}


// ---- 持续探测 ----
// 只靠「用户展开卡片的瞬间探一次」会漏掉两种情况：
//   1. 展开时没连上，后来连上了，用户选不了局域网
//   2. 已经进入终端了，WiFi 断了，界面还以为是直连
// 所以后台按固定间隔探一次，状态变化通过 onChange 广播。
var watchTimer = null;
var WATCH_MS = 5000;

function lanOk() { return !!lanCache.ok; }

function startLanWatch(intervalMs) {
  if (watchTimer) return;
  var ms = intervalMs || WATCH_MS;
  function tick() {
    if (!lanBase()) return;               // 没配地址就不用探
    probeLan().then(function () {}).catch(function () {});
  }
  tick();
  watchTimer = setInterval(tick, ms);
}

function stopLanWatch() {
  if (watchTimer) { clearInterval(watchTimer); watchTimer = null; }
}

// ---- 自动发现 ----
// 电脑在心跳里上报了局域网 IP，手机逐个试连，
// 通了就自动配上，用户不用手输地址和令牌。
var PROBE_TIMEOUT = 900;

function probeOne(ip, port, token) {
  return new Promise(function (resolve) {
    var settled = false;
    var done = function (ok) { if (!settled) { settled = true; resolve(ok); } };
    var timer = setTimeout(function () { done(false); }, PROBE_TIMEOUT);
    try {
      wx.request({
        url: 'http://' + ip + ':' + port + '/ping',
        method: 'GET',
        timeout: PROBE_TIMEOUT,
        success: function (res) {
          clearTimeout(timer);
          done(!!(res && res.statusCode === 200 && res.data && res.data.ok));
        },
        fail: function () { clearTimeout(timer); done(false); }
      });
    } catch (e) { clearTimeout(timer); done(false); }
  });
}

// devices: 云端返回的设备列表（含 lanIp / lanPort / deviceCode）
// 返回 Promise<string>：配上的地址，没配上返回 ''
function autoDiscover(devices) {
  var generation = lanGeneration;
  var cands = [];
  for (var i = 0; i < (devices || []).length; i++) {
    var d = devices[i];
    if (!d.lanIp || !d.lanPort) continue;
    // 已经配过同一个地址就跳过重复探测
    cands.push({ ip: d.lanIp, port: d.lanPort, token: d.deviceCode });
  }
  if (!cands.length) return Promise.resolve('');

  // 已经配好的地址直接复用，不用再试
  var cur = lanBase();
  for (var j = 0; j < cands.length; j++) {
    if (cur && cur.indexOf(cands[j].ip + ':' + cands[j].port) >= 0 && lanCache.ok) {
      return Promise.resolve(cur);
    }
  }

  // 串行试，第一个通的就用它
  var k = 0;
  function next() {
    if (k >= cands.length) return Promise.resolve('');
    var c = cands[k++];
    return probeOne(c.ip, c.port, c.token).then(function (ok) {
      if (generation !== lanGeneration) return '';
      if (!ok) return next();
      setLanHost(c.ip + ':' + c.port);
      setLanToken(c.token);
      lanCache = { at: Date.now(), ok: true };
      emit();
      return 'http://' + c.ip + ':' + c.port;
    });
  }
  return next();
}
module.exports = {
  getLanHost: getLanHost,
  setLanHost: setLanHost,
  getLanToken: getLanToken,
  setLanToken: setLanToken,
  lanBase: lanBase,
  probeLan: probeLan,
  pick: pick,
  currentMode: currentMode,
  modeLabel: modeLabel,
  onChange: onChange,
  lanRequest: lanRequest,
  autoDiscover: autoDiscover,
  lanOk: lanOk,
  startLanWatch: startLanWatch,
  stopLanWatch: stopLanWatch
};
