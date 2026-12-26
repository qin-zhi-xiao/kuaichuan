const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function load(file, mocks, wx = {}) {
  let definition;
  const context = {
    require: name => {
      const key = path.basename(name, '.js');
      if (!mocks[key]) throw new Error('unexpected dependency ' + name);
      return mocks[key];
    },
    wx, Page: value => { definition = value; },
    Component: value => { definition = value; },
    setTimeout, clearTimeout, Uint8Array, ArrayBuffer, Promise, Date
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', file), 'utf8'), context, { filename: file });
  const instance = Object.assign({}, definition, definition.methods || {});
  instance.data = Object.assign({}, definition.data);
  instance.setData = patch => Object.assign(instance.data, patch);
  return instance;
}

// Run the actual device-list and refresh code against isolated WeChat storage.
function pairing(request) {
  const saved = { kc_cloud_token:'session-1', kc_device_code:'111111', kc_setup_done:true,
    kc_lan_host:'192.0.2.1:8765', kc_lan_token:'111111' };
  const wx = {
    getStorageSync:k=>saved[k], setStorageSync:(k,v)=>{saved[k]=v;},
    removeStorageSync:k=>{delete saved[k];}, request
  };
  const mocks = {user:{}, link:{
    invalidate() {}, fresh: d => !!d && !!Number(d.lastSeen) && Date.now() - Number(d.lastSeen) < 75000,
    rememberName() {}, savedName: () => '', localBound: () => false,
    localState: () => ({ bound: true, code: saved.kc_device_code || '', name: '' }),
    localDevices: () => []
  }};
  for (const name of ['net','relay']) {
    const module = {exports:{}};
    vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../src/utils',name+'.js'),'utf8'), {
      module, wx, require:p=>mocks[path.basename(p,'.js')], setTimeout, clearTimeout,
    });
    mocks[name] = module.exports;
  }
  const page = load('src/pages/index/index.js', mocks, wx);
  Object.assign(page.data, {stage:'home',chosenCode:'111111',connectedName:'test PC'});
  page.syncOnline = () => {};
  page.autoLan = () => {};
  return {page,saved,relay:mocks.relay,net:mocks.net};
}

test('offline, expired session, incomplete and empty list do not erase pairing', async () => {
  for (const request of [
    r=>r.fail({errMsg:'offline'}),
    r=>r.success({statusCode:401,data:{ok:false,error:'unauthorized'}}),
    r=>r.success({statusCode:200,data:{ok:true}}),
    r=>r.success({statusCode:200,data:{ok:true,list:[],state:'unknown'}}),
    r=>r.success({statusCode:200,data:{ok:true,list:[],state:'bound'}})
  ]) {
    const {page,saved}=pairing(request);
    const before={...saved};
    await page.refresh();
    assert.deepEqual(saved,before);
    assert.equal(page.data.stage,'home');
    assert.match(page.data.hint,/保留配对/);
  }
});

test('reopening restores an existing paired device without a new claim', async () => {
  const calls=[];
  const {page}=pairing(r=>{
    calls.push(r.data.action);
    r.success({statusCode:200,data:{ok:true,list:[{deviceCode:'111111',mine:true,name:'PC'}]}});
  });
  page.data.stage='setup';
  page._restoreDevice=true;
  await page.refresh();
  assert.equal(page.data.stage,'home');
  assert.equal(page.data.connectedName,'PC');
  assert.deepEqual(calls,['devices']);
});

test('only an explicit revocation for the same session clears device and LAN data', async () => {
  for (const switched of [false,true]) {
    let reply;
    const {page,saved}=pairing(r=>{
      if (r.data.action==='devices') return r.success({data:{ok:true,list:[]}});
      reply = ()=>r.success({data:{ok:true,state:'revoked'}});
    });
    const pending=page.refresh();
    await new Promise(resolve=>setImmediate(resolve));
    if (switched) saved.kc_cloud_token='session-2';
    reply();
    await pending;
    assert.equal(!!saved.kc_device_code,switched);
    assert.equal(!!saved.kc_lan_host,switched);
    assert.equal(!!saved.kc_lan_token,switched);
    assert.equal(!!saved.kc_cloud_token,switched);
    assert.equal(page.data.stage,switched?'home':'setup');
  }
});

test('a delayed LAN probe cannot restore an explicitly removed device', async () => {
  let respond;
  const {net,relay,saved}=pairing(r=>{
    if (r.data?.action==='device_remove') return r.success({data:{ok:true}});
    respond=()=>r.success({statusCode:200,data:{ok:true}});
  });
  const pending=net.autoDiscover([{deviceCode:'111111',lanIp:'192.0.2.2',lanPort:8765}]);
  await relay.deviceRemove('111111');
  respond();
  assert.equal(await pending,'');
  assert.equal(saved.kc_lan_host,'');
  assert.equal(saved.kc_lan_token,'');
});

test('terminal sends sid on snapshot, SSE and both input transports', async () => {
  const requests = [];
  const operations = [];
  let stream;
  const net = {
    lanBase: () => 'http://localhost:8765',
    getLanToken: () => 'test',
    lanRequest: async (...args) => { requests.push(args); return { sessionProtocol: 1, seq: 5, screen: 'hello' }; }
  };
  const relay = { getDeviceCode: () => '111111', termOperation: async (...args) => operations.push(args) };
  const wx = {
    request: options => {
      stream = { options, abort() { options.complete(); }, onChunkReceived() {} };
      return stream;
    }
  };
  const page = load('src/pages/terminal/terminal.js', { net, relay, link: {} }, wx);
  page.data.sid = 'test_tab';
  page.alive = true;
  page.epoch = 1;
  page.paint = () => {};
  page.connectLan();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(requests[0][0], '/screen?sid=test_tab');
  assert.match(stream.options.url, /\/events\?sid=test_tab&since=5$/);
  page.cloudMode = false;
  await page.write('echo hi\r');
  assert.equal(requests[1][2].sid, 'test_tab');
  page.cloudMode = true;
  await page.write('echo hi\r');
  assert.equal(operations[0][0], 'input');
  assert.equal(operations[0][1], 'test_tab');
  let scheduled = false;
  page.scheduleReconnect = () => { scheduled = true; };
  page.closeStream();
  assert.equal(scheduled, false, 'intentional abort must not start a reconnect loop');
});

test('late snapshot from an earlier connection is discarded', async () => {
  let resolveRequest;
  const net = { lanBase: () => '', lanRequest: () => new Promise(r => { resolveRequest = r; }) };
  const page = load('src/pages/terminal/terminal.js', { net, relay: {}, link: {} });
  page.alive = true;
  page.epoch = 1;
  let painted = false;
  page.paint = () => { painted = true; };
  page.connectLan();
  page.epoch = 2;
  resolveRequest({ sessionProtocol: 1, seq: 1, screen: 'stale' });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(painted, false);
});

test('closing a cloud terminal waits for acknowledgement and keeps failed tabs', async () => {
  let tabs = [{ type: 'terminal', id: 'test_tab', title: 'test' }];
  let rejectClose;
  const wx = {
    getStorageSync: () => tabs,
    setStorageSync: (key, value) => { tabs = value; },
    removeStorageSync() {}, showToast() {}, redirectTo() {}
  };
  const operations = [];
  const page = load('src/components/kctabs/kctabs.js', {
    link: {}, net: { pick: async () => 'cloud' },
    relay: { termOperation: (...args) => {
      operations.push(args);
      return new Promise((resolve, reject) => { rejectClose = reject; });
    }}
  }, wx);
  page.data.active = 'terminal:test_tab';
  const closing = page.closeTab({ currentTarget: { dataset: { id: 'test_tab' } } });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(tabs.length, 1);
  assert.deepEqual(operations[0], ['close', 'test_tab']);
  rejectClose(new Error('offline'));
  await closing;
  assert.equal(tabs.length, 1);
  assert.equal(page.closing, false);
});

test('shell picker applies the choice only to the newly created session', async () => {
  let tabs = [];
  const calls = [];
  const page = load('src/pages/shell/shell.js', {
    relay: {}, link: { check: async () => ({ online: true, mode: 'lan' }) },
    net: { lanRequest: async (...args) => { calls.push(args); } }
  }, {
    getStorageSync: () => tabs,
    setStorageSync: (key, value) => { if (key === 'kc_sessions') tabs = value; },
    redirectTo() {}
  });
  page.pick({ currentTarget: { dataset: { shell: 'cmd' } } });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls[0][0], '/shell');
  assert.equal(calls[0][2].shell, 'cmd');
  assert.ok(calls[0][2].sid.startsWith('s'));
  assert.equal(tabs[0].id, calls[0][2].sid);
});

test('bound device whose heartbeat expired reports offline with its name', async () => {
  const saved = { kc_cloud_token: 'session-1', kc_device_code: '111111', kc_setup_done: true, kc_bound_name: 'PC' };
  const wx = { getStorageSync: k => saved[k], setStorageSync: (k, v) => { saved[k] = v; } };
  const relay = {
    cloudToken: () => saved.kc_cloud_token, getDeviceCode: () => saved.kc_device_code,
    listDevices: () => Promise.resolve([{ deviceCode: '111111', name: 'PC', lastSeen: Date.now() - 120000 }])
  };
  const net = { getLanHost: () => '', probeLan: () => Promise.resolve(false), onChange() {} };
  const mod = { exports: {} };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../src/utils/link.js'), 'utf8'), {
    module: mod, wx, Date, Number, String, Promise, setTimeout, clearTimeout,
    require: p => (path.basename(p, '.js') === 'net' ? net : relay)
  });
  const link = mod.exports;
  const st = await link.check(true);
  assert.equal(st.online, false);
  assert.equal(st.bound, true);
  assert.equal(st.name, 'PC');
  assert.match(st.reason, /离线/);
});

test('fresh heartbeat is still online, and unknown device without pairing is not bound', async () => {
  const saved = { kc_cloud_token: 'session-1', kc_device_code: '111111', kc_setup_done: true };
  const wx = { getStorageSync: k => saved[k], setStorageSync: (k, v) => { saved[k] = v; } };
  let list = [{ deviceCode: '111111', name: 'PC', lastSeen: Date.now() }];
  const relay = {
    cloudToken: () => saved.kc_cloud_token, getDeviceCode: () => saved.kc_device_code,
    listDevices: () => Promise.resolve(list)
  };
  const net = { getLanHost: () => '', probeLan: () => Promise.resolve(false), onChange() {} };
  const mod = { exports: {} };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../src/utils/link.js'), 'utf8'), {
    module: mod, wx, Date, Number, String, Promise, setTimeout, clearTimeout,
    require: p => (path.basename(p, '.js') === 'net' ? net : relay)
  });
  const link = mod.exports;
  let st = await link.check(true);
  assert.equal(st.online, true);
  assert.equal(st.bound, true);

  // 解绑后（标记与配对码都被清掉）列表里又没有这台：不能再冒充已绑定
  delete saved.kc_setup_done;
  saved.kc_device_code = '';
  list = [];
  relay.getDeviceCode = () => '';
  st = await link.check(true);
  assert.equal(st.online, false);
  assert.equal(st.bound, false);
});

test('localDevices shows cached/known bound device offline immediately without network', async () => {
  const saved = {
    kc_cloud_token: 'session-1', kc_device_code: '222222', kc_setup_done: true,
    kc_bound_name: '书房电脑',
    kc_devices_cache: { at: Date.now(), list: [{ deviceCode: '222222', name: '书房电脑', lastSeen: Date.now() - 120000 }] }
  };
  const wx = { getStorageSync: k => saved[k], setStorageSync: (k, v) => { saved[k] = v; } };
  const relay = {
    cloudToken: () => saved.kc_cloud_token, getDeviceCode: () => saved.kc_device_code,
    cachedList: () => (saved.kc_devices_cache && saved.kc_devices_cache.list) || [],
    listDevices: () => Promise.reject(new Error('offline'))
  };
  const net = { getLanHost: () => '', probeLan: () => Promise.resolve(false), onChange() {} };
  const mod = { exports: {} };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../src/utils/link.js'), 'utf8'), {
    module: mod, wx, Date, Number, String, Promise, setTimeout, clearTimeout,
    require: p => (path.basename(p, '.js') === 'net' ? net : relay)
  });
  const link = mod.exports;
  const out = link.localDevices();
  assert.equal(out.length, 1);
  assert.equal(out[0].deviceCode, '222222');
  assert.equal(out[0].name, '书房电脑');
  assert.equal(out[0].online, false);
  assert.equal(out[0].pending, undefined);

  // 没有任何缓存，但有本地绑定痕迹：立刻给一张「检测中…」占位卡
  delete saved.kc_devices_cache;
  const out2 = link.localDevices();
  assert.equal(out2.length, 1);
  assert.equal(out2[0].pending, true);
  assert.equal(out2[0].name, '书房电脑');
});
