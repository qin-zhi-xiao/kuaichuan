var relay = require('../../utils/relay.js');
var net = require('../../utils/net.js');
var link = require('../../utils/link.js');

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
    // 「配置连接」页：我名下已配过的电脑（来自云端 devices）
    myDevices: [],
    // 局域网直连模式：不登录、不碰云，只用 net.js 直连电脑
    lanOnly: false,
    // 构建标记：手机上看到的这行字就是「现在跑的是哪一版」
    build: '1.18.10'
  },

  onLoad: function (options) {
    // 退到未登录态时，先让用户选登录方式；选过「局域网直连」的除外
    var user = require('../../utils/user.js');
    var lanOnly = wx.getStorageSync('kc_lan_only') === true;
    if (!lanOnly && (user.isSignedOut() || !user.isLoggedIn())) {
      wx.reLaunch({ url: '/pages/login/login' });
      return;
    }
    if (lanOnly) this.setData({ lanOnly: true, userInitials: '局', userLabel: '局域网' });
    else this.loginUser();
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
    this.loadSessions();
    this.loadLan();
    // 先用本地缓存/绑定痕迹秒出设备卡（不必等云端、也不必等电脑端检测），
    // 随后 refresh/syncOnline 拿到云端结果再原地校正在线状态与名字。
    this.hydrateLocal();
    this.startWatch();
    // 存过地址就试着连一次；连上才自动进主界面，连不上就老实待在配置页
    var netmod = require('../../utils/net.js');
    if (netmod.getLanHost()) this.tryEnterHome();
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
    var s = wx.getStorageSync('kc_sessions');
    if (!Array.isArray(s)) s = [];
    this.setData({ sessions: s });
  },

  // 进终端/智能体前的统一门禁：真探一次链路，离线就不放进去看死页面。
  // link.check(true) 会局域网真探 /ping，不通再回退云端查心跳，和终端/agent 页
  // 自己用的是同一套判定，杜绝「首页说连着、进去说没连」。
  enterGuard: function (go) {
    var self = this;
    link.check(true).then(function (st) {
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

  // 新建窗口：分配新 sid，写进标签列表，直接进那个窗口
  newWindow: function (type) {
    var s = wx.getStorageSync('kc_sessions');
    if (!Array.isArray(s)) s = [];
    var n = s.filter(function (x) { return x.type === type; }).length + 1;
    var sid = 's' + Date.now().toString(36) + Math.floor(Math.random() * 100).toString(36);
    var item = {
      type: type,
      id: type === 'terminal' ? sid : ('a_' + sid),
      title: (type === 'terminal' ? '终端' : '智能体') + ' ' + n
    };
    s.push(item);
    wx.setStorageSync('kc_sessions', s);
    var self = this;
    this.enterGuard(function () {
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

  onShow: function () {
    // 从「+」回来或者关掉窗口回来，列表要重新读
    this.loadSessions();
    this.loadLan();
  },

  onUnload: function () {
    this._refreshId = (this._refreshId || 0) + 1;
    this.stopOnlineWatch();
    net.stopLanWatch();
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
    relay.listDevices().then(function (list) {
      if (relay.getDeviceCode() !== code) return;
      if (!Array.isArray(list) || !list.length) {
        // 列表里没有我的设备了：交给完整 refresh 判解绑/占位，不在这里瞎猜
        if (code) self.refresh();
        return;
      }
      var deco = withOnline(list);
      var hit = null;
      for (var i = 0; i < list.length; i++) if (list[i].deviceCode === code) hit = list[i];
      if (hit) link.rememberName(hit.name || hit.deviceCode);
      var patch = { devices: deco, myDevices: deco };
      if (hit) {
        patch.connectedName = hit.name || hit.deviceCode;
        patch.agentCount = (hit.agents || []).length;
      }
      self.setData(patch);
      self.syncOnline(true, list);
    }).catch(function () {
      // 云端暂时连不上：用本地心跳重算在线状态，别把「在线」一直挂在屏幕上
      var local = link.localDevices();
      if (local.length) {
        self.setData({ devices: local, myDevices: local });
        self.syncOnline(true);
      } else {
        self.syncOnline(true);
      }
    });
  },

  stopOnlineWatch: function () {
    if (this._onlineTimer) {
      clearInterval(this._onlineTimer);
      this._onlineTimer = null;
    }
  },

  onHide: function () {
    this.stopOnlineWatch();
  },

  // 后台每 5 秒探一次局域网。展开卡片那一瞬间没连上、后来连上了也要能选；
  // 已经连着的突然断了要能在界面上看到（终端页另有提示）。
  startWatch: function () {
    var self = this;
    if (this._watching) return;
    this._watching = true;
    net.onChange(function (mode) {
      var ok = mode === 'lan';
      // 正在用直连、网断了：自动切回云端中转并告诉用户，
      // 不然他会一直卡在「发出去没反应」上。
      if (!ok && self.data.route === 'lan') {
        self.setData({ route: 'cloud', routeLabel: '云端中转', lanOk: false });
        try { wx.setStorageSync('kc_route', 'cloud'); } catch (e) {}
        wx.showToast({ title: '局域网断开，已切云端中转', icon: 'none' });
      }
      if (ok === self.data.lanOk) {
        // 只更新卡片状态：进不进主界面由用户在配置页里点设备决定
        return;
      }
      self.setData({ lanOk: ok });
      // 探通只更新列表状态；进不进由用户在配置页点设备决定。
      // 在线圆点也要跟着变：局域网断了、云端又没接上就该灭。
      self.syncOnline();
    });
    net.startLanWatch(5000);
  },

  onShow: function () {
    if (this.data.lanOnly) {
      // 局域网模式不碰云端：只刷本地会话和直连状态
      this.loadSessions();
      this.loadLan();
    } else {
      this.loginUser();
      // 进来先把本地缓存的设备卡摆上，云端结果到了再覆盖
      if (this.data.stage !== 'add') this.hydrateLocal();
      if (this.data.stage !== 'add') this.refresh();
      this.loadLan(); // 配置连接页要能看到局域网里的那台电脑
    }
    // 从 shell 选择页返回时同步显示
    var saved = wx.getStorageSync('kc_shell') || 'gitbash';
    var label = { gitbash: 'Git Bash', cmd: 'CMD', powershell: 'PowerShell' }[saved] || saved;
    if (saved !== this.data.shell || label !== this.data.shellLabel) {
      this.setData({ shell: saved, shellLabel: label });
    }
    // 从终端/Agent 页返回：链路可能断过，重新真判一次，别抱着旧状态
    if (this.data.stage === 'home') this.syncOnline();
    this.startOnlineWatch();
  },

  // 统一的「在不在线」出口：四个页面共用 link.check，别再各判各的。
  // 只改 online / connectedName，不动 stage —— 配没配过电脑由设备列表决定。
  syncOnline: function (force, devices) {
    var self = this;
    var code = relay.getDeviceCode();
    link.check(!!force, devices).then(function (st) {
      if (code !== relay.getDeviceCode()) return;
      if (!self.data.online && !st.online) {
        // 两边都离线也要把假信号清掉（比如断网后回来）
        return;
      }
      var patch = { online: !!st.online };
      if (st.online && st.name) patch.connectedName = st.name;
      self.setData(patch);
    }).catch(function () {});
  },

  goAddDev: function () { this.setData({ stage: 'add', addMode: '', hint: '' }); },

  // 电脑端说明页：第一次打开、手上还没有电脑的人从这里知道要下什么
  goPc: function () { wx.navigateTo({ url: '/pages/pc/pc' }); },
  pickAddLan: function () { this.setData({ addMode: 'lan', hint: '' }); },
  pickAddCloud: function () { this.setData({ addMode: 'cloud', hint: '' }); },

  backSetup: function () { this.setData({ stage: 'setup', addMode: '', devOpen: false, hint: '' }); },
  enterLanDevice: function () { this.tryEnterHome(); },

  isChosen: function (code) {
    return code === this.data.chosenCode;
  },


  // ---- 局域网直连配置 ----
  loadLan: function () {
    var saved = '';
    try { saved = wx.getStorageSync('kc_route') || ''; } catch (e) {}
    var ok = net.lanOk();
    var route = saved || (ok ? 'lan' : 'cloud');
    if (route === 'lan' && !ok) route = 'cloud';
    this.setData({
      lanHost: net.getLanHost(),
      lanToken: net.getLanToken(),
      lanOk: ok,
      route: route,
      routeLabel: route === 'lan' ? '局域网直连' : '云端中转',
      hint: (ok && this.data.hint === '没发现电脑') ? '' : this.data.hint
    });
    // online 不再由「配置里有地址」决定 —— 那是假在线。统一交给 link.check 真探。
    this.syncOnline();
    // 缓存里的 lanOk 可能是上一次的；这里真探一次，探通了立刻按「在线」显示
    if (net.getLanHost()) {
      var self = this;
      net.probeLan().then(function (alive) {
        var st = { lanOk: !!alive };
        if (alive && self.data.hint === '没发现电脑') st.hint = '';
        self.setData(st);
        self.syncOnline();
      }).catch(function () {});
    }
  },

  // 局域网一旦通了：算在线、清掉「没发现电脑」、直接进主界面。
  // 三个地方都可能探通（onShow 的 loadLan、手动 testLan、云端列表带的 autoLan），
  // 所以收成一个方法，免得只在某一条路上生效。
  // 探通不等于能用：拿当前令牌真打一次 /screen，成了才进主界面。
  tryEnterHome: function () {
    var self = this;
    var net = require('../../utils/net.js');
    var code = relay.getDeviceCode();
    net.lanRequest('/screen', 'GET').then(function (d) {
      if (code !== relay.getDeviceCode()) return;
      if (d && d.ok) { self.applyLanOnline(); return; }
      self.setData({ hint: '配对码不对：抄电脑端控制台「配对码」那一串（不是 6 位确认码）' });
    }).catch(function (e) {
      var msg = String((e && e.message) || e || '');
      if (msg.indexOf('token mismatch') >= 0 || msg.indexOf('401') >= 0) {
        self.setData({ hint: '配对码不对：抄电脑端控制台「配对码」那一串（不是 6 位确认码）' });
      } else {
        var h = net.getLanHost();
          // 地址是每台机器各填各的，这里明说是「你填的那个」，别让人以为是写死的
          self.setData({ hint: h ? ('连不上你填的地址 ' + h + '：确认电脑端在跑、配对码对得上') : '还没填电脑地址' });
      }
    });
  },

  applyLanOnline: function () {    // 探通就进主界面：配置页里手填地址后，只要连上就立刻切换，避免卡在配置页。
    var patch = {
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
    this.syncOnline(true);
    if (patch.stage) this.loadSessions();
  },

  onLanHost: function (e) {
    var net = require('../../utils/net.js');
    net.setLanHost(e.detail.value);
    this.setData({ lanHost: e.detail.value, lanOk: false });
  },

  onLanToken: function (e) {
    var net = require('../../utils/net.js');
    var v = (e.detail.value || '').trim();
    net.setLanToken(v);
    // 手填的配对码就是这台电脑的码，同步成当前设备码，别让两份存储各说各话
    if (v) { try { wx.setStorageSync('kc_device_code', v); } catch (err) {} }
    this.setData({ lanToken: e.detail.value });
    // 补了配对码且局域网已经通着，直接进主界面
    // 只保存，不自动进主界面
  },

  toggleLanManual: function () {
    this.setData({ lanManual: !this.data.lanManual });
  },
  testLan: function () {
    var self = this;
    var net = require('../../utils/net.js');
    self._configuring = false;
    this.setData({ dbg: 't1 host=' + (net.getLanHost() || '-') });
    if (!net.getLanHost()) {
      this.setData({ hint: '先填电脑的局域网地址，例如 192.168.1.10:8765' });
      return;
    }
    this.setData({ lanTesting: true, hint: '正在探测 ' + net.lanBase() + ' …' });
    net.probeLan().then(function (ok) {
      self.setData({
        dbg: 't2 ok=' + ok,
        lanTesting: false,
        lanOk: ok,
        lanAuto: false,
        hint: ok ? '局域网直连可用：同 WiFi 下会自动走本地' : '探测失败，检查地址、令牌和防火墙'
      });
      if (ok) {
        if (net.getLanToken()) self.tryEnterHome();
        else self.setData({ hint: '已连上电脑，再填一下配对码（电脑端控制台「配对码」那一串）' });
      }
    }).catch(function (e) {
      self.setData({ dbg: 't3 err=' + (e && e.errMsg || e), lanTesting: false });
    });
  },
  refresh: function () {
    var self = this;
    if (this.data.lanOnly) return;
    if (!this.data.myDevices || !this.data.myDevices.length) this.hydrateLocal();
    var id = this._refreshId = (this._refreshId || 0) + 1;
    var chosen = relay.getDeviceCode();
    var session = relay.cloudToken();
    if (!chosen && self.data.chosenCode && self.data.stage === 'home') {
      self.setData({ stage:'setup', chosenCode:'', code:'', online:false, connectedName:'',
        devices:[], myDevices:[], lanOk:false, lanAuto:false, lanHost:'', lanToken:'' });
    }
    function current() {
      return self._refreshId === id && chosen === relay.getDeviceCode() &&
        session === relay.cloudToken() && self.data.stage !== 'add';
    }
    function uncertain() {
      if (!current()) return;
      // 云端这次没回话：占位卡的「检测中…」不能一直挂着，改成离线
      var ds = [];
      var cur = self.data.myDevices || [];
      for (var i = 0; i < cur.length; i++) {
        var c = {};
        for (var k in cur[i]) c[k] = cur[i][k];
        if (c.pending) { c.pending = false; c.online = false; }
        ds.push(c);
      }
      self.setData({ online: !!self.data.lanOk, devices: ds, myDevices: ds, hint: '暂时无法核实设备归属，已保留配对信息，请稍后刷新' });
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
      if (hit && session && self._restoreDevice && self.data.stage === 'setup') {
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
      // 在线状态统一走 link.check（真探 /ping + 心跳新鲜度）；把刚拉到的 list 传进去，
      // 免得这一次刷新又串行多打一趟 devices。
      self.syncOnline(true, list);
      // 顺手试一下能不能直连局域网，通了就自动配上，不用用户填地址
      if (hit && !self._configuring) self.autoLan([hit]);
      // 名下没有电脑时，看看云端有没有「等着认领」的：有就自动接上
      if (!list.length && !self._autoClaiming) self.autoClaim();
    }).catch(uncertain);
  },

  // 自动认领：云端把「未归属 + 有确认码」的电脑下发给已登录账号，
  // 这里替用户把配对和确认码一起提交，用户不用抄任何数字。
  autoClaim: function () {
    var self = this;
    if (this._autoClaiming) return;
    this._autoClaiming = true;
    var user = require('../../utils/user.js');

    relay.unclaimedDevices().then(function (pending) {
      if (!pending.length) { self._autoClaiming = false; return; }
      var d = pending[0];
      return user.ensureLogin().then(function () {
        return relay.claimDevice(d.deviceCode, d.confirmCode);
      }).then(function () {
        self._autoClaiming = false;
        var code = d.deviceCode;
        relay.setDeviceCode(code);
        relay.setMock(false);
        self.setData({
          chosenCode: code, code: code,
          connectedName: d.name || code, mock: false,
          hint: '已自动接入：' + (d.name || code)
        });
        wx.showToast({ title: '已自动接入电脑', icon: 'success' });
        return relay.listDevices().then(function (list) {
          self.setData({
            devices: withOnline(list),
            myDevices: withOnline(list),
            agentCount: ((list[0] || {}).agents || []).length
          });
          self.autoLan(list);
        });
      }).catch(function (e) {
        self._autoClaiming = false;
        // 认领失败（确认码过期 / 已被别人绑）不打扰用户，留着手动填配对码那条路
        self.setData({ hint: (e && e.message) || '自动接入失败，可手动填配对码' });
      });
    }).catch(function () {
      self._autoClaiming = false;
    });
  },

  // 自动发现同一 WiFi 下的电脑
  autoLan: function (list) {
    var self = this;
    var net = require('../../utils/net.js');
    if (this._autoLanBusy) return;
    this._autoLanBusy = true;
    net.autoDiscover(list).then(function (base) {
      self._autoLanBusy = false;
      if (base) {
        self.setData({ lanHost: net.getLanHost(), lanToken: net.getLanToken(), lanOk: true, lanAuto: true });
        self.applyLanOnline();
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
    var self = this;
    var code = e.currentTarget.dataset.code;
    var name = e.currentTarget.dataset.name || code;
    relay.setDeviceCode(code);
    relay.setMock(false);
    this.setData({ chosenCode: code, code: code, connectedName: name, mock: false });

    wx.showLoading({ title: '检查电脑…' });
    link.check(true).then(function (st) {
      if (relay.getDeviceCode() !== code) { wx.hideLoading(); return; }
      if (!st.online) {
        wx.hideLoading();
        // 卡片立刻翻成离线（不靠下一次轮询）
        var ds = [];
        var cur = self.data.myDevices || [];
        for (var i = 0; i < cur.length; i++) {
          var c = {};
          for (var k in cur[i]) c[k] = cur[i][k];
          if (c.deviceCode === code) { c.online = false; c.pending = false; }
          ds.push(c);
        }
        self.setData({ devices: ds, myDevices: ds, online: false });
        wx.showModal({
          title: '电脑离线',
          content: (st.reason || '这台电脑当前不在线') + '。先启动电脑上的 kuaichuan.exe 再打开。',
          showCancel: false,
          confirmText: '知道了'
        });
        return;
      }
      self._enterDevice(code);
    }).catch(function () {
      wx.hideLoading();
      wx.showToast({ title: '连不上电脑，请检查网络', icon: 'none' });
    });
  },

  // 确认在线后的实际进入路径（原先 chooseDevice 里的认领/复用逻辑）
  _enterDevice: function (code) {
    var self = this;
    // 已归属的设备复用有效会话，不把“选中”当作一次新认领。
    if (relay.cloudToken() && this.data.myDevices.some(function (d) { return d.deviceCode === code && d.mine; })) {
      wx.hideLoading();
      this._configuring = false;
      wx.setStorageSync(SETUP_KEY, true);
      this.setData({ stage: 'home', hint: '' });
      return this.refresh();
    }
    wx.showLoading({ title: '正在连接…' });
    var user = require('../../utils/user.js');
    var bindWhy = '';
    user.ensureLogin().then(function () {
      return relay.claimDevice(code, self.data.confirmCode || '');
    }).catch(function (e) {
      // 绑定失败（设备已被别人绑、确认码不对）不阻塞进入，但必须让用户知道，
      // 否则这台电脑永远不进「我的设备」，下次打开又得重新配对。
      bindWhy = (e && e.message) || String(e);
    }).then(function () {
      wx.hideLoading();
      wx.setStorageSync(SETUP_KEY, true);
      self._configuring = false;
      self.setData({
        testing: false, stage: 'home',
        hint: bindWhy ? ('已连上，但没绑到账号：' + bindWhy) : ''
      });
      self.refresh();
    });
  },

  onCode: function (e) {
    var v = (e.detail.value || '').trim();
    this.setData({ code: v, chosenCode: v });
  },

  onConfirmCode: function (e) {
    this.setData({ confirmCode: (e.detail.value || '').trim() });
  },

  testConnection: function () {
    var self = this;
    var code = (this.data.chosenCode || this.data.code || '').trim();
    if (!code && !this.data.mock) {
      this.setData({ hint: '先填配对码（电脑端控制台「配对码」那一串）' });
      return;
    }
    this.setData({ testing: true, hint: '正在给电脑发一条测试命令…' });

    // 模拟模式：直接成功
    if (self.data.mock) {
      wx.setStorageSync(SETUP_KEY, true);
      setTimeout(function () {
        self.setData({ testing: false, stage: 'home', online: false, connectedName: '模拟模式' });
      }, 600);
      return;
    }

    // 真实模式：发一条 echo，等电脑回话——这才是真的连通测试
    // 带 confirmCode：设备还没归属时云端靠它判断「这人手里有确认码」，否则会死锁
    // 云端中继直连：先用配对码换会话令牌，再发一条 echo 让电脑回话
    relay.cloudClaim(code, this.data.confirmCode || '').then(function () {
      relay.setDeviceCode(code);
      // 认领成功后顺手把电脑自报的局域网地址捞回来：下一轮直接在同一个 WiFi 里跑，
      // 不用再让人手打 192.168.x.x（exe 的网关心跳里本来就带着 lanIp/lanPort）。
      return relay.call('devices').then(function (d) {
        var list = (d && d.list) || [];
        for (var i = 0; i < list.length; i++) {
          if (list[i].deviceCode === code && list[i].lanIp) {
            var host = list[i].lanIp + ':' + (list[i].lanPort || 8765);
            net.setLanHost(host);
            // 认领成功 = 这个码就是当前电脑的码，令牌直接对齐（以前是 || code，
            // 留着换码前的旧值，直连必 401 token mismatch）
            net.setLanToken(code);
            relay.setDeviceCode(code);
            // 以前这里会 cloudForget() 把云端令牌丢掉「省额度」，代价是局域网一旦不通
            // （exe 只监听 127.0.0.1、换了 WiFi、防火墙拦了）就彻底没有退路，
            // 直接掉进云函数报错。现在保留令牌：run() 仍然局域网优先，失败自动回云端。
            break;
          }
        }
        return null;
      }).catch(function () { return null; });
    }).then(function () {
      return relay.run('echo kc-ping', self.data.confirmCode || '');
    }).then(function (rec) {
      self.finishTest(rec, code);
    }).catch(function (err) {
      self.setData({ testing: false, hint: '云端连不上：' + ((err && err.message) || err) });
    });
  },

  finishTest: function (rec, code) {
    var self = this;
    var tries = 0;
    var timer = setInterval(function () {
      tries++;
      var r = relay.getRecord(rec.id) || rec;
      if (r.status === 'done') {
        clearInterval(timer);
        wx.setStorageSync(SETUP_KEY, true);
        // 配对成功就把这台电脑绑到当前账号名下，之后只在自己这里可见。
        // 绑定失败必须说出来 —— 以前这里 catch 是空的，云端没绑上界面照样显示「已连接」，
        // 用户以为好了，下次进来设备又不见了。
        var user = require('../../utils/user.js');
        var bound = false;
        var bindWhy = '';
        user.ensureLogin().then(function () {
          return relay.claimDevice(code, self.data.confirmCode || '');
        }).then(function () {
          bound = true;
        }).catch(function (e) {
          bindWhy = (e && e.message) || String(e);
        }).then(function () {
          self.setData({
            testing: false,
            stage: 'home',
            connectedName: self.data.connectedName || ('电脑 ' + code),
            hint: bound ? '' : ('已连上，但没绑到账号：' + bindWhy)
          });
          // echo 通过只证明「那一刻通」，进主页后再真判一次，
          // 让在线状态和终端页看到的是同一份事实。
          self.syncOnline(true);
        });
      } else if (r.status === 'error' || r.status === 'timeout' || tries > 25) {
        clearInterval(timer);
        // 别再统一吞成「没回话」了 —— 云端拒绝、云函数报错、超时是三种完全不同的故障，
        // 具体原因一直在 rec.stderr 里，直接摊给用户看，省得来回猜。
        var why = (r.stderr || '').trim();
        if (!why) {
          why = r.status === 'timeout' || tries > 25
            ? '等了 20 秒没有电脑回应，确认电脑端 kuaichuan.exe 在跑'
            : '电脑没回话（原因未知）';
        }
        self.setData({
          testing: false,
          hint: '✗ ' + why
        });
      }
    }, 800);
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
