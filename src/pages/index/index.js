var relay = require('../../utils/relay.js');
var net = require('../../utils/net.js');

var SETUP_KEY = 'kc_setup_done';

Page({
  data: {
    stage: 'setup',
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
    myDevices: []
  },

  onLoad: function (options) {
    // 退到未登录态时，先让用户选登录方式
    var user = require('../../utils/user.js');
    if (user.isSignedOut() || !user.isLoggedIn()) {
      wx.reLaunch({ url: '/pages/login/login' });
      return;
    }
    this.loginUser();
    var code = relay.getDeviceCode();
    var done = wx.getStorageSync(SETUP_KEY) === true;
    var savedShell = wx.getStorageSync('kc_shell') || 'gitbash';
    var savedLabel = { gitbash: 'Git Bash', cmd: 'CMD', powershell: 'PowerShell' }[savedShell] || savedShell;
    var pick = !!(options && options.new);
    this.setData({
      code: code,
      chosenCode: code,
      mock: relay.isMock(),
      shell: savedShell,
      shellLabel: savedLabel,
      pickMode: pick,
      stage: done && code ? 'home' : 'setup'
    });
    this.loadSessions();
    this.loadLan();
    this.refresh();
    this.startWatch();
    var self = this;
    relay.cloudProbe().then(function (r) {
      self.setData({ cloudMsg: (r.ok ? '' : '✗ ') + r.msg });
    });
  },

  // ---- 窗口列表 ----
  loadSessions: function () {
    var s = wx.getStorageSync('kc_sessions');
    if (!Array.isArray(s)) s = [];
    this.setData({ sessions: s });
  },

  openSession: function (e) {
    var id = e.currentTarget.dataset.id;
    var type = e.currentTarget.dataset.type || 'terminal';
    wx.redirectTo({ url: '/pages/' + type + '/' + type + '?sid=' + id });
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
    wx.redirectTo({ url: '/pages/' + type + '/' + type + '?sid=' + item.id });
  },

  pickNewTerminal: function () { this.newWindow('terminal'); },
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
    net.stopLanWatch();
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
      if (ok === self.data.lanOk) return;
      self.setData({ lanOk: ok });
    });
    net.startLanWatch(5000);
  },

  onShow: function () {
    this.loginUser();
    if (this.data.stage === 'home') this.refresh();
    else this.loadMyDevices();
    // 从 shell 选择页返回时同步显示
    var saved = wx.getStorageSync('kc_shell') || 'gitbash';
    var label = { gitbash: 'Git Bash', cmd: 'CMD', powershell: 'PowerShell' }[saved] || saved;
    if (saved !== this.data.shell || label !== this.data.shellLabel) {
      this.setData({ shell: saved, shellLabel: label });
    }
  },

  // 「配置连接」页要显示的：我名下已经配过的电脑
  loadMyDevices: function () {
    var self = this;
    relay.listDevices().then(function (list) {
      self.setData({ myDevices: list || [] });
    }).catch(function () {
      self.setData({ myDevices: [] });
    });
  },

  goAddDev: function () { this.setData({ stage: 'add' }); },

  backSetup: function () { this.setData({ stage: 'setup' }); },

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
      routeLabel: route === 'lan' ? '局域网直连' : '云端中转'
    });
  },

  onLanHost: function (e) {
    var net = require('../../utils/net.js');
    net.setLanHost(e.detail.value);
    this.setData({ lanHost: e.detail.value, lanOk: false });
  },

  onLanToken: function (e) {
    var net = require('../../utils/net.js');
    net.setLanToken(e.detail.value);
    this.setData({ lanToken: e.detail.value });
  },

  toggleLanManual: function () {
    this.setData({ lanManual: !this.data.lanManual });
  },
  testLan: function () {
    var self = this;
    var net = require('../../utils/net.js');
    if (!net.getLanHost()) {
      this.setData({ hint: '先填电脑的局域网地址，例如 192.168.1.10:8765' });
      return;
    }
    this.setData({ lanTesting: true, hint: '正在探测 ' + net.lanBase() + ' …' });
    net.probeLan().then(function (ok) {
      self.setData({
        lanTesting: false,
        lanOk: ok,
        lanAuto: false,
        hint: ok ? '局域网直连可用：同 WiFi 下会自动走本地' : '探测失败，检查地址、令牌和防火墙'
      });
    });
  },
  refresh: function () {
    var self = this;
    var user = require('../../utils/user.js');
    relay.listDevices().then(function (list) {
      var chosen = self.data.chosenCode || relay.getDeviceCode();
      var hit = null;
      for (var i = 0; i < list.length; i++) if (list[i].deviceCode === chosen) hit = list[i];

      // 曾经连上、现在名下没有它了 = 被解绑（或被别的账号接手）。
      // 光看列表是「0 台」不够，本地还存着配对码和局域网地址，
      // 不清掉的话首页照样显示在线、照样能直连——解绑等于没生效。
      if (!hit && chosen && self.data.stage === 'home') {
        try {
          wx.removeStorageSync('kc_device_code');
          net.setLanHost('');
          net.setLanToken('');
        } catch (e) {}
        self.setData({
          stage: 'setup',
          online: false,
          connectedName: '',
          agentCount: 0,
          chosenCode: '',
          code: '',
          lanOk: false,
          lanAuto: false,
          hint: '这台电脑已经解绑了，重新用配对码接入'
        });
        return;
      }

      self.setData({
        devices: list,
        online: !!hit,
        connectedName: hit ? (hit.name || hit.deviceCode) : '',
        agentCount: (hit && hit.agents) ? hit.agents.length : 0,
        hint: list.length ? '' : '没发现电脑'
      });
      // 顺手试一下能不能直连局域网，通了就自动配上，不用用户填地址
      self.autoLan(list);
      // 名下没有电脑时，看看云端有没有「等着认领」的：有就自动接上
      if (!list.length && !self._autoClaiming) self.autoClaim();
    });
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
          chosenCode: code, code: code, online: true,
          connectedName: d.name || code, mock: false,
          hint: '已自动接入：' + (d.name || code)
        });
        wx.showToast({ title: '已自动接入电脑', icon: 'success' });
        return relay.listDevices().then(function (list) {
          self.setData({
            devices: list,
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
  // 点设备卡片 = 直接进，不用再填配对码、也不用再点测试连接
  chooseDevice: function (e) {
    var self = this;
    var code = e.currentTarget.dataset.code;
    var name = e.currentTarget.dataset.name || code;
    relay.setDeviceCode(code);
    relay.setMock(false);
    this.setData({ chosenCode: code, code: code, online: true, connectedName: name, mock: false });

    // 直接绑定到当前账号并进主页；联网校验交给后台，不挡路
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
    relay.setDeviceCode(v);
  },

  onConfirmCode: function (e) {
    this.setData({ confirmCode: (e.detail.value || '').trim() });
  },

  testConnection: function () {
    var self = this;
    var code = (this.data.chosenCode || this.data.code || '').trim();
    if (!code && !this.data.mock) {
      this.setData({ hint: '先填配对码（电脑端窗口里显示的 6 位数字）' });
      return;
    }
    this.setData({ testing: true, hint: '正在给电脑发一条测试命令…' });
    if (code) relay.setDeviceCode(code);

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
    relay.run('echo kc-ping', this.data.confirmCode || '').then(function (rec) {
      self.finishTest(rec, code);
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
            online: true,
            connectedName: self.data.connectedName || ('电脑 ' + code),
            hint: bound ? '' : ('已连上，但没绑到账号：' + bindWhy)
          });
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
    wx.removeStorageSync(SETUP_KEY);
    this.setData({ stage: 'setup' });
    this.loadLan();
    this.refresh();
  },

  goTerminal: function () { wx.navigateTo({ url: '/pages/terminal/terminal' }); },
  goAgent: function () { wx.navigateTo({ url: '/pages/agent/agent' }); },
  goShell: function () { wx.navigateTo({ url: '/pages/shell/shell' }); },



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
