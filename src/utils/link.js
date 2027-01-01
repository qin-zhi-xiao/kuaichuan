// 快传 · 统一链路判定（仅局域网直连）
// 所有页面共用 check()：真探一次电脑端 /info，通就是在线，不通就是离线。
// 判定的是「此刻能不能连到那台电脑」，不是「配置里有没有地址」。

var net = require('./net.js');
var relay = require('./relay.js');

// 一次判定 4 秒内复用，避免进个页面连打两次 ping + info
var TTL = 4000;
var cache = null;
var latestCheck = 0;

// 绑定过的设备名字：离线时界面能显示「这台电脑 · 离线」而不是含糊的「未连接」。
var NAME_KEY = 'kc_bound_name';

function rememberName(name) {
  if (!name) return;
  try { wx.setStorageSync(NAME_KEY, String(name)); } catch (e) {}
}

function savedName() {
  try { return wx.getStorageSync(NAME_KEY) || ''; } catch (e) { return ''; }
}

// 本地有没有「曾经配对成功过」的痕迹：配对成功标记 / 手填过局域网地址
function localBound(code) {
  try {
    var cur = relay.getDeviceCode() || '';
    if (code && String(code) !== String(cur)) return false;
    if (!cur && !net.getLanHost()) return false;
    if (wx.getStorageSync('kc_setup_done') === true) return true;
    return !!net.getLanHost();
  } catch (e) { return false; }
}

// 本地能否秒判「绑定过」：只看存储，不发任何网络请求。
function localState() {
  var code = '';
  try { code = relay.getDeviceCode() || ''; } catch (e) {}
  var b = localBound(code);
  return { bound: b, code: code, name: b ? (savedName() || net.getLanHost() || '') : '' };
}

// 本地设备列表：只有当前配置的那台电脑；在线状态取最近一次探测缓存。
function localDevices() {
  var st = localState();
  if (!st.bound) return [];
  return [{
    deviceCode: st.code,
    name: st.name || st.code || '这台电脑',
    online: net.lanOk(),
    pending: false
  }];
}

// 统一判定 → Promise<{ online, bound, mode:'lan'|'', name, reason }>
// force=true 时绕过缓存真探一次（进终端页、点重连时用）
function check(force) {
  var code = relay.getDeviceCode();
  var host = net.getLanHost();
  var token = net.getLanToken();
  if (!force && cache && cache.code === code && cache.host === host &&
      cache.token === token && Date.now() - cache.at < TTL) {
    return Promise.resolve(cache.value);
  }
  var checkId = ++latestCheck;
  var p = (!host || !token)
    ? Promise.resolve({
        online: false, bound: localBound(code), mode: '', name: savedName(),
        reason: '还没配置电脑地址和配对码'
      })
    : net.probeLan().then(function (ok) {
        if (ok) return { online: true, bound: true, mode: 'lan', name: host };
        var b = localBound(code);
        return {
          online: false, bound: b, mode: '',
          name: b ? (savedName() || host) : '',
          reason: b ? '连不上电脑：确认 kuaichuan.exe 正在运行，且手机和电脑在同一网络' : '还没配置电脑地址和配对码'
        };
      });
  return p.then(function (st) {
    if (code !== relay.getDeviceCode() || host !== net.getLanHost() || token !== net.getLanToken()) {
      return { online: false, bound: false, mode: '', name: '', reason: '连接信息已更新，请刷新' };
    }
    if (checkId === latestCheck) {
      cache = { at: Date.now(), code: code, host: host, token: token, value: st };
    }
    return st;
  });
}

// 同步：当前走哪条路（给标签文案用，不发网络请求）
function preferred() {
  return net.getLanHost() && net.lanOk() ? 'lan' : '';
}

function invalidate() { cache = null; }

// 局域网状态变了（后台 5 秒探活）就作废缓存，免得界面抱着旧结论不放
try { net.onChange(function () { invalidate(); }); } catch (e) {}

module.exports = {
  check: check,
  preferred: preferred,
  invalidate: invalidate,
  rememberName: rememberName,
  savedName: savedName,
  localBound: localBound,
  localState: localState,
  localDevices: localDevices
};
