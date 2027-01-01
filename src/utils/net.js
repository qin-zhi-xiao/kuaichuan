// 快传 · 局域网通道
// 所有请求都发到电脑上的 kuaichuan.exe：先探测能否连上，再带配对码读写。

var KEYS = { lanHost: 'kc_lan_host', lanToken: 'kc_lan_token', lastMode: 'kc_last_mode' };

var LAN_TTL = 3000; // 探测结果缓存 3 秒
var lanCache = { at: 0, ok: false };
var lanGeneration = 0;
var checking = null;
var listeners = [];

function getLanHost() { return wx.getStorageSync(KEYS.lanHost) || ''; }
function setLanHost(h) {
  lanGeneration++;
  wx.setStorageSync(KEYS.lanHost, h || '');
  lanCache = { at: 0, ok: false };
}
function getLanToken() {
  // 读取表单和刷新页面都不应修改已保存的配对信息。
  return wx.getStorageSync('kc_device_code') || wx.getStorageSync(KEYS.lanToken) || '';
}
function setLanToken(t) {
  lanGeneration++;
  wx.setStorageSync(KEYS.lanToken, t || '');
  lanCache = { at: 0, ok: false };
}

function lanBase() {
  var h = getLanHost();
  if (!h) return '';
  if (h.indexOf('http') === 0) return h.replace(/\/+$/, '');
  return 'http://' + h.replace(/\/+$/, '');
}

// ---- 当前状态 ----
function currentMode() {
  return lanOk() ? 'lan' : '';
}
function modeLabel() {
  return lanOk() ? '局域网直连' : '未连接';
}
function onChange(fn) {
  if (typeof fn === 'function') listeners.push(fn);
  return function () {
    var i = listeners.indexOf(fn);
    if (i >= 0) listeners.splice(i, 1);
  };
}
function emit() {
  for (var i = 0; i < listeners.length; i++) {
    try { listeners[i](currentMode()); } catch (e) {}
  }
}

function cacheLan(ok) {
  var changed = ok !== lanCache.ok;
  lanCache = { at: Date.now(), ok: ok, host: getLanHost(), token: getLanToken() };
  if (changed) emit();
}

function saveVerifiedLan(device, token) {
  setLanHost(device.address);
  setLanToken(token);
  cacheLan(true);
}

// /ping 是公开接口。恢复、状态轮询和进入页面时共用一次只读授权检查。
function checkSavedLan() {
  var generation = lanGeneration;
  var host = getLanHost();
  var token = getLanToken();
  if (checking && checking.current()) return checking.result;
  function current() {
    return generation === lanGeneration && host === getLanHost() && token === getLanToken();
  }
  var request = { current: current };
  checking = request;
  request.result = verifyLan(host, token, current).then(function (device) {
    if (!current()) throw new Error('设备已切换');
    cacheLan(true);
    return device;
  }, function (err) {
    if (current()) cacheLan(false);
    throw err;
  });
  function done() { if (checking === request) checking = null; }
  request.result.then(done, done);
  return request.result;
}

function probeLan() {
  if (!getLanHost()) return Promise.resolve(false);
  return checkSavedLan().then(function () { return true; }, function () { return false; });
}

// 带缓存的探测；force=true 时强制重探。返回 'lan' 或 ''
function pick(force) {
  var base = lanBase();
  if (!base) return Promise.resolve('');
  if (!force && Date.now() - lanCache.at < LAN_TTL) {
    return Promise.resolve(currentMode());
  }
  return probeLan().then(function (ok) { return ok ? 'lan' : ''; });
}

// ---- 本地请求 ----
function lanRequest(path, method, data) {
  var base = lanBase();
  if (!base) return Promise.reject(new Error('还没连接电脑，请先填写电脑地址和配对码'));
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
      fail: function () { reject(new Error('本地连接断开')); }
    });
  });
}

// ---- 持续探测 ----
// 后台按固定间隔探一次，状态变化通过 onChange 广播。
var watchTimer = null;
var WATCH_MS = 5000;

function lanOk() {
  return lanCache.ok && lanCache.host === getLanHost() && lanCache.token === getLanToken();
}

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

function isDesktop(res) {
  return !!(res && res.statusCode === 200 && res.data && res.data.ok === true && res.data.app === 'kuaichuan');
}

// 电脑地址规范化：支持局域网 IPv4:端口、域名[:端口]（隧道）、[IPv6]:端口，
// 以及显式 http/https（隧道默认是 https）。返回 { base, address }，非法返回 null。
function parseLanAddress(host) {
  var raw = String(host || '').trim();
  if (!raw) return null;
  var scheme = '';
  var sm = /^(https?):\/\//i.exec(raw);
  if (sm) { scheme = sm[1].toLowerCase(); raw = raw.slice(sm[0].length); }
  raw = raw.replace(/\/+$/, '');
  if (!raw || /[\/?#@\s]/.test(raw)) return null;
  var hostPart, port = '';
  if (raw.charAt(0) === '[') {
    var m6 = /^\[([0-9a-fA-F:.]+)\](?::(\d{1,5}))?$/.exec(raw);
    if (!m6 || m6[1].indexOf(':') < 0) return null;
    hostPart = '[' + m6[1].toLowerCase() + ']';
    port = m6[2] || '';
  } else {
    var m = /^([^:]+)(?::(\d{1,5}))?$/.exec(raw);
    if (!m) return null;
    hostPart = m[1];
    port = m[2] || '';
    if (!/^[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?$/.test(hostPart) || hostPart.indexOf('..') >= 0) return null;
    var v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(hostPart);
    if (v4 && (+v4[1] > 255 || +v4[2] > 255 || +v4[3] > 255 || +v4[4] > 255)) return null;
  }
  if (port) {
    var p = Number(port);
    if (p < 1 || p > 65535) return null;
  }
  var hostport = hostPart + (port ? ':' + port : '');
  // 保持旧行为：http 地址存纯 host:port（lanBase 自动补 http://）；https 必须带协议保存。
  var address = scheme === 'https' ? 'https://' + hostport : hostport;
  return { base: (scheme || 'http') + '://' + hostport, address: address };
}

// A draft must not affect the saved connection. Check identity and access
// without creating a terminal or reading its contents.
function verifyLan(host, token, current) {
  var parsed = parseLanAddress(host);
  if (!parsed) {
    return Promise.reject(new Error('请填写电脑地址，例如 192.168.1.10:8765，或 https://xxx.hwtunnel.com / [IPv6]:8765'));
  }
  if (!token) return Promise.reject(new Error('请填写电脑上的设备配对码'));
  var base = parsed.base;
  var address = parsed.address;
  return probeOne(base).then(function (ok) {
    if (current && !current()) throw new Error('连接信息已更新');
    if (!ok) throw new Error('未找到快传电脑端，请检查地址和 Wi-Fi');
    return new Promise(function (resolve, reject) {
      wx.request({
        url: base + '/info', method: 'GET', timeout: 4000,
        header: { 'X-KC-Token': token },
        success: function (res) {
          if (res.statusCode === 200 && res.data && res.data.ok === true) {
            resolve({ address: address, name: res.data.host || address });
          } else if (res.statusCode === 401) {
            reject(new Error('设备配对码不正确，请核对电脑控制台上的配对码'));
          } else if (res.statusCode === 403) {
            reject(new Error('电脑端拒绝了这次连接，请检查电脑端状态'));
          } else { reject(new Error('电脑端没有响应，请稍后重试')); }
        },
        fail: function () { reject(new Error('电脑端暂时没有响应，请检查网络')); }
      });
    });
  });
}

var PROBE_TIMEOUT = 900;

function probeOne(base) {
  return new Promise(function (resolve) {
    var settled = false;
    var done = function (ok) { if (!settled) { settled = true; resolve(ok); } };
    var timer = setTimeout(function () { done(false); }, PROBE_TIMEOUT);
    try {
      wx.request({
        url: base + '/ping',
        method: 'GET',
        timeout: PROBE_TIMEOUT,
        success: function (res) {
          clearTimeout(timer);
          done(isDesktop(res));
        },
        fail: function () { clearTimeout(timer); done(false); }
      });
    } catch (e) { clearTimeout(timer); done(false); }
  });
}

module.exports = {
  getLanHost: getLanHost,
  setLanHost: setLanHost,
  getLanToken: getLanToken,
  setLanToken: setLanToken,
  lanBase: lanBase,
  parseLanAddress: parseLanAddress,
  probeLan: probeLan,
  checkSavedLan: checkSavedLan,
  verifyLan: verifyLan,
  saveVerifiedLan: saveVerifiedLan,
  pick: pick,
  currentMode: currentMode,
  modeLabel: modeLabel,
  onChange: onChange,
  lanRequest: lanRequest,
  lanOk: lanOk,
  startLanWatch: startLanWatch,
  stopLanWatch: stopLanWatch
};
