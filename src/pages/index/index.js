var relay = require('../../utils/relay.js');
var net = require('../../utils/net.js');
var link = require('../../utils/link.js');
var work = require('../../utils/work.js');

var SETUP_KEY = 'kc_setup_done';

// 设备卡片上的在线/离线由手机端自己按心跳时间算（link.fresh，75 秒过期），
// 不复用云端下发的 online 字段 —— 两套阈值会打架，且离线时云端列表里也可能没有这台。
function withOnline(list) {
  var out = [];
  var all = list || [];
  for (var i = 0; i < all.length; i++) {
    var d = all[i] || {};
    var c = {};
    for (var k in d) c[k] = d[k];
    c.online = link.fresh(d);
    out.push(c);
  }
  return out;
}

Page({
  data: {
    stage: 'setup',
    addMode: '',
    dbg: '',
    devices: [],
    code: '',
    userInitials: '?',
    signedOut: false,
    userLabel: '',
    userName: '',
    lanHost: '',
    lanToken: '',
    lanOk: false,
    lanTesting: false,
    chosenCode: '',
    confirmCode: '',
    online: false,
    connectedName: '',
    agentCount: 0,
    mock: false,
    testing: false,
    hint: '',
    cloudMsg: '检测中…',
    shell: 'gitbash',
    shellLabel: 'Git Bash',
    // 新建窗口模式：从「+」进来，只做选择，不显示已连上的电脑
    pickMode: false,
    // 已连上的电脑卡片展开状态 + 走哪条路
    devOpen: false,
    route: 'cloud',
    routeLabel: '云端中转',
    sessions: [],
    taskStats: {},
    // 「配置连接」页：我名下已配过的电脑（来自云端 devices）
    myDevices: [],
    // 局域网直连模式：不登录、不碰云，只用 net.js 直连电脑
    lanOnly: false,
    // 构建标记：手机上看到的这行字就是「现在跑的是哪一版」
    build: '1.18.12'
  },

  onLoad: function (options) {
    // 退到未登录态时，先让用户选登录方式；选过「局域网直连」的除外
    var user = require('../../utils/user.js');
    var lanOnly = wx.getStorageSync('kc_lan_only') === true;
    if (!lanOnly && (user.isSignedOut() || !user.isLoggedIn())) {
      this._redirecting = true;
      wx.reLaunch({ url: '/pages/login/login' });
      return;
    }
    if (lanOnly) this.setData({ lanOnly: true, userInitials: '局', userLabel: '局域网' });
    work.migrate();
    var code = relay.getDeviceCode();
    this._restoreDevice = wx.getStorageSync(SETUP_KEY) === true && !!code;
    var savedShell = wx.getStorageSync('kc_shell') || 'gitbash';
    var savedLabel = { gitbash: 'Git Bash', cmd: 'CMD', powershell: 'PowerShell' }[savedShell] || savedShell;
    var pick = !!(options && options.new);
    // 一律走真实链路：清掉存储里可能残留的「模拟模式」，
    // 否则云端会回「[模拟] 已在 … 上执行（没连上真电脑）」这种假输出
    relay.setMock(false);
    this.setData({
      code: code,
      chosenCode: code,
      mock: false,
      shell: savedShell,
      shellLabel: savedLabel,
      pickMode: pick,
      // 一律从「连接」页起步：只有真的连上电脑才进主界面，
      // 不然存储里留着旧地址会让人以为连着，其实电脑根本没开。
      stage: 'setup'
    });
    this._restoreLan = !!net.getLanHost();
  },

  // 首屏本地渲染：缓存设备列表 + 当前绑定码的占位卡 + 已记下的设备名
  hydrateLocal: function () {
    var code = relay.getDeviceCode() || '';
    var st = link.localState();
    var list = link.localDevices();
    var patch = { devices: list, myDevices: list };
    if (code && !patch.chosenCode) patch.chosenCode = code;
    if (!code && st.code) patch.code = st.code;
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

  // 进终端/智能体前的统一门禁：真探一次链路，离线就不放进去看死页面。
  // link.check(true) 会核验局域网访问权限，不通再回退云端查心跳，和终端/agent 页
  // 自己用的是同一套判定，杜绝「首页说连着、进去说没连」。
  enterGuard: function (go) {
    var self = this;
    return link.check(true).then(function (st) {
      if (self._hidden) return;
      if (st.online) { go(); return; }
      var why = st.reason || '电脑当前不在线';
      wx.showModal({
        title: '连不上电脑',
        content: why + '。请先启动电脑上的 kuaichuan.exe（网关模式），确认配对码后重试。',
        confirmText: '去配置',
        cancelText: '知道了',
        success: function (r) {
          if (r.confirm) self.setData({ stage: 'setup', addMode: '', pickMode: false });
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
    var self = this;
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
    var self = this;
    this.enterGuard(function () { wx.navigateTo({ url: '/pages/shell/shell' }); });
  },
  pickNewAgent: function () { this.newWindow('agent'); },

  // ---- 已连上的电脑卡片：展开选链路 ----
  toggleDev: function () {
    this.setData({ devOpen: !this.data.devOpen });
  },
  pickLan: function () {
    if (!this.data.lanOk) {
      wx.showToast({ title: '手机和电脑不在同一网段', icon: 'none' });
      return;
    }
    this.setData({ route: 'lan', routeLabel: '局域网直连', devOpen: false });
    try { wx.setStorageSync('kc_route', 'lan'); } catch (e) {}
  },
  pickCloud: function () {
    this.setData({ route: 'cloud', routeLabel: '云端中转', devOpen: false });
    try { wx.setStorageSync('kc_route', 'cloud'); } catch (e) {}
  },

  onUnload: function () {
    this.onHide();
    this._unloaded = true;
  },

  // 首页停着不动时自己复核在线/离线与设备列表（不再要用户手点「刷新」）。
  // 配置页（stage=setup）的设备卡与主界面（stage=home）都要跟着变：
  // 电脑退出后最多一个轮询周期（10 秒）+ 云端列表更新就显示离线。
  // 电脑端心跳 30 秒、过期窗口 75 秒；10 秒轮询让卡片在离线窗口到点时及时翻面。
  startOnlineWatch: function () {
    var self = this;
    if (this._onlineTimer) return;
    this._onlineTimer = setInterval(function () {
      if (self.data.lanOnly || self.data.stage === 'add' || self.data.pickMode) return;
      self.pollStatus();
    }, 10000);
  },

  // 轻量轮询：只拉一次设备列表 + 重算每台设备的在线状态，不触发认领/探测等重逻辑。
  // 设备列表为空或请求失败时退回本地缓存，按心跳时间（fresh）该离线就离线。
  pollStatus: function () {
    var self = this;
    var code = relay.getDeviceCode();
    if (!code) return;
    if (this._polling) return;
    var pending = this._polling = this.refresh(true);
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

  // 后台每 5 秒探一次局域网。展开卡片那一瞬间没连上、后来连上了也要能选；
  // 已经连着的突然断了要能在界面上看到（终端页另有提示）。
  startWatch: function () {
    var self = this;
    if (this._watching) return;
    this._watching = true;
    this._unwatch = net.onChange(function (mode) {
      var ok = mode === 'lan';
      var changed = ok !== self.data.lanOk;
      // 正在用直连、网断了：自动切回云端中转并告诉用户，
      // 不然他会一直卡在「发出去没反应」上。
      if (!ok && self.data.route === 'lan' && !self.data.lanOnly) {
        self.setData({ route: 'cloud', routeLabel: '云端中转', lanOk: false });
        try { wx.setStorageSync('kc_route', 'cloud'); } catch (e) {}
        wx.showToast({ title: '局域网断开，已切云端中转', icon: 'none' });
      }
      if (!changed) {
        // 只更新卡片状态：进不进主界面由用户在配置页里点设备决定
        return;
      }
      self.setData({ lanOk: ok, online: ok });
      // 直连已核验时不重复探测；断开后再看云端心跳。
      if (!ok && !self.data.lanOnly && self.data.stage !== 'add') self.syncOnline();
    });
    net.startLanWatch(5000);
  },

  onShow: function () {
    if (this._redirecting) return;
    this._hidden = false;
    this.loadSessions();
    this.startWatch();
    if (this.data.stage !== 'add') this.loadLan();
    if (!this.data.lanOnly) {
      this.loginUser();
      // 进来先把本地缓存的设备卡摆上，云端结果到了再覆盖
      if (this.data.stage !== 'add') this.hydrateLocal();
      if (this.data.stage !== 'add') this.refresh();
    }
    if (this._restoreLan && this.data.stage === 'setup' && !this.data.pickMode) {
      this.tryEnterHome();
    }
    // 从 shell 选择页返回时同步显示
    var saved = wx.getStorageSync('kc_shell') || 'gitbash';
    var label = { gitbash: 'Git Bash', cmd: 'CMD', powershell: 'PowerShell' }[saved] || saved;
    if (saved !== this.data.shell || label !== this.data.shellLabel) {
      this.setData({ shell: saved, shellLabel: label });
    }
    if (!this.data.lanOnly) this.startOnlineWatch();
  },

  // 统一的「在不在线」出口：四个页面共用 link.check，别再各判各的。
  // 只改 online / connectedName，不动 stage —— 配没配过电脑由设备列表决定。
  syncOnline: function (force, devices) {
    var self = this;
    var code = relay.getDeviceCode();
    var id = this._onlineId = (this._onlineId || 0) + 1;
    return link.check(!!force, devices).then(function (st) {
      if (self._hidden || id !== self._onlineId || code !== relay.getDeviceCode()) return;
      var patch = { online: !!st.online };
      if (st.online && st.name && (st.mode !== 'lan' || !self.data.connectedName)) patch.connectedName = st.name;
      self.setData(patch);
    }).catch(function () {});
  },

  goAddDev: function () {
    this._restoreLan = false;
    this._lanAttempt = (this._lanAttempt || 0) + 1;
    this._restoreDevice = false;
    this._refreshId = (this._refreshId || 0) + 1;
    this.setData({stage:'add', addMode:this.data.lanOnly ? 'lan' : '', code:'', confirmCode:'', hint:''});
  },
  leaveLanOnly: function () {
    if (!this.data.lanOnly || this.data.lanTesting) return;
    wx.removeStorageSync('kc_lan_only');
    wx.reLaunch({url:'/pages/login/login'});
  },

  // 电脑端说明页：第一次打开、手上还没有电脑的人从这里知道要下什么
  goPc: function () { wx.navigateTo({ url: '/pages/pc/pc' }); },
  pickAddLan: function () { if (!this.data.testing) this.setData({ addMode: 'lan', hint: '' }); },
  pickAddCloud: function () { if (!this.data.lanTesting && !this.data.lanOnly) this.setData({ addMode: 'cloud', hint: '' }); },

  backSetup: function () {
    if (this.data.testing) return;
    this._restoreLan = false;
    this._restoreDevice = false;
    this._refreshId = (this._refreshId || 0) + 1;
    this._lanAttempt = (this._lanAttempt || 0) + 1;
    var saved = relay.getDeviceCode();
    this.setData({stage:'setup', addMode:'', devOpen:false, hint:'', lanTesting:false,
      code:saved, chosenCode:saved, confirmCode:'', lanHost:net.getLanHost(), lanToken:net.getLanToken(),
      lanOk:net.lanOk()});
  },
  enterLanDevice: function () { this.tryEnterHome(); },

  isChosen: function (code) {
    return code === this.data.chosenCode;
  },


  // ---- 局域网直连配置 ----
  loadLan: function () {
    var saved = '';
    try { saved = wx.getStorageSync('kc_route') || ''; } catch (e) {}
    var ok = net.lanOk();
    var route = this.data.lanOnly ? 'lan' : (saved || (ok ? 'lan' : 'cloud'));
    if (!this.data.lanOnly && route === 'lan' && !ok) route = 'cloud';
    this.setData({
      lanHost: net.getLanHost(),
      lanToken: net.getLanToken(),
      lanOk: ok,
      route: route,
      routeLabel: route === 'lan' ? '局域网直连' : '云端中转',
      hint: (ok && this.data.hint === '没发现电脑') ? '' : this.data.hint
    });
    if (this.data.lanOnly) this.syncOnline(true);
  },

  // 恢复连接时只读设备信息，不读取或新建终端。
  tryEnterHome: function () {
    var self = this;
    var id = this._lanAttempt = (this._lanAttempt || 0) + 1;
    var code = relay.getDeviceCode();
    var host = net.getLanHost();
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
      routeLabel: '局域网直连',
      dbg: 'apply ok stage=' + this.data.stage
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

  toggleLanManual: function () {
    this.setData({ lanManual: !this.data.lanManual });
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
      net.saveVerifiedLan(device, token);
      link.invalidate();
      self._configuring = false;
      self.setData({ lanTesting:false, lanHost:device.address, connectedName:device.name,
        chosenCode:token, code:token, hint:'', confirmCode:'' });
      self.applyLanOnline();
    }).catch(function (e) {
      if (id === self._lanAttempt && !self._unloaded) self.setData({hint:e.message,lanTesting:false});
    });
  },
  refresh: function (quiet) {
    var self = this;
    if (this.data.lanOnly) return this.syncOnline(true);
    if (!this.data.myDevices || !this.data.myDevices.length) this.hydrateLocal();
    var id = this._refreshId = (this._refreshId || 0) + 1;
    var chosen = relay.getDeviceCode();
    var session = relay.cloudToken();
    if (!chosen && self.data.chosenCode && self.data.stage === 'home') {
      self.loadSessions();
      self.setData({ stage:'setup', chosenCode:'', code:'', online:false, connectedName:'',
        devices:[], myDevices:[], lanOk:false, lanAuto:false, lanHost:'', lanToken:'' });
    }
    function current() {
      return !self._hidden && self._refreshId === id && chosen === relay.getDeviceCode() &&
        session === relay.cloudToken() && self.data.stage !== 'add';
    }
    function uncertain() {
      if (!current()) return;
      // 缓存心跳不能证明现在可连；未过期时显示待核实，过期后转离线。
      var ds = withOnline(self.data.myDevices);
      var lan = !!chosen && net.lanOk();
      ds.forEach(function (d) {
        var verified = lan && d.deviceCode === chosen;
        d.pending = false;
        d.uncertain = !verified && d.online;
        d.online = verified;
      });
      self.setData({ online: lan, devices: ds, myDevices: ds,
        hint: chosen ? '暂时无法核实设备归属，已保留配对信息，请稍后刷新' : '暂时无法获取设备列表，请稍后刷新' });
    }
    return relay.listDevices().then(function (list) {
      if (!current()) return;
      var hit = null;
      for (var i = 0; i < list.length; i++) if (list[i].deviceCode === chosen) hit = list[i];
      var deco = withOnline(list);
      if (hit) link.rememberName(hit.name || hit.deviceCode);

      // A partial list is not proof of revocation. Only a signed session's
      // explicit revocation response may remove a saved pairing.
      if (!hit && chosen && session) {
        return relay.bindingStatus(chosen).then(function (status) {
          if (!current()) return;
          if (status !== 'revoked') return uncertain();
          if (!relay.forgetReleased(chosen, session)) return;
          self.loadSessions();
          self._restoreDevice = false;
          self.setData({
            stage: 'setup', online: false, connectedName: '', agentCount: 0,
            chosenCode: '', code: '', confirmCode: '', devices: deco, myDevices: deco,
            lanOk: false, lanAuto: false, lanHost: '', lanToken: '',
            hint: '原绑定已解除，请重新配对'
          });
        });
      }
      var byLan = !!self.data.lanOk;
      if (hit && link.fresh(hit) && session && self._restoreDevice && self.data.stage === 'setup') {
        self.setData({ stage: 'home', chosenCode: chosen, code: chosen });
        self._restoreDevice = false;
      }
      self.setData({
        devices: deco, myDevices: deco,
        connectedName: hit ? (hit.name || hit.deviceCode) : '',
        agentCount: (hit && hit.agents) ? hit.agents.length : 0,
        hint: (list.length || byLan) ? '' : '没发现电脑'
      });
      // 云端列表命中只说明「数据库有这条记录」，不代表电脑此刻在线。
      // 在线状态统一走 link.check（直连授权 + 心跳新鲜度）；把刚拉到的 list 传进去，
      // 免得这一次刷新又串行多打一趟 devices。
      self.syncOnline(true, list);
      // 顺手试一下能不能直连局域网，通了就自动配上，不用用户填地址
      if (quiet !== true && hit && link.fresh(hit) && !self._configuring) self.autoLan([hit]);
    }).catch(uncertain);
  },

  // 自动发现同一 WiFi 下的电脑
  autoLan: function (list) {
    var self = this;
    var id = this._refreshId;
    if (this._autoLanBusy) return;
    this._autoLanBusy = true;
    function active() {
      return id === self._refreshId && !self._hidden && self.data.stage !== 'add';
    }
    return net.autoDiscover(list, active).then(function (base) {
      self._autoLanBusy = false;
      if (!active()) return;
      if (base) {
        self.setData({ lanHost: net.getLanHost(), lanToken: net.getLanToken(), lanOk: true, lanAuto: true });
        if (self.data.stage === 'home') self.syncOnline(true, list);
      } else {
        // 探测失败可能是不同网络，不清掉用户手填的配置
        self.setData({ lanAuto: false });
      }
    }).catch(function () { self._autoLanBusy = false; });
  },

  // ---- 账号 ----
  loginUser: function () {
    var self = this;
    var user = require('../../utils/user.js');
    // 主动退出过就别自动登回来，显示成「登」等用户点
    if (user.isSignedOut()) {
      this.setData({ userInitials: '登', signedOut: true, userLabel: '未登录', userName: '' });
      return;
    }
    user.ensureLogin().then(function () {
      self.setData({ userInitials: user.initials(), signedOut: false, userLabel: '', userName: user.displayName() });
    }).catch(function () {
      self.setData({ userInitials: '?' });
    });
  },

  // 用户主动点登录
  doSignIn: function () {
    var self = this;
    var user = require('../../utils/user.js');
    wx.showLoading({ title: '登录中…' });
    user.signIn().then(function (u) {
      wx.hideLoading();
      self.setData({ userInitials: user.initials(), signedOut: false, userLabel: '', userName: user.displayName() });
      wx.showToast({ title: '已登录', icon: 'success' });
    }).catch(function (e) {
      wx.hideLoading();
      wx.showToast({ title: '登录失败', icon: 'none' });
    });
  },


  // 开发者：长按头像恢复默认未登录态
  devReset: function () {
    var self = this;
    wx.showActionSheet({
      itemList: ['恢复默认（清本地缓存）', '全部清空（含新 key）', '取消'],
      itemColor: '#e0846f',
      success: function (res) {
        if (res.tapIndex === 2) return;
        var wipeAll = res.tapIndex === 1;
        wx.showModal({
          title: wipeAll ? '全部清空？' : '恢复默认？',
          content: wipeAll
            ? '把这台设备上小程序存的所有数据都清掉。云端账号记录不动。'
            : '清掉账号、配对码、历史、会话和局域网配置，回到首次打开的状态。云端账号记录不动。',
          confirmText: wipeAll ? '全部清空' : '清掉',
          confirmColor: '#e0846f',
          success: function (r2) {
            if (!r2.confirm) return;
            var user = require('../../utils/user.js');
            var removed = user.resetToLoggedOut({ wipeAll: wipeAll });
            wx.showToast({ title: '已清除 ' + removed.length + ' 项', icon: 'success' });
            // 回到首页的配置态
            setTimeout(function () {
              wx.reLaunch({ url: '/pages/login/login' });
            }, 900);
          }
        });
      }
    });
  },
  goAccount: function () {
    if (this.data.signedOut) { this.doSignIn(); return; }
    wx.navigateTo({ url: '/pages/account/account' });
  },
  // 点设备卡片 = 先确认电脑真的在线再进；离线时只提示，不放进主界面/窗口页
  chooseDevice: function (e) {
    if (this._choosing) return;
    var self = this;
    var code = e.currentTarget.dataset.code;
    var name = e.currentTarget.dataset.name || code;
    var previous = relay.getDeviceCode();
    var session = relay.cloudToken();
    this._choosing = true;
    wx.showLoading({ title: '检查电脑…' });
    // Never use the previous computer's LAN address to validate another card.
    var check = code === previous ? link.check(true) : relay.listDevices().then(function (list) {
      var device = link.findDevice(list, code);
      return {online: !!(device && device.mine && link.fresh(device)), device:device};
    });
    return check.then(function (st) {
      self._choosing = false;
      wx.hideLoading();
      if (self._hidden || self.data.stage !== 'setup' || relay.getDeviceCode() !== previous || relay.cloudToken() !== session) return;
      if (!st.online) {
        // 卡片立刻翻成离线（不靠下一次轮询）
        var ds = [];
        var cur = self.data.myDevices || [];
        for (var i = 0; i < cur.length; i++) {
          var c = {};
          for (var k in cur[i]) c[k] = cur[i][k];
          if (c.deviceCode === code) { c.online = false; c.pending = false; }
          ds.push(c);
        }
        self.setData({ devices: ds, myDevices: ds });
        wx.showModal({
          title: '电脑离线',
          content: (st.reason || '这台电脑当前不在线') + '。先启动电脑上的 kuaichuan.exe 再打开。',
          showCancel: false,
          confirmText: '知道了'
        });
        return;
      }
      if (code !== previous) {
        net.setLanHost('');
        net.setLanToken('');
        link.invalidate();
        self.setData({lanHost:'',lanToken:'',lanOk:false,lanAuto:false,route:'cloud',routeLabel:'云端中转'});
      }
      relay.setDeviceCode(code);
      relay.setMock(false);
      self.loadSessions();
      wx.setStorageSync(SETUP_KEY, true);
      self._configuring = false;
      self._restoreDevice = false;
      self.setData({stage:'home', online:true, chosenCode:code, code:code,
        connectedName:(st.device && st.device.name) || name, mock:false, hint:''});
      return self.refresh();
    }).catch(function () {
      self._choosing = false;
      wx.hideLoading();
      wx.showToast({ title: '连不上电脑，请检查网络', icon: 'none' });
    });
  },

  onCode: function (e) {
    var v = (e.detail.value || '').trim();
    this.setData({ code: v });
  },

  onConfirmCode: function (e) {
    this.setData({ confirmCode: (e.detail.value || '').trim() });
  },

  testConnection: function () {
    if (this.data.testing || this.data.lanOnly) return;
    var self = this;
    var code = (this.data.code || '').trim();
    if (!code && !this.data.mock) {
      this.setData({ hint: '先填配对码（电脑端控制台「配对码」那一串）' });
      return;
    }
    if (!this.data.mock && !/^\d{6}$/.test(this.data.confirmCode || '')) {
      this.setData({ hint: '请填写 6 位动态确认码。已绑定的电脑可直接从设备列表选择。' });
      return;
    }
    this.setData({ testing: true, hint: '正在确认设备归属…' });

    // 模拟模式：直接成功
    if (self.data.mock) {
      wx.setStorageSync(SETUP_KEY, true);
      setTimeout(function () {
        self.setData({ testing: false, stage: 'home', online: false, connectedName: '模拟模式' });
      }, 600);
      return;
    }

    // 认领成功即保存绑定。在线状态由心跳和直连单独核实，不执行测试命令。
    var previous = relay.getDeviceCode();
    return relay.cloudClaim(code, this.data.confirmCode).then(function () {
      if (previous !== code) {
        net.setLanHost('');
        net.setLanToken('');
      }
      relay.setDeviceCode(code);
      wx.setStorageSync(SETUP_KEY, true);
      link.invalidate();
      if (self._unloaded) return;
      self.loadSessions();
      self._configuring = false;
      self._restoreDevice = false;
      self.setData({
        testing:false, stage:'home', addMode:'', chosenCode:code, confirmCode:'',
        connectedName:'电脑 ' + code, online:false, agentCount:0, devices:[], myDevices:[],
        lanOk:false, lanAuto:false, lanHost:net.getLanHost(), lanToken:net.getLanToken(),
        route:'cloud', routeLabel:'云端中转', hint:'已绑定，正在检查电脑是否在线…'
      });
      return self.refresh();
    }).catch(function (err) {
      if (!self._unloaded) self.setData({ testing:false, hint: (err && err.message) || '暂时无法确认绑定，请刷新设备列表' });
    });
  },

  toggleMock: function () {
    var v = !this.data.mock;
    relay.setMock(v);
    this.setData({ mock: v, hint: v ? '已切到模拟模式' : '已关闭模拟' });
  },

  reconfigure: function () {
    // 用户在改配置：先别让「探通就回主界面」把人立刻弹回去
    this._configuring = true;
    this._restoreDevice = false;
    wx.removeStorageSync(SETUP_KEY);
    try {
      wx.removeStorageSync('kc_lan_host');
      wx.removeStorageSync('kc_lan_token');
    } catch (e) {}
    this.setData({ stage: 'setup', lanOk: false, lanAuto: false, online: false, lanManual: true, lanHost: '', lanToken: '', dbg: '', hint: '填电脑的地址和配对码，然后点「探测局域网」' });
    this.refresh();
  },

  goTerminal: function () {
    var self = this;
    this.enterGuard(function () { wx.navigateTo({ url: '/pages/terminal/terminal' }); });
  },
  goAgent: function () {
    var self = this;
    this.enterGuard(function () { wx.navigateTo({ url: '/pages/agent/agent' }); });
  },
  // 终端：直接进真流式终端页（SSE）。
  // 原来的 shell 选择页要经云端 term_shell_set，云端挂了就「切换失败」，
  // 局域网模式下没意义，先绕过去，默认 Git Bash。
  openPicker: function () { this.setData({ pickMode: true }); },

  goShell: function () {
    var self = this;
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
