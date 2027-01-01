// 快传 · 数据层（局域网直连）
// 手机小程序 ←→ 电脑上的 kuaichuan.exe HTTP 服务，不再经过云端。

var KEYS = { mock: 'kc_mock', deviceCode: 'kc_device_code', history: 'kc_history' };
var STATUS_TEXT = { pending: '排队中', running: '执行中', done: '完成', error: '失败', timeout: '超时' };

function isMock() {
  var v = wx.getStorageSync(KEYS.mock);
  return v === '' || v === undefined ? false : !!v;
}
function setMock(v) { wx.setStorageSync(KEYS.mock, !!v); }

function getDeviceCode() { return wx.getStorageSync(KEYS.deviceCode) || ''; }
function setDeviceCode(c) { wx.setStorageSync(KEYS.deviceCode, c || ''); }

function lan(method, path, data) {
  var net = require('./net.js');
  if (!net.getLanHost()) return Promise.reject(new Error('还没连接电脑，请先填写电脑地址和配对码'));
  return net.lanRequest(path, method, data);
}

// 配置读写：白名单文件与各家智能体的原生设置
function configRequest(action, data) {
  var get = action === 'configs' || action === 'agent_profiles';
  return lan(get ? 'GET' : 'POST', '/' + action, data || {});
}

// 切换终端环境（记录选择并重建当前 sid 的会话）
function termSetShell(shell, sid) {
  return lan('POST', '/shell', { shell: shell, sid: sid || 'main' });
}

function termRestart(sid) {
  return lan('POST', '/session_restart', { sid: sid || 'main' });
}

// 智能体单次问答：局域网一次请求直接拿答案，没有轮询
function agentAsk(agent, exe, text) {
  return lan('POST', '/agent', { exe: exe, agent: agent, text: text }).then(function (r) {
    if (!r || !r.ok) throw new Error((r && r.error) || '本地执行失败');
    return { ok: true, mode: 'lan', reply: (r.reply || '').trim() || '（没有输出）' };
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

// 发一条命令（同步等待本地 /exec 返回）
function run(cmd, confirmCode, sid) {
  var id = 'c' + Date.now().toString(36) + Math.floor(Math.random() * 1000);
  var s = String(sid || 'main');
  var rec = {
    id: id, kind: 'shell', sid: s, payload: cmd, status: 'pending', createdAt: Date.now(),
    stdout: '', stderr: ''
  };
  saveRecord(rec);
  if (isMock() || !getDeviceCode()) {
    updateRecord(id, { mock: true });
    runMock(rec);
    return Promise.resolve(rec);
  }
  updateRecord(id, { status: 'running' });
  return lan('POST', '/exec', { cmd: cmd, sid: s }).then(function (r) {
    updateRecord(id, {
      status: r.exitCode ? 'error' : 'done',
      stdout: r.stdout || '',
      stderr: r.stderr || '',
      exitCode: r.exitCode
    });
    return getRecord(id);
  }).catch(function (err) {
    updateRecord(id, { status: 'error', stderr: (err && err.message) || '本地请求失败' });
    return getRecord(id);
  });
}

module.exports = {
  STATUS_TEXT: STATUS_TEXT,
  isMock: isMock,
  setMock: setMock,
  getDeviceCode: getDeviceCode,
  setDeviceCode: setDeviceCode,
  configRequest: configRequest,
  termSetShell: termSetShell,
  termRestart: termRestart,
  agentAsk: agentAsk,
  run: run,
  getHistory: getHistory,
  getRecord: getRecord,
  clearHistory: clearHistory
};
