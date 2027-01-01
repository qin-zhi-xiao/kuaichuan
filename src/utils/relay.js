// 快传 · 数据层 v0.4（云开发中转）
// 手机小程序 ←→ 云数据库 commands 集合 ←→ 电脑端 exe 轮询
// 连不上云开发时自动退回模拟模式，保证界面可演示

var KEYS = { mock: 'kc_mock', deviceCode: 'kc_device_code', history: 'kc_history' };
var COLL_CMD = 'commands';
var COLL_DEV = 'devices';
var STATUS_TEXT = { pending: '排队中', running: '执行中', done: '完成', error: '失败', timeout: '超时' };

function isMock() {
  var v = wx.getStorageSync(KEYS.mock);
  return v === '' || v === undefined ? false : !!v;
}
function setMock(v) { wx.setStorageSync(KEYS.mock, !!v); }

function getDeviceCode() { return wx.getStorageSync(KEYS.deviceCode) || ''; }
function setDeviceCode(c) { wx.setStorageSync(KEYS.deviceCode, c || ''); }

var FN = 'kuaichuan-fn';

// 云托管服务名。填了就走 wx.cloud.callContainer（云托管容器），留空则仍走云函数。
// 容器地址在云托管控制台 → 服务 → 默认域名；服务名要和部署时的服务名一致。
var CONTAINER = '';
// 与 app.js 的 ENV_ID 保持一致（这里不 require app.js，避免 App() 重复执行）
var ENV_ID = 'eval-lifecycle-d7gf433u22f6c2405';

// ---- 云端中继直连（云托管容器公网域名）----
// 教育版 appid 绑不到那个腾讯云环境，callContainer 走不通；这里用普通 HTTPS 直连，
// 鉴权靠「配对码认领」换来的会话令牌，完全不依赖登录态和云函数。
var CLOUD_BASE = 'https://relay-356645-10-1544826374.sh.run.tcloudbase.com';
var K_CLOUD = 'kc_cloud_token';

function cloudToken() {
  try { return wx.getStorageSync(K_CLOUD) || ''; } catch (e) { return ''; }
}
function setCloudToken(t) {
  try { wx.setStorageSync(K_CLOUD, t || ''); } catch (e) {}
}

function cloudHttp(action, payload) {
  var data = { action: action };
  for (var k in (payload || {})) data[k] = payload[k];
  var header = { 'Content-Type': 'application/json' };
  var t = cloudToken();
  if (t) header['x-kc-token'] = t;
  return new Promise(function (resolve, reject) {
    wx.request({
      url: CLOUD_BASE + '/',
      method: 'POST',
      header: header,
      data: data,
      timeout: 30000,
      success: function (res) {
        var r = (res && res.data) || {};
        if (r && r.ok) return resolve(r);
        var e = new Error((r && r.error) || ('云端返回失败 ' + ((res && res.statusCode) || '')));
        e.code = (r && r.error) || '';
        reject(e);
      },
      fail: function (e) { reject(new Error((e && e.errMsg) || '请求云端失败')); }
    });
  });
}

// 配对码认领：成功后把会话令牌存下来，后续所有云端调用自动带上
// nick：认领人自称（微信昵称）。只用于电脑端「已绑定：xxx」的展示，
// 不参与归属判定，所以留空也不影响能不能控机。
function cloudClaim(code, confirmCode, nick) {
  var c = String(code || '').trim();
  if (!c) return Promise.reject(new Error('先填电脑上显示的配对码'));
  var session = cloudToken();
  var previous = getDeviceCode();
  var account = wx.getStorageSync('kc_token');
  return cloudHttp('claim', { code: c, confirmCode: confirmCode || '', nick: nick || selfNick() }).then(function (r) {
    if (cloudToken() !== session || previous !== getDeviceCode() || account !== wx.getStorageSync('kc_token')) {
      throw new Error('登录或设备已切换，请刷新设备列表');
    }
    if (!r || typeof r.token !== 'string' || !r.token.trim()) throw new Error('未收到绑定凭据，请刷新设备列表');
    setCloudToken(r.token);
    if (cloudToken() !== r.token) throw new Error('绑定已确认，但本机未能保存凭据，请检查微信存储空间');
    clearListCache();
    return r;
  });
}

// 登录了才报名字；没登录就报空，让云端走「配对码接入」那种说法
function selfNick() {
  try {
    var u = require('./user.js');
    if (!u.isLoggedIn()) return '';
    var n = u.displayName();
    // displayName() 对匿名/未登录会回占位词，这些不能当昵称传上去
    if (!n || n === '未登录' || n === '匿名用户') return '';
    return n;
  } catch (e) { return ''; }
}

function cloudForget() { setCloudToken(''); }

// 云托管直连（不经过云函数，也没有 3 秒超时和按次计费）
function callContainer(action, payload) {
  if (!wx.cloud || !wx.cloud.callContainer) {
    return Promise.reject(new Error('当前基础库不支持 wx.cloud.callContainer'));
  }
  var data = { action: action };
  for (var k in (payload || {})) data[k] = payload[k];
  return new Promise(function (resolve, reject) {
    wx.cloud.callContainer({
      config: { env: ENV_ID },
      path: '/',
      method: 'POST',
      header: { 'X-WX-SERVICE': CONTAINER, 'Content-Type': 'application/json' },
      data: data,
      success: function (res) {
        var r = (res && res.data) || {};
        if (r.ok) return resolve(r);
        var e = new Error(r.error || '云托管返回失败');
        e.code = r.error || '';
        reject(e);
      },
      fail: function (e) { reject(new Error((e && e.errMsg) || 'callContainer 失败')); }
    });
  });
}

// 统一走云端中继，不直接碰数据库
function call(action, payload) {
  if (CONTAINER) return callContainer(action, payload);
  // 有云端会话令牌就走中继直连（不经过云函数，也不需要登录态）
  if (CLOUD_BASE && cloudToken()) return cloudHttp(action, payload);
  if (!wx.cloud || !wx.cloud.callFunction) {
    // 没有云函数能力时，只要配了中继域名就直连（跨账号副本、教育版别的 appid 都走这条）
    if (CLOUD_BASE) return cloudHttp(action, payload);
    return Promise.reject(new Error('当前环境没有 wx.cloud.callFunction'));
  }
  var data = { action: action };
  // 带上登录 token，云端据此解析 uid（设备归属按 uid，不按 openid）
  try { data.token = wx.getStorageSync('kc_token') || ''; } catch (e) {}
  for (var k in (payload || {})) data[k] = payload[k];

  function once() {
    return wx.cloud.callFunction({ name: FN, data: data }).then(function (res) {
      var r = (res && res.result) || {};
      if (!r.ok) {
        var e = new Error(r.error || '云函数返回失败');
        e.code = r.error || '';
        throw e;
      }
      return r;
    });
  }

  return once().catch(function (err) {
    // token 失效（换设备、过期、当初没存下来）时自动重登一次再重试。
    // 这里不引 user.js 避免循环依赖，直接调 auth —— auth 是幂等的。
    var msg = (err && err.message) || '';
    if (msg.indexOf('登录') < 0) throw err;
    return wx.cloud.callFunction({ name: FN, data: { action: 'auth' } }).then(function (res) {
      var r = (res && res.result) || {};
      if (!r || !r.ok || !r.token) throw err;
      wx.setStorageSync('kc_token', r.token);
      if (r.user) wx.setStorageSync('kc_user', r.user);
      // 拿到新 token，把请求头换掉再来一遍
      data.token = r.token;
      return once();
    });
  }).catch(function (err) {
    // 云函数这条线彻底不通（别的 appid 用不了这个云环境、环境欠费、函数没部署）
    // 时，改走中继域名直连：只要手机端已经用配对码认领拿到会话令牌，就照样能控机。
    if (!CLOUD_BASE || !cloudToken()) throw err;
    return cloudHttp(action, payload).catch(function () { throw err; });
  });
}

// ---- 设备列表（电脑端 exe 心跳写进来的）----
// 没有 token 时云函数解析不出 uid，会把列表过滤成空数组，看起来就像
// 「这台电脑不属于你」—— 现象是账号页 0 台、解绑按钮也不出现。
// 所以先确保有 token 再问列表。
function ensureToken() {
  var t = '';
  try { t = wx.getStorageSync('kc_token') || ''; } catch (e) {}
  if (t) return Promise.resolve(t);
  return wx.cloud.callFunction({ name: FN, data: { action: 'auth' } }).then(function (res) {
    var r = (res && res.result) || {};
    if (r && r.ok && r.token) {
      try {
        wx.setStorageSync('kc_token', r.token);
        if (r.user) wx.setStorageSync('kc_user', r.user);
      } catch (e) {}
      return r.token;
    }
    return '';
  }).catch(function () { return ''; });
}

// ---- 设备列表的内存去重 + 本地缓存 ----
// 首页 onLoad 的 loadLan→syncOnline 与 onShow 的 refresh 会几乎同时要设备列表；
// 以前各打一趟 HTTPS。现在同一时刻只发一个请求，两处共享结果。
// 成功结果落一份到本地（kc_devices_cache），下次打开先用它秒出设备卡，再后台校正。
var LIST_CACHE_KEY = 'kc_devices_cache';
var _listInflight = null;

function saveListCache(list) {
  try {
    var slim = [];
    var all = list || [];
    for (var i = 0; i < all.length && i < 20; i++) {
      var d = all[i] || {};
      slim.push({
        deviceCode: d.deviceCode || '',
        name: d.name || '',
        alias: d.alias || '',
        lastSeen: d.lastSeen || 0,
        lanIp: d.lanIp || '',
        lanPort: d.lanPort || 0
      });
    }
    wx.setStorageSync(LIST_CACHE_KEY, { at: Date.now(), list: slim });
  } catch (e) {}
}

function cachedList() {
  try {
    var c = wx.getStorageSync(LIST_CACHE_KEY);
    if (c && Array.isArray(c.list)) return c.list;
  } catch (e) {}
  return [];
}

function clearListCache() {
  _listInflight = null;
  try { wx.removeStorageSync(LIST_CACHE_KEY); } catch (e) {}
  try { wx.removeStorageSync('kc_bound_name'); } catch (e) {}
}

function listDevices() {
  var session = cloudToken();
  var code = getDeviceCode();
  if (_listInflight && _listInflight.session === session && _listInflight.code === code) {
    return _listInflight.result;
  }
  var request = { session: session, code: code };
  function checkCurrent() {
    if (_listInflight !== request || cloudToken() !== session || getDeviceCode() !== code) {
      throw new Error('设备已切换，忽略上次刷新结果');
    }
  }
  // Never turn a timeout, expired session or malformed response into "no devices".
  var ready = CLOUD_BASE && cloudToken() ? Promise.resolve() : Promise.resolve().then(ensureToken);
  _listInflight = request;
  request.result = ready.then(function () {
    checkCurrent();
    return call('devices', {});
  }).then(function (r) {
    checkCurrent();
    if (!r || r.ok !== true || !Array.isArray(r.list)) throw new Error('设备列表暂不可用');
    // 空列表多半是「还没归属/暂时不可用」，别拿它覆盖本地缓存
    var list = r.list.filter(function (d) { return d && d.deviceCode && d.mine !== false; });
    if (list.length) saveListCache(list);
    return list;
  });
  function finished() { if (_listInflight === request) _listInflight = null; }
  request.result.then(finished, finished);
  return request.result;
}

function bindingStatus(code) {
  if (!code || !cloudToken()) return Promise.resolve('unknown');
  return cloudHttp('binding_status', { deviceCode: code }).then(function (r) {
    return r.state === 'revoked' || r.state === 'bound' ? r.state : 'unknown';
  });
}

// A delayed response for a previous pairing must not erase a new one.
function forgetReleased(code, token) {
  if (!code || getDeviceCode() !== code || cloudToken() !== token) return false;
  require('./work.js').detach(code);
  var net = require('./net.js');
  wx.removeStorageSync(KEYS.deviceCode);
  wx.removeStorageSync('kc_setup_done');
  clearListCache();
  net.setLanHost('');
  net.setLanToken('');
  cloudForget();
  require('./link.js').invalidate();
  return true;
}

// 拿「等待认领」的电脑：云端只把它下发给已登录账号，且带 confirmCode。
// 手机据此自动完成认领，用户不用自己去电脑前抄确认码。
function unclaimedDevices() {
  return call('devices', {}).then(function (r) {
    var all = r.list || [];
    return all.filter(function (d) { return !d.owner && d.confirmCode; });
  }).catch(function () {
    return [];
  });
}

// ---- 本地历史缓存 ----
function getHistory() {
  var h = wx.getStorageSync(KEYS.history);
  return Array.isArray(h) ? h : [];
}
function saveRecord(rec) {
  var h = getHistory();
  h.unshift(rec);
  wx.setStorageSync(KEYS.history, h.slice(0, 50));
  return rec;
}
function updateRecord(id, patch) {
  var h = getHistory();
  for (var i = 0; i < h.length; i++) {
    if (h[i].id === id) { for (var k in patch) h[i][k] = patch[k]; break; }
  }
  wx.setStorageSync(KEYS.history, h);
}
function getRecord(id) {
  var h = getHistory();
  for (var i = 0; i < h.length; i++) if (h[i].id === id) return h[i];
  return null;
}
function clearHistory() { wx.setStorageSync(KEYS.history, []); }

// ---- 模拟电脑 ----
function mockStdout(cmd) {
  var c = String(cmd || '').trim(), low = c.toLowerCase();
  if (low === 'whoami') return 'fulushou-pc\\qingpei';
  if (low === 'ls' || low === 'dir') return 'Desktop\nDocuments\nDownloads\nprojects';
  if (low.indexOf('echo ') === 0) return c.slice(5);
  return '[模拟] 已在 "' + c + '" 上执行（没连上真电脑）';
}

function runMock(rec) {
  var id = rec.id;
  setTimeout(function () {
    updateRecord(id, { status: 'running' });
    setTimeout(function () {
      updateRecord(id, { status: 'done', stdout: mockStdout(rec.payload), exitCode: 0, mock: true });
    }, 800);
  }, 300);
}

// ---- 发一条命令 ----
// confirmCode 只在「设备还没归属」时用得上：首次连接要能跑通测试命令，
// 云端才允许认领。平时传空，走常规归属校验。
// sid = 电脑端那条 shell 会话的编号。不同 sid 是互相独立的 shell，
// 各自保留 cd / export 状态 —— 这就是「多个终端窗口」的真身。
function run(cmd, confirmCode, sid) {
  var id = 'c' + Date.now().toString(36) + Math.floor(Math.random() * 1000);
  var s = String(sid || 'main');
  // 电脑端认 @sid=xxx@ 前缀，这样中继报文不用改，也不用重新部署云函数
  var payload = (s === 'main' ? '' : '@sid=' + s + '@') + cmd;
  var rec = {
    id: id,
    kind: 'shell',
    sid: s,
    payload: cmd,
    status: 'pending',
    createdAt: Date.now(),
    stdout: '',
    stderr: ''
  };
  saveRecord(rec);

  var code = getDeviceCode();

  if (isMock() || !code) {
    updateRecord(id, { mock: true });
    runMock(rec);
    return Promise.resolve(rec);
  }

  updateRecord(id, { status: 'running' });

  // 局域网优先：配好地址就走 HTTP 直连电脑，一次云函数都不调。
  // 云函数有调用次数配额（教育版已经撞过 -501003 exceed request limit），
  // 而局域网这条路不花钱、还更快。只有本地连不上时才退回云端。
  var net = require('./net.js');
  var lan = '';
  try { lan = net.lanBase(); } catch (e) { lan = ''; }
  if (lan) {
    return net.lanRequest('/exec', 'POST', { cmd: cmd, sid: s }).then(function (r) {
      updateRecord(id, {
        status: r.exitCode ? 'error' : 'done',
        stdout: r.stdout || '',
        stderr: r.stderr || '',
        exitCode: r.exitCode
      });
      return getRecord(id);
    }).catch(function (err) {
      return cloudRun(id, code, payload, confirmCode, '局域网不通，转云端：' + ((err && err.message) || err));
    });
  }

  return cloudRun(id, code, payload, confirmCode, '');
}

// 云端那条老路，抽出来给 run() 兜底用
function cloudRun(id, code, payload, confirmCode, note) {
  if (note) updateRecord(id, { stderr: note });
  return call('send', {
    deviceCode: code, kind: 'shell', payload: payload,
    confirmCode: confirmCode || ''
  }).then(function (r) {
    updateRecord(id, { docId: r.id });
    return poll(id, r.id, 0);
  }).catch(function (err) {
    updateRecord(id, { status: 'error', stderr: '调用云函数失败：' + ((err && err.message) || err) });
    return getRecord(id);
  });
}

function poll(localId, docId, n) {
  if (n > 80) {
    updateRecord(localId, { status: 'timeout', stderr: '等了 20 秒没有电脑回应，检查电脑端 exe 是否在跑' });
    return Promise.resolve(getRecord(localId));
  }
  if (!docId) return Promise.resolve(getRecord(localId));
  return call('get', { id: docId }).then(function (res) {
    var r = res.doc || {};
    updateRecord(localId, {
      status: r.status || 'pending',
      stdout: r.stdout || '',
      stderr: r.stderr || '',
      exitCode: r.exitCode,
      ms: r.ms
    });
    if (r.status === 'done' || r.status === 'error' || r.status === 'timeout') return getRecord(localId);
    return new Promise(function (resolve) {
      setTimeout(function () { resolve(poll(localId, docId, n + 1)); }, 250);
    });
  }).catch(function () {
    return new Promise(function (resolve) {
      setTimeout(function () { resolve(poll(localId, docId, n + 1)); }, 250);
    });
  });
}

// 云开发自检：能建连接、能读集合就算正常，返回具体错误方便排查
function termSend(data, sid) {
  return termOperation('input', sid, { data: data });
}
function termRead(from, sid) {
  return call('term_read', { deviceCode: getDeviceCode(), sid: sid || 'main', from: from || 0 });
}
function termOperation(op, sid, extra) {
  var payload = { deviceCode: getDeviceCode(), sid: sid || 'main', op: op };
  Object.keys(extra || {}).forEach(function (k) { payload[k] = extra[k]; });
  return call('term_send', payload).then(function (r) {
    if (!r.id) throw new Error('中继未返回操作编号');
    var deadline = Date.now() + 45000;
    function wait() {
      return call('term_result', { deviceCode: getDeviceCode(), id: r.id }).then(function (state) {
        if (state.status === 'done') {
          if (state.error) throw new Error(state.error);
          return state;
        }
        if (state.status === 'missing') throw new Error('操作记录丢失，请重连后检查终端状态');
        if (Date.now() >= deadline) throw new Error('电脑尚未确认操作，请重连后检查终端状态');
        return new Promise(function (resolve) { setTimeout(resolve, 500); }).then(wait);
      });
    }
    return wait();
  });
}
function configRequest(action, data) {
  var net = require('./net.js');
  return net.pick().then(function (mode) {
    if (mode === 'lan') return net.lanRequest('/' + action, (action === 'configs' || action === 'agent_profiles') ? 'GET' : 'POST', data || {});
    if (!cloudToken()) throw new Error('请先在首页完成云端配对');
    var payload = { action: action };
    Object.keys(data || {}).forEach(function (k) { payload[k] = data[k]; });
    return cloudHttp('ping', {}).then(function (caps) {
      if (caps.configProtocol !== 1) throw new Error('请先升级云端中继以支持云端配置');
      return cloudHttp('send', {
        deviceCode: getDeviceCode(), kind: 'config', payload: JSON.stringify(payload)
      });
    }).then(function (sent) {
      if (!sent.id) throw new Error('中继未返回配置操作编号');
      var deadline = Date.now() + 45000;
      function wait() {
        return cloudHttp('get', { id: sent.id }).then(function (r) {
          var doc = r.doc || {};
          if (doc.status === 'done') return JSON.parse(doc.stdout);
          if (doc.status === 'error') throw new Error(doc.stderr || '配置操作失败');
          if (Date.now() >= deadline) throw new Error('电脑尚未确认，请重新读取配置确认结果');
          return new Promise(function (resolve) { setTimeout(resolve, 500); }).then(wait);
        });
      }
      return wait();
    });
  });
}
function termSetShell(shell, sid) {
  // 局域网优先：exe 的 POST /shell 会记下选择并丢弃当前会话，下次取屏自动用新 shell
  var net = require('./net.js');
  return net.pick().then(function (mode) {
    if (mode === 'lan') return net.lanRequest('/shell', 'POST', { shell: shell, sid: sid || 'main' });
    return termOperation('shell', sid, { shell: shell });
  });
}
function termGetShell() {
  return call('term_shell_get', { deviceCode: getDeviceCode() });
}
function termRestart(sid) {
  var net = require('./net.js');
  return net.pick().then(function (mode) {
    if (mode === 'lan') return net.lanRequest('/session_restart', 'POST', { sid: sid || 'main' });
    return termOperation('restart', sid);
  });
}
// ---- 智能体对话：局域网直连优先，不可达时回退云端 ----
// 两条路径的返回值统一成 { ok, reply } / { ok, id } 的形式，界面不用关心走哪条
function agentAsk(agent, exe, text) {
  var net = require('./net.js');
  return net.pick().then(function (mode) {
    if (mode === 'lan') {
      // 本地一次请求就拿答案，没有轮询
      return net.lanRequest('/agent', 'POST', { exe: exe, agent: agent, text: text })
        .then(function (r) {
          if (!r || !r.ok) throw new Error((r && r.error) || '本地执行失败');
          return { ok: true, mode: 'lan', reply: (r.reply || '').trim() || '（没有输出）' };
        })
        .catch(function (e) {
          // 本地刚探测通过了却请求失败，强制重探后交给云端
          return net.pick(true).then(function () {
            throw new Error(e && e.message ? e.message : '本地失败');
          });
        });
    }
    // 云端：投递 + 轮询
    return call('agent_send', { deviceCode: getDeviceCode(), agent: agent, exe: exe, text: text })
      .then(function (r) {
        if (!r || !r.ok) throw new Error((r && r.error) || '投递失败');
        return { ok: true, mode: 'cloud', id: r.id };
      });
  });
}
function agentSend(agent, exe, text, headless) {
  return call('agent_send', { deviceCode: getDeviceCode(), agent: agent, exe: exe, text: text, headless: headless ? '1' : '0' });
}
function agentResult(id) {
  return call('agent_result', { id: id });
}
function pushGrant() {
  return call('push_grant', {});
}
function pushStatus() {
  return call('push_status', {});
}
function deviceRemove(deviceCode) {
  var token = cloudToken();
  return call('device_remove', { deviceCode: deviceCode }).then(function (r) {
    if (r && r.ok === true && cloudToken() === token && !forgetReleased(deviceCode, token)) {
      require('./work.js').detach(deviceCode);
    }
    return r;
  });
}
function deviceDelete(deviceCode) {
  return call('device_delete', { deviceCode: deviceCode });
}
function deviceRename(deviceCode, name) {
  return call('device_rename', { deviceCode: deviceCode, name: name });
}
function claimDevice(deviceCode, confirmCode) {
  var code = String(deviceCode || '').trim();
  // 中继云函数只有 claim，没有 device_claim —— device_claim 是老云函数独有的 action。
  // 以前这里无脑 call('device_claim')，走中继时返回 unknown action 被上层 catch 吞掉，
  // 界面却照样写「已连接」，会话令牌也没落盘；进终端页一看没令牌就是「未连接」。
  // 现在中继模式改走 claim（会顺手把令牌存好），老云函数路径照旧保留。
  if (CLOUD_BASE) return cloudClaim(code, confirmCode || '');
  return call('device_claim', { deviceCode: code, confirmCode: confirmCode || '' });
}
function cloudProbe() {
  return new Promise(function (resolve) {
    if (!wx.cloud) {
      resolve({ ok: false, msg: '当前环境没有 wx.cloud' });
      return;
    }
    var d = null;
    try { d = wx.cloud.database(); } catch (e) {
      resolve({ ok: false, msg: 'database() 失败: ' + (e && e.message ? e.message : e) });
      return;
    }
    if (!d) { resolve({ ok: false, msg: 'database() 返回空' }); return; }
    d.collection('commands').count().then(function (r) {
      resolve({ ok: true, msg: '云开发正常，commands 共 ' + (r && r.total) + ' 条' });
    }).catch(function (e) {
      resolve({ ok: false, msg: '读 commands 失败: ' + ((e && e.errMsg) || (e && e.message) || e) });
    });
  });
}

module.exports = {
  bindingStatus: bindingStatus,
  forgetReleased: forgetReleased,
  cloudClaim: cloudClaim,
  cloudHttp: cloudHttp,
  // 漏过导出：index.js 认领后要用它拉设备列表拿局域网地址，
  // terminal.js 的云端终端读写也全靠它 —— 没导出就是「relay.call is not a function」
  call: call,
  cloudToken: cloudToken,
  cloudForget: cloudForget,
  termSend: termSend,
  termRead: termRead,
  termSetShell: termSetShell,
  termOperation: termOperation,
  configRequest: configRequest,
  termGetShell: termGetShell,
  termRestart: termRestart,
  agentAsk: agentAsk,
  claimDevice: claimDevice,
  unclaimedDevices: unclaimedDevices,
  deviceRemove: deviceRemove,
  deviceDelete: deviceDelete,
  deviceRename: deviceRename,
  pushGrant: pushGrant,
  pushStatus: pushStatus,
  agentSend: agentSend,
  agentResult: agentResult,
  cloudProbe: cloudProbe,
  STATUS_TEXT: STATUS_TEXT,
  isMock: isMock,
  setMock: setMock,
  getDeviceCode: getDeviceCode,
  setDeviceCode: setDeviceCode,
  listDevices: listDevices,
  cachedList: cachedList,
  clearListCache: clearListCache,
  run: run,
  getHistory: getHistory,
  getRecord: getRecord,
  clearHistory: clearHistory
};
