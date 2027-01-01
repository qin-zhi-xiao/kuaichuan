// 快传 · 统一链路判定（单一事实来源）
//
// 以前的「在线」有五套写法，互不相认：
//   首页   → 云端 devices 列表里命中就算在线，甚至点一下卡片直接写 online:true
//   shell  → 探 /ping 或查云端列表
//   agent  → 请求 /agents 或查云端列表（还把第一台别的电脑当自己那台）
//   terminal → 只看本地有没有局域网地址；连不上就直接判死刑，不回退云端
//   登录态 → 和以上都无关
// 结果就是首页说「已连上」，进终端说「未连接」。
//
// 现在所有页面共用 check()：局域网核验访问权限，云端查设备心跳。
// 判定的是「此刻能不能连到那台电脑」，不是「配置里有没有地址」。
//
// 局域网失败后再往云端回退，由各页面按 check() 的 mode 执行 ——
// 这条兜底以前只有 relay.run() 有，终端页漏了，本次补上。

var net = require('./net.js');
var relay = require('./relay.js');

// 电脑端心跳：省额度模式 30 秒，gw_fast 模式 12 秒。超过 75 秒没心跳就算电脑不在。
// （以前心跳 60 秒、过期 2 分钟，电脑退出后手机最多要等两分钟才掉线。）
var STALE_MS = 75 * 1000;
// 一次判定 4 秒内复用，避免进个页面连打两次 ping + 两次 devices
var TTL = 4000;
var cache = null;
var latestCheck = 0;

function num(v) {
  if (v && typeof v === 'object') {
    if (v.$numberLong !== undefined) return Number(v.$numberLong) || 0;
    if (v.$numberInt !== undefined) return Number(v.$numberInt) || 0;
  }
  return Number(v) || 0;
}

function fresh(d) {
  if (!d) return false;
  var seen = num(d.lastSeen);
  // 没有心跳时间 ≠ 在线：设备记录还在但没上报过心跳（或已主动下线清 0），
  // 不能沿用老「列表命中即在线」的兜底，否则会永远显示已连接。
  if (!seen) return false;
  return Date.now() - seen < STALE_MS;
}

function findDevice(list, code) {
  code = String(code || '');
  if (!code) return null;
  var all = list || [];
  for (var i = 0; i < all.length; i++) {
    if (all[i].deviceCode === code) return all[i];
  }
  return null;
}

// 绑定过的设备名字：离线时云端列表里可能拿不到，先从本地记一份，
// 这样界面能显示「这台电脑 · 离线」而不是含糊的「未连接」。
var NAME_KEY = 'kc_bound_name';

function rememberName(name) {
  if (!name) return;
  try { wx.setStorageSync(NAME_KEY, String(name)); } catch (e) {}
}

function savedName() {
  try { return wx.getStorageSync(NAME_KEY) || ''; } catch (e) { return ''; }
}

// 本地能否秒判「绑定过」：只看存储，不发任何网络请求。
// 页面首屏先拿它渲染「名字 · 离线」，再等云端结果校正，不用干等电脑检测。
function localState() {
  var code = '';
  try { code = relay.getDeviceCode() || ''; } catch (e) {}
  var b = localBound(code);
  return { bound: b, code: code, name: b ? (savedName() || '') : '' };
}

// 本地缓存的设备列表（上次云端 listDevices 的结果）+ 本地绑定痕迹。
// 每台设备的 online 按心跳时间当场重算（fresh），返回给页面直接 wx:for 渲染。
function localDevices() {
  var raw = [];
  try { raw = (relay.cachedList && relay.cachedList()) || []; } catch (e) {}
  var out = [];
  var seen = {};
  for (var i = 0; i < raw.length; i++) {
    var d = raw[i] || {};
    if (!d.deviceCode || seen[d.deviceCode]) continue;
    seen[d.deviceCode] = 1;
    var c = {};
    for (var k in d) c[k] = d[k];
    c.online = fresh(d);
    out.push(c);
  }
  var st = localState();
  if (st.bound && st.code && !seen[st.code]) {
    // 缓存里还没有这台（换过手机/刚绑定）：先摆一张占位卡，状态「检测中…」
    out.unshift({
      deviceCode: st.code,
      name: st.name || st.code,
      lastSeen: 0,
      online: false,
      pending: true
    });
  }
  return out;
}

// 本地有没有「曾经配对成功过」的痕迹：配对成功标记 / 手填过局域网地址
function localBound(code) {
  try {
    if (!code) return false;
    if (String(code) !== String(relay.getDeviceCode() || '')) return false;
    if (wx.getStorageSync('kc_setup_done') === true) return true;
    return !!net.getLanHost();
  } catch (e) { return false; }
}

// 云端这条路：必须同时有会话令牌 + 设备在列表里 + 心跳新鲜。
// 光有令牌或光有记录都不算在线 —— 那正是「假装连着」的来源。
// 已绑定但心跳过期/不在列表里：这不是「没连过」，返回 bound:true 让界面显示离线。
// preList：调用方刚拉过的设备列表，复用它能省掉一次重复 HTTPS。
function cloudCheck(code, preList) {
  var c = code || relay.getDeviceCode();
  var session = relay.cloudToken();
  if (!session) {
    if (localBound(c)) {
      return Promise.resolve({
        online: false, bound: true, mode: '', name: savedName(),
        reason: '已绑定的电脑当前离线，确认 kuaichuan.exe 还在运行'
      });
    }
    return Promise.resolve({ online: false, bound: false, mode: '', name: '', reason: '还没用配对码接入云端' });
  }
  var listP = Array.isArray(preList) ? Promise.resolve(preList) : relay.listDevices();
  return listP.then(function (list) {
    if (session !== relay.cloudToken() || c !== relay.getDeviceCode() ||
        wx.getStorageSync('kc_lan_only') === true) {
      return {online:false, bound:false, mode:'', name:'', reason:'连接信息已更新，请刷新'};
    }
    var d = findDevice(list, c);
    if (d && d.mine === false) d = null;
    if (d && fresh(d)) {
      var nm = d.name || d.deviceCode;
      rememberName(nm);
      return { online: true, bound: true, mode: 'cloud', name: nm, device: d };
    }
    if (d) {
      var n2 = d.name || d.deviceCode;
      rememberName(n2);
      return {
        online: false, bound: true, mode: '', name: n2, deviceCode: d.deviceCode, device: d,
        reason: '电脑离线：心跳已过期，确认 kuaichuan.exe 还在运行'
      };
    }
    if (localBound(c)) {
      return {
        online: false, bound: true, mode: '', name: savedName(),
        reason: '已绑定的电脑当前离线，确认 kuaichuan.exe 还在运行'
      };
    }
    return {
      online: false, bound: false, mode: '', name: '',
      reason: '暂时查不到设备，请刷新绑定状态'
    };
  }).catch(function (e) {
    var b = localBound(c);
    return {
      online: false, bound: b, mode: '', name: b ? savedName() : '',
      reason: '云端连不上：' + ((e && e.message) || e)
    };
  });
}

// 统一判定 → Promise<{ online, mode:'lan'|'cloud'|'', name, reason, device }>
// force=true 时绕过缓存真探一次（进终端页、点重连时用）
// preList：已经拉过的设备列表（loadDevices 里传进来，免掉二次 devices 请求）
function check(force, preList) {
  var code = relay.getDeviceCode();
  var host = net.getLanHost();
  var session = relay.cloudToken();
  var lanOnly = wx.getStorageSync('kc_lan_only') === true;
  if (!force && !preList && cache && cache.code === code && cache.host === host &&
      cache.session === session && cache.lanOnly === lanOnly && Date.now() - cache.at < TTL) {
    return Promise.resolve(cache.value);
  }
  var checkId = ++latestCheck;
  // 局域网校验和云端查心跳互不依赖：并行跑，局域网通了就用局域网。
  // 以前先等局域网探完超时才查云端，电脑关着时白白多等一截。
  var lanP = host ? net.probeLan() : Promise.resolve(false);
  var cloudP = lanOnly
    ? Promise.resolve({online:false, bound:localBound(code), mode:'', name:savedName(), reason:'局域网暂时不可用'})
    : cloudCheck(code, preList);
  var p = lanP.then(function (ok) {
    if (ok) return { online: true, bound: true, mode: 'lan', name: host };
    return cloudP;
  });
  return p.then(function (st) {
    if (code !== relay.getDeviceCode() || session !== relay.cloudToken() || host !== net.getLanHost() ||
        lanOnly !== (wx.getStorageSync('kc_lan_only') === true)) {
      return {online:false, bound:false, mode:'', name:'', reason:'连接信息已更新，请刷新'};
    }
    if (checkId === latestCheck) {
      cache = { at: Date.now(), code:code, host:host, session:session, lanOnly:lanOnly, value: st };
    }
    return st;
  });
}

// 同步：当前偏向哪条路（给标签文案用，不发网络请求）
function preferred() {
  if (net.getLanHost() && net.lanOk()) return 'lan';
  if (relay.cloudToken()) return 'cloud';
  return '';
}

function invalidate() { cache = null; }

// 局域网状态变了（后台 5 秒探活）就作废缓存，免得界面抱着旧结论不放
try { net.onChange(function () { invalidate(); }); } catch (e) {}

module.exports = {
  check: check,
  preferred: preferred,
  invalidate: invalidate,
  findDevice: findDevice,
  fresh: fresh,
  rememberName: rememberName,
  savedName: savedName,
  localBound: localBound,
  localState: localState,
  localDevices: localDevices
};
