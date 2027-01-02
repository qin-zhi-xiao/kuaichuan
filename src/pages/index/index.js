var relay = require('../../utils/relay.js');
var net = require('../../utils/net.js');
var link = require('../../utils/link.js');
var work = require('../../utils/work.js');

var SETUP_KEY = 'kc_setup_done';

Page({
  data: {
    stage: 'setup',
    devices: [],
    code: '',
    chosenCode: '',
    lanHost: '',
    lanToken: '',
    lanOk: false,
    lanTesting: false,
    online: false,
    connectedName: '',
    hint: '',
    shell: 'gitbash',
    shellLabel: 'Git Bash',
    // 新建窗口模式：从「+」进来，只做选择
    pickMode: false,
    route: 'lan',
    routeLabel: '局域网直连',
    sessions: [],
    taskStats: {},
    myDevices: [],
    // 构建标记：手机上看到的这行字就是「现在跑的是哪一版」
    build: '1.19.1'
  },

  onLoad: function (options) {
    work.migrate();
    var code = relay.getDeviceCode();
    this._restoreDevice = wx.getStorageSync(SETUP_KEY) === true && !!code;
    var savedShell = wx.getStorageSync('kc_shell') || 'gitbash';
    var savedLabel = { gitbash: 'Git Bash', cmd: 'CMD', powershell: 'PowerShell' }[savedShell] || savedShell;
    var pick = !!(options && options.new);
    this.setData({
      code: code,
      chosenCode: code,
      shell: savedShell,
      shellLabel: savedLabel,
      pickMode: pick,
      // 一律从「连接」页起步：只有真的连上电脑才进主界面
      stage: 'setup'
    });
    this._restoreLan = !!net.getLanHost();
  },

  // 首屏本地渲染：当前配置那台电脑的占位卡 + 已记下的设备名
  hydrateLocal: function () {
    var st = link.localState();
    var list = link.localDevices();
    var patch = { devices: list, myDevices: list };
    if (st.code && !this.data.chosenCode) patch.chosenCode = st.code;
    if (!this.data.connectedName && st.bound) patch.connectedName = st.name || st.code || '';
    this.setData(patch);
  },

  // ---- 窗口列表 ----
  loadSessions: function () {
    var self = this;
    var id = work.space();
    if (this._unwork) this._unwork();
    function refreshLocal(kind) {
      if (self._hidden || id !== work.space()) return;
      var stats = work.summary(work.tasks(work.chats(id)));
      var previous = self.data.taskStats;
      if (kind === 'chats' && stats.unread > previous.unread) {
        var status = stats.failed > previous.failed ? '任务失败' : (stats.done > previous.done ? '已收到回复' : '任务结果待核实');
        wx.showToast({title:status + '，请查看任务中心', icon:'none'});
      }
      self.setData({ sessions:work.tabs(id), taskStats:stats });
    }
    this._unwork = work.watch(id, refreshLocal);
    refreshLocal();
  },
  openTasks: function () { wx.navigateTo({url:'/pages/tasks/tasks'}); },

  // 进终端/智能体前的统一门禁：真探一次局域网，离线就不放进去看死页面。
  enterGuard: function (go) {
    var self = this;
    return link.check(true).then(function (st) {
      if (self._hidden) return;
      if (st.online) { go(); return; }
      var why = st.reason || '电脑当前不在线';
      wx.showModal({
        title: '连不上电脑',
        content: why + '。请先启动电脑上的 kuaichuan.exe，确认手机和电脑在同一 Wi-Fi，再到「连接电脑」核对地址与配对码。',
        confirmText: '去配置',
        cancelText: '知道了',
        success: function (r) {
          if (r.confirm) self.setData({ stage: 'setup', pickMode: false });
        }
      });
    }).catch(function () {
      // 判定本身出错也当离线处理，别让人进死页面
      wx.showToast({ title: '连不上电脑，请检查网络', icon: 'none' });
    });
  },

  openSession: function (e) {
    var id = e.currentTarget.dataset.id;
    var type = e.currentTarget.dataset.type || 'terminal';
    this.enterGuard(function () {
      wx.redirectTo({ url: '/pages/' + type + '/' + type + '?sid=' + id });
    });
  },

  backHome: function () {
    wx.redirectTo({ url: '/pages/index/index' });
  },

  // 只有确定能进入时才创建标签。
  newWindow: function (type) {
    return this.enterGuard(function () {
      var space = work.space();
      var s = work.tabs(space);
      var n = s.filter(function (x) { return x.type === type; }).length + 1;
      var sid = 's' + Date.now().toString(36) + Math.floor(Math.random() * 100).toString(36);
      var item = {
        type: type,
        id: type === 'terminal' ? sid : ('a_' + sid),
        title: (type === 'terminal' ? '终端' : '智能体') + ' ' + n
      };
      s.push(item);
      if (!work.setTabs(space, s)) return;
      wx.redirectTo({ url: '/pages/' + type + '/' + type + '?sid=' + item.id });
    });
  },

  // 选终端前先过「选择终端环境」（那页会问电脑端 /info 自动检测本机装了哪些 shell）
  pickNewTerminal: function () {
    this.enterGuard(function () { wx.navigateTo({ url: '/pages/shell/shell' }); });
  },
  pickNewAgent: function () { this.newWindow('agent'); },

  onUnload: function () {
    this.onHide();
    this._unloaded = true;
  },

  // 首页停着不动时自己复核在线状态
  startOnlineWatch: function () {
    var self = this;
    if (this._onlineTimer) return;
    this._onlineTimer = setInterval(function () {
      if (self.data.stage === 'add' || self.data.pickMode) return;
      self.pollStatus();
    }, 10000);
  },

  pollStatus: function () {
    var self = this;
    if (!net.getLanHost() || this._polling) return;
    var pending = this._polling = this.syncOnline(true);
    function done() { if (self._polling === pending) self._polling = null; }
    return Promise.resolve(pending).then(done, done);
  },

  stopOnlineWatch: function () {
    if (this._onlineTimer) {
      clearInterval(this._onlineTimer);
      this._onlineTimer = null;
    }
  },

  onHide: function () {
    this._hidden = true;
    if (this._unwork) this._unwork();
    this._unwork = null;
    this._lanAttempt = (this._lanAttempt || 0) + 1;
    if (this.data.lanTesting) this.setData({lanTesting:false, hint:'验证已中止，请重新连接'});
    this._onlineId = (this._onlineId || 0) + 1;
    this._refreshId = (this._refreshId || 0) + 1;
    this._polling = null;
    this.stopOnlineWatch();
    if (this._unwatch) this._unwatch();
    this._unwatch = null;
    if (this._watching) net.stopLanWatch();
    this._watching = false;
  },

  // 后台每 5 秒探一次局域网，状态变化同步到界面
  startWatch: function () {
    var self = this;
    if (this._watching) return;
    this._watching = true;
    this._unwatch = net.onChange(function (mode) {
      var ok = mode === 'lan';
      var was = self.data.lanOk;
      self.setData({ lanOk: ok, online: ok ? self.data.online : false });
      if (was && !ok && self.data.stage === 'home') {
        wx.showToast({ title: '局域网断开，请检查电脑端和 Wi-Fi', icon: 'none' });
      }
    });
    net.startLanWatch(5000);
  },

  onShow: function () {
    this._hidden = false;
    this.loadSessions();
    this.startWatch();
    if (this.data.stage !== 'add') this.loadLan();
    this.hydrateLocal();
    if (this._restoreLan && this.data.stage === 'setup' && !this.data.pickMode) {
      this.tryEnterHome();
    }
    // 从 shell 选择页返回时同步显示
    var saved = wx.getStorageSync('kc_shell') || 'gitbash';
    var label = { gitbash: 'Git Bash', cmd: 'CMD', powershell: 'PowerShell' }[saved] || saved;
    if (saved !== this.data.shell || label !== this.data.shellLabel) {
      this.setData({ shell: saved, shellLabel: label });
    }
    this.startOnlineWatch();
  },

  // 统一的「在不在线」出口：四个页面共用 link.check
  syncOnline: function (force) {
    var self = this;
    var code = relay.getDeviceCode();
    var id = this._onlineId = (this._onlineId || 0) + 1;
    return link.check(!!force).then(function (st) {
      if (self._hidden || id !== self._onlineId || code !== relay.getDeviceCode()) return;
      var patch = { online: !!st.online, lanOk: !!st.online };
      if (st.online && !self.data.connectedName) patch.connectedName = st.name || self.data.lanHost || '这台电脑';
      self.setData(patch);
    }).catch(function () {});
  },

  goAddDev: function () {
    this._restoreLan = false;
    this._lanAttempt = (this._lanAttempt || 0) + 1;
    this._restoreDevice = false;
    this._refreshId = (this._refreshId || 0) + 1;
    this.setData({stage:'add', hint:''});
  },

  // 电脑端说明页
  goPc: function () { wx.navigateTo({ url: '/pages/pc/pc' }); },

  backSetup: function () {
    this._restoreLan = false;
    this._restoreDevice = false;
    this._refreshId = (this._refreshId || 0) + 1;
    this._lanAttempt = (this._lanAttempt || 0) + 1;
    var saved = relay.getDeviceCode();
    this.setData({stage:'setup', hint:'', lanTesting:false,
      code:saved, chosenCode:saved, lanHost:net.getLanHost(), lanToken:net.getLanToken(),
      lanOk:net.lanOk()});
  },
  enterLanDevice: function () { this.tryEnterHome(); },

  isChosen: function (code) {
    return code === this.data.chosenCode;
  },

  // ---- 局域网直连配置 ----
  loadLan: function () {
    var ok = net.lanOk();
    this.setData({
      lanHost: net.getLanHost(),
      lanToken: net.getLanToken(),
      lanOk: ok,
      route: 'lan',
      routeLabel: '局域网直连',
      hint: (ok && this.data.hint === '没发现电脑') ? '' : this.data.hint
    });
  },

  // 恢复连接时只读设备信息，不读取或新建终端。
  tryEnterHome: function () {
    var self = this;
    var id = this._lanAttempt = (this._lanAttempt || 0) + 1;
    var host = net.getLanHost();
    var code = relay.getDeviceCode();
    function current() {
      return id === self._lanAttempt && !self._hidden && self.data.stage === 'setup' &&
        host === net.getLanHost() && code === relay.getDeviceCode();
    }
    return net.checkSavedLan().then(function (d) {
      if (!current()) return;
      self.setData({ connectedName:d.name, hint:'' });
      self.applyLanOnline();
    }).catch(function (e) {
      if (current()) {
        self._restoreLan = false;
        self.setData({hint:e.message || '暂时无法连接电脑'});
      }
    });
  },

  applyLanOnline: function () {
    this._restoreLan = false;
    this._restoreDevice = false;
    this._onlineId = (this._onlineId || 0) + 1;
    var patch = {
      online: true,
      lanOk: true,
      route: 'lan',
      routeLabel: '局域网直连'
    };
    if (!this.data.connectedName) patch.connectedName = this.data.lanHost || '这台电脑';
    if (this.data.stage !== 'home') {
      patch.stage = 'home';
      patch.lanAuto = true;
    }
    if (this.data.hint === '没发现电脑') patch.hint = '';
    this.setData(patch);
    if (patch.stage) this.loadSessions();
  },

  onLanHost: function (e) {
    this.setData({ lanHost: e.detail.value });
  },

  onLanToken: function (e) {
    this.setData({ lanToken: (e.detail.value || '').trim() });
  },

  testLan: function () {
    if (this.data.lanTesting) return;
    var self = this;
    var id = this._lanAttempt = (this._lanAttempt || 0) + 1;
    var token = this.data.lanToken;
    this.setData({ lanTesting:true, hint:'正在核对电脑和配对码…' });
    return net.verifyLan(this.data.lanHost, token).then(function (device) {
      if (id !== self._lanAttempt || self._unloaded) return;
      relay.setDeviceCode(token);
      link.rememberName(device.name || device.address);
      net.saveVerifiedLan(device, token);
      link.invalidate();
      wx.setStorageSync(SETUP_KEY, true);
      self._configuring = false;
      self.setData({ lanTesting:false, lanHost:device.address, connectedName:device.name,
        chosenCode:token, code:token, hint:'' });
      self.applyLanOnline();
    }).catch(function (e) {
      if (id === self._lanAttempt && !self._unloaded) self.setData({hint:e.message,lanTesting:false});
    });
  },

  refresh: function () {
    return this.syncOnline(true);
  },

  // 点设备卡片 = 先确认电脑真的在线再进；离线时只提示，不放进主界面/窗口页
  chooseDevice: function (e) {
    if (this._choosing) return;
    var self = this;
    var name = e.currentTarget.dataset.name || '';
    this._choosing = true;
    wx.showLoading({ title: '检查电脑…' });
    return link.check(true).then(function (st) {
      self._choosing = false;
      wx.hideLoading();
      if (self._hidden || self.data.stage !== 'setup') return;
      if (!st.online) {
        var ds = [];
        var cur = self.data.myDevices || [];
        for (var i = 0; i < cur.length; i++) {
          var c = {};
          for (var k in cur[i]) c[k] = cur[i][k];
          c.online = false;
          ds.push(c);
        }
        self.setData({ devices: ds, myDevices: ds, online: false, lanOk: false });
        wx.showModal({
          title: '电脑离线',
          content: (st.reason || '这台电脑当前不在线') + '。先启动电脑上的 kuaichuan.exe 再打开。',
          showCancel: false,
          confirmText: '知道了'
        });
        return;
      }
      var code = relay.getDeviceCode();
      relay.setMock(false);
      self.loadSessions();
      wx.setStorageSync(SETUP_KEY, true);
      self._configuring = false;
      self._restoreDevice = false;
      self.setData({stage:'home', online:true, lanOk:true, chosenCode:code, code:code,
        connectedName: name || self.data.connectedName || self.data.lanHost || '这台电脑', hint:''});
      self.syncOnline(true);
    }).catch(function () {
      self._choosing = false;
      wx.hideLoading();
      wx.showToast({ title: '连不上电脑，请检查网络', icon: 'none' });
    });
  },

  reconfigure: function () {
    // 用户在改配置：先别让「探通就回主界面」把人立刻弹回去
    this._configuring = true;
    this._restoreLan = false;
    this._restoreDevice = false;
    wx.removeStorageSync(SETUP_KEY);
    try {
      wx.removeStorageSync('kc_lan_host');
      wx.removeStorageSync('kc_lan_token');
    } catch (e) {}
    this.setData({ stage: 'setup', lanOk: false, lanAuto: false, online: false, lanManual: true, lanHost: '', lanToken: '', hint: '填电脑的地址和配对码，然后点「连接」' });
  },

  goTerminal: function () {
    this.enterGuard(function () { wx.navigateTo({ url: '/pages/terminal/terminal' }); });
  },
  goAgent: function () {
    this.enterGuard(function () { wx.navigateTo({ url: '/pages/agent/agent' }); });
  },
  openPicker: function () { this.setData({ pickMode: true }); },

  goShell: function () {
    this.enterGuard(function () { wx.navigateTo({ url: '/pages/terminal/terminal' }); });
  },

  pickShell: function (e) {
    var sh = e.currentTarget.dataset.shell;
    var label = { gitbash: 'Git Bash', cmd: 'CMD', powershell: 'PowerShell' }[sh] || sh;
    var self = this;
    this.setData({ shell: sh, shellLabel: label, hint: '正在切换，电脑端需要 1~2 秒重建会话…' });
    wx.setStorageSync('kc_shell', sh);
    relay.termSetShell(sh).then(function () {
      setTimeout(function () { self.setData({ hint: '' }); }, 2500);
    }).catch(function () {
      self.setData({ hint: '切换失败，检查电脑端是否在线' });
    });
  }
});
