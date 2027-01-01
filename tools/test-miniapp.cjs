const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function localWork(wx) {
  const module = {exports:{}};
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../src/utils/work.js'),'utf8'), { module, wx });
  return module.exports;
}

function workspaceFixture() {
  const saved = {kc_user:{uid:'student'},kc_device_code:'first'};
  const events = [];
  const wx = {
    getStorageSync:key=>structuredClone(saved[key]),
    setStorageSync:(key,v)=>{saved[key]=structuredClone(v);},
    removeStorageSync:key=>{delete saved[key];},
    showActionSheet:options=>events.push(options), showModal:options=>events.push(options),
    showToast:options=>events.push(options),setClipboardData:options=>events.push(options)
  };
  const work = localWork(wx);
  const replies = [];
  const mocks = {work, net:{}, link:{localState:()=>({bound:true})},
    relay:{agentAsk:()=>new Promise((resolve,reject)=>replies.push({resolve,reject}))}};
  function open(sid='a1') {
    const page=load('src/pages/agent/agent.js',mocks,wx);
    page.loadCtrl=page.scrollEnd=page.loadAgents=page.refreshMode=page.refreshPush=()=>{};
    page.onLoad({sid});
    page.data.online=true;
    if (!page.data.currentAgent) page.pickAgent(tap({name:'Example'}));
    return page;
  }
  function center(options={}) {
    const page=load('src/pages/tasks/tasks.js',mocks,wx);
    page.onLoad(options);
    page.onShow();
    return page;
  }
  return {saved,wx,work,events,replies,open,center,mocks};
}
function tap(dataset) {return {currentTarget:{dataset}};}
function input(value) {return {detail:{value}};}

test('first upgrade adopts old chats and tabs only for the original user and computer', () => {
  const {saved,work}=workspaceFixture();
  saved.kc_sessions=[{id:'one'}];
  saved.kc_chats=[{id:'old',messages:[]}];
  work.migrate();
  const first=work.space();
  assert.equal(work.tabs(first)[0].id,'one');
  saved.kc_device_code='second';
  work.migrate();
  assert.equal(work.tabs(work.space()).length,0);
  assert.equal(work.chats(work.space()).length,0);
  work.setTabs(work.space(),[{id:'two'}]);
  saved.kc_device_code='first';
  saved.kc_user.uid='someone-else';
  assert.equal(work.chats(work.space()).length,0);
  saved.kc_user.uid='student';
  assert.equal(work.chats(work.space())[0].id,'old');
  assert.equal(work.tabs(work.space())[0].id,'one');
});

test('drafts and selected conversation survive switching tabs, new conversations and unload', t => {
  const {open,work}=workspaceFixture();
  work.setTabs(work.space(),[{id:'a1',type:'agent'},{id:'a2',type:'agent'}]);
  const page=open();
  page.onInput(input('原草稿'));
  page.newChat();
  assert.equal(page.data.draft,'');
  page.onInput(input('第二条'));
  const id=page.data.currentId;
  page.onUnload();
  const second=open('a2');
  assert.equal(second.data.draft,'');
  second.onUnload();
  const back=open();
  t.after(()=>back.onUnload());
  assert.equal(back.data.currentId,id);
  assert.equal(back.data.draft,'第二条');
  back.switchChat(tap({id:'a1'}));
  assert.equal(back.data.draft,'原草稿');
});

test('late replies update only the originating task, preserving the next draft and unread marker', async t => {
  const {work,open,replies,center}=workspaceFixture();
  const page=open();
  t.after(()=>page.onUnload());
  page.onInput(input('整理笔记'));
  const pending=page.send();
  assert.equal(page.data.busy,true);
  page.onInput(input('下一句'));
  page.send();
  assert.equal(replies.length,1);
  page.newChat();
  page.onInput(input('这条不能被覆盖'));
  const tasks=center();
  t.after(()=>tasks.onUnload());
  assert.equal(tasks.data.stats.running,1);
  replies[0].resolve({mode:'lan',ok:true,reply:'第一份笔记'});
  await pending;
  assert.equal(page.data.messages.length,0);
  assert.equal(page.data.draft,'这条不能被覆盖');
  assert.equal(tasks.data.stats.done,1);
  assert.equal(tasks.data.stats.unread,1);
  assert.equal(tasks.data.rows[0].result,'第一份笔记');
  page.switchChat(tap({id:'a1'}));
  assert.equal(tasks.data.stats.unread,0);
  assert.equal(page.data.draft,'下一句');
  assert.equal(page.data.messages[1].text,'第一份笔记');
  assert.equal(work.chats(work.space()).length,2);
});

test('failed versus uncertain delivery; report and search stay local and do not re-send', async t => {
  const {open,replies,center,events}=workspaceFixture();
  const page=open();
  t.after(()=>page.onUnload());
  for (const [i,reason] of ['格式有误','request:fail timeout'].entries()) {
    page.onInput(input('第'+i+'条'));
    const sent=page.send();
    replies[i].reject(Error(reason));
    await sent;
  }
  const tasks=center();
  t.after(()=>tasks.onUnload());
  assert.equal(tasks.data.stats.failed,1);
  assert.equal(tasks.data.stats.unknown,1);
  tasks.filter(tap({filter:'失败'}));
  assert.equal(tasks.data.rows.length,1);
  tasks.search(input('格式'));
  assert.equal(tasks.data.rows[0].text,'第0条');
  tasks.section(tap({index:2}));
  assert.match(tasks.data.report,/待核实（1）/);
  assert.match(tasks.data.report,/失败（1）/);
  tasks.copyReport();
  events.pop().success({confirm:true});
  assert.equal(events.pop().data,tasks.data.report);
  assert.equal(replies.length,2);
});

test('message favorites, editing and conversation menus preserve drafts and honor delete cancellation', async t => {
  const {open,replies,center,events,work}=workspaceFixture();
  const page=open();
  t.after(()=>page.onUnload());
  page.onInput(input('摘录'));
  const sent=page.send();
  replies[0].resolve({ok:true,mode:'lan',reply:'摘要'});
  await sent;
  const prompt=tap({id:page.data.messages[0].id});
  page.messageMenu(prompt);
  events.pop().success({tapIndex:1});
  const tasks=center({history:1});
  t.after(()=>tasks.onUnload());
  tasks.favorites();
  assert.equal(tasks.data.rows.length,1);
  assert.equal(tasks.data.rows[0].text,'摘录');
  page.messageMenu(prompt);
  events.pop().success({tapIndex:2});
  assert.equal(page.data.draft,'摘录');
  assert.equal(replies.length,1);
  const menu=n=>{
    page.chatMenu(tap({id:'a1'}));
    events.pop().success({tapIndex:n});
  };
  menu(0);
  events.pop().success({confirm:true,content:'读书笔记'});
  menu(1);
  assert.equal(page.data.chatRows[0].pinned,true);
  assert.equal(page.data.chatRows[0].name,'读书笔记');
  menu(2);
  assert.notEqual(page.data.currentId,'a1');
  page.toggleArchive();
  assert.equal(page.data.chatRows[0].id,'a1');
  menu(2);
  page.switchChat(tap({id:'a1'}));
  menu(3);
  events.pop().success({confirm:false});
  assert.ok(work.find(work.chats(work.space()),'a1'));
  menu(3);
  events.pop().success({confirm:true});
  assert.equal(tasks.data.rows.length,0);
});

test('a restart leaves unfinished jobs unconfirmed, not completed; previous days are excluded', () => {
  const {open,work,wx}=workspaceFixture();
  const page=open();
  const id=work.space();
  const job=work.begin(id,'a1','未完','10:00');
  page.onUnload();
  const fresh=localWork(wx);
  const rows=fresh.tasks(fresh.chats(id));
  assert.equal(rows[0].state,'unknown');
  assert.equal(fresh.running(fresh.chats(id)[0]),false);
  assert.doesNotMatch(work.report(rows,'2000-01-01'),/未完/);
  assert.equal(work.remove(id,'a1'),false);
  assert.equal(work.record(job,null,'unknown'),true);
  assert.equal(work.record(job,null,'done'),false);
});

test('clearing all local workspaces prevents late writes after a reset', async () => {
  const {page,work,saved,user}=pairing();
  const first=work.space();
  work.edit(first,'a',c=>{c.agent='test';},true);
  const pending=work.begin(first,'a','before reset','11:00');
  saved.kc_device_code='other';
  work.setTabs(work.space(),[{id:'tab'}]);
  page.loadSessions();
  user.resetToLoggedOut();
  assert.equal(work.record(pending,{text:'late'},'done'),false);
  assert.deepEqual(saved,{kc_signed_out:true});
});

test('reopened window sees its in-flight reply and does not acquire a false unread badge', async t => {
  const {open,replies,work}=workspaceFixture();
  const first=open();
  first.onInput(input('对话一'));
  const sent=first.send();
  first.onUnload();
  const reopened=open();
  t.after(()=>reopened.onUnload());
  assert.equal(reopened.data.busy,true);
  reopened.onInput(input('正在编辑下一条'));
  replies[0].resolve({mode:'lan',ok:true,reply:'收到'});
  await sent;
  assert.equal(reopened.data.busy,false);
  assert.equal(reopened.data.messages[1].text,'收到');
  assert.equal(reopened.data.draft,'正在编辑下一条');
  assert.equal(work.tasks(work.chats(work.space()))[0].unread,false);
});

test('temporary local write failure does not send or discard the pending draft', t => {
  const {work,open,wx,replies,events}=workspaceFixture();
  const page=open();
  t.after(()=>page.onUnload());
  const write=wx.setStorageSync;
  wx.setStorageSync=()=>{throw Error('quota');};
  page.onInput(input('还不能丢'));
  page.send();
  assert.equal(replies.length,0);
  assert.equal(page.data.draft,'还不能丢');
  assert.match(events.pop().title,/保存失败/);
  assert.equal(page.data.busy,false);
  wx.setStorageSync=write;
  page.onHide();
  assert.equal(work.chats(work.space())[0].draft,'还不能丢');
});

test('verified unbinding detaches only that computer, even if a pairing code gets reused', () => {
  const {work,relay,saved}=pairing();
  const old=work.space();
  work.edit(old,'one',c=>{c.draft='private';},true);
  const job=work.begin(old,'one','test','10:00');
  assert.ok(relay.forgetReleased('111111','session-1'));
  assert.equal(JSON.stringify(saved.kc_local_spaces).includes('111111'),false);
  saved.kc_device_code='111111';
  assert.notEqual(work.space(),old);
  assert.equal(work.record(job,{text:'late'},'done'),false);
  assert.equal(work.chats(work.space()).length,0);
});

test('event history keeps partial output but requires an explicit result for completion', t => {
  const {open,work}=workspaceFixture();
  const page=open();
  t.after(()=>page.onUnload());
  const space=work.space();
  page._stream=work.begin(space,'a1','提问','10:01');
  page.onAgentEvent({type:'assistant',message:{content:[{type:'text',text:'内容'}]}});
  assert.equal(work.tasks(work.chats(space))[0].state,'running');
  page.onAgentEvent({type:'result',result:'内容',is_error:false});
  assert.equal(work.tasks(work.chats(space))[0].state,'done');
  assert.equal(page.data.messages.length,2);
  page._stream=work.begin(space,'a1','下一条','10:02');
  page.onHide();
  const stats=work.summary(work.tasks(work.chats(space)));
  assert.equal(stats.unknown,1);
  assert.equal(stats.done,1);
  assert.equal(stats.unread,1);
});

test('task search, full copy and daily report preserve all parts of a reply', t => {
  const {work,center,events}=workspaceFixture();
  const id=work.space();
  work.edit(id,'chat',c=>{c.agent='Example';},true);
  const job=work.begin(id,'chat','今天做了什么？','09:00');
  work.record(job,{role:'ai',text:'校对第一章',time:'09:01'});
  work.record(job,{role:'ai',text:'补上了目录',time:'09:02'},'done');
  const tasks=center();
  t.after(()=>tasks.onUnload());
  tasks.search(input('第一章'));
  assert.equal(tasks.data.rows.length,1);
  const row=tasks.data.rows[0];
  tasks.copy(tap({key:row.key,index:0}));
  assert.equal(events.pop().data,'今天做了什么？\n\n校对第一章\n\n补上了目录');
  tasks.section(tap({index:2}));
  assert.match(tasks.data.report,/校对第一章.*补上了目录/);
});

test('actions stay attached to the selected message when another reply arrives first', t => {
  const {work,center,events}=workspaceFixture();
  const id=work.space();
  work.edit(id,'chat',c=>{c.agent='Example';},true);
  const job=work.begin(id,'chat','原来的问题','10:00');
  const tasks=center({history:1});
  t.after(()=>tasks.onUnload());
  const old=tap({key:tasks.data.rows[0].key,index:0});
  work.record(job,{role:'ai',text:'刚到的回复',time:'10:01'},'done');
  tasks.copy(old);
  assert.equal(events.pop().data,'原来的问题');
  tasks.star(old);
  tasks.favorites();
  assert.equal(tasks.data.rows[0].text,'原来的问题');
  tasks.search(input('不匹配'));
  tasks.copy(old);
  assert.equal(events.length,0);
});

test('an old action cannot copy another computer’s records after device switch', t => {
  const {work,center,saved,events,wx}=workspaceFixture();
  const id=work.space();
  work.edit(id,'chat',c=>{c.agent='Example';},true);
  const job=work.begin(id,'chat','仅本机显示','10:00');
  work.record(job,{role:'ai',text:'完成',time:'10:01'},'done');
  const tasks=center();
  t.after(()=>tasks.onUnload());
  const row=tap({key:tasks.data.rows[0].key,index:0});
  tasks.section(tap({index:2}));
  tasks.copyReport();
  const prompt=events.pop();
  tasks.section(tap({index:0}));
  saved.kc_device_code='second';
  let back=0;
  wx.navigateBack=()=>{back++;};
  prompt.success({confirm:true});
  tasks.copy(row);
  assert.equal(events.length,0);
  assert.equal(tasks.data.rows.length,0);
  assert.equal(back,1);
});

test('home tracks a completed background task and shows the other device with no inherited tabs', () => {
  const {work,page,saved,wx}=pairing();
  const first=work.space();
  work.setTabs(first,[{id:'a1',type:'agent'}]);
  work.edit(first,'a1',c=>{c.agent='test';},true);
  const messages=[];
  wx.showToast=v=>messages.push(v.title);
  page.loadSessions();
  const job=work.begin(first,'a1','问题','10:00');
  assert.equal(page.data.taskStats.running,1);
  work.record(job,{text:'回复'},'done');
  assert.match(messages[0],/已收到回复/);
  assert.equal(page.data.taskStats.unread,1);
  saved.kc_device_code='222222';
  page.loadSessions();
  assert.equal(page.data.taskStats.total,0);
  assert.equal(page.data.sessions.length,0);
  page.onUnload();
});

function load(file, mocks, wx = {}) {
  if (!mocks.work) mocks.work=localWork(wx);
  let definition;
  const context = {
    require: name => {
      const key = path.basename(name, '.js');
      if (!mocks[key]) throw new Error('unexpected dependency ' + name);
      return mocks[key];
    },
    wx, Page: value => { definition = value; },
    Component: value => { definition = value; },
    setTimeout, clearTimeout, setInterval, clearInterval, Uint8Array, ArrayBuffer, Promise, Date
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', file), 'utf8'), context, { filename: file });
  const instance = Object.assign({}, definition, definition.methods || {});
  instance.data = Object.assign({}, definition.data);
  instance.setData = patch => Object.assign(instance.data, patch);
  return instance;
}

test('desktop guide copies the versioned binary archive, with manual copy on failure', () => {
  const version = /^version\s*=\s*"([^"]+)"/m.exec(
    fs.readFileSync(path.join(__dirname, '../pc/Cargo.toml'), 'utf8'))[1];
  const file = `kuaichuan-v${version}-win64.zip`;
  const copied = [];
  let denied = false;
  const page = load('src/pages/pc/pc.js', {}, {
    setClipboardData(options) {
      if (denied) return options.fail();
      copied.push(options.data);
      options.success();
    },
    showToast() {}
  });
  assert.ok(fs.existsSync(path.join(__dirname, '../releases', file)));
  page.copyDl();
  page.copyRepo();
  assert.deepEqual(copied, [
    `https://raw.githubusercontent.com/qin-zhi-xiao/kuaichuan/main/releases/${file}`,
    'https://github.com/qin-zhi-xiao/kuaichuan'
  ]);
  denied = true;
  page.copyDl();
  assert.equal(page.data.showAddress, true);
  page.toggleAddress();
  assert.equal(page.data.showAddress, false);
});

// Run the actual device-list and refresh code against isolated WeChat storage.
function pairing(request, realStatus = false) {
  const saved = { kc_cloud_token:'session-1', kc_device_code:'111111', kc_setup_done:true,
    kc_lan_host:'192.0.2.1:8765', kc_lan_token:'111111' };
  const wx = {
    getStorageSync:k=>saved[k], setStorageSync:(k,v)=>{saved[k]=v;},
    removeStorageSync:k=>{delete saved[k];}, request
  };
  const mocks = {work:localWork(wx),user:{}, link:{
    invalidate() {}, fresh: d => !!d && !!Number(d.lastSeen) && Date.now() - Number(d.lastSeen) < 75000,
    rememberName() {}, savedName: () => '', localBound: () => false,
    localState: () => ({ bound: true, code: saved.kc_device_code || '', name: '' }),
    localDevices: () => []
  }};
  for (const name of ['net','relay','user', ...(realStatus ? ['link'] : [])]) {
    const module = {exports:{}};
    vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../src/utils',name+'.js'),'utf8'), {
      module, wx, require:p=>mocks[path.basename(p,'.js')], setTimeout, clearTimeout, setInterval, clearInterval,
    });
    mocks[name] = module.exports;
  }
  const page = load('src/pages/index/index.js', mocks, wx);
  Object.assign(page.data, {stage:'home',chosenCode:'111111',connectedName:'test PC'});
  if (!realStatus) {
    page.syncOnline = () => {};
    page.autoLan = () => {};
  }
  return {page,saved, ...mocks,wx};
}

test('reset clears LAN-only sign-in, selected route and tabs without wiping unrelated settings', () => {
  const {saved,user}=pairing();
  Object.assign(saved,{kc_lan_only:true,kc_route:'lan',kc_sessions:[{id:'tab'}],unrelated:true});
  user.resetToLoggedOut();
  assert.deepEqual(saved,{kc_signed_out:true,unrelated:true});
});

test('a public ping cannot mark a rejected saved LAN pairing online; simultaneous checks share one probe', async () => {
  for (const statusCode of [401,403,200]) {
    const calls=[];
    const {net,link,saved}=pairing(r=>{
      calls.push(r.url.split('/').pop());
      if (r.url.endsWith('/ping')) return r.success({statusCode:200,data:{ok:true,app:'kuaichuan'}});
      r.success({statusCode,data:{ok:statusCode===200,host:'test PC'}});
    },true);
    saved.kc_lan_only=true;
    const [ok,state]=await Promise.all([net.probeLan(),link.check(true)]);
    assert.deepEqual(calls,['ping','info']);
    assert.equal(ok,statusCode===200);
    assert.equal(state.online,ok);
    assert.equal(net.lanOk(),ok);
  }
});

test('LAN startup shares one authorization check, ignores hidden replies and restores on return', async () => {
  const calls=[];
  let respond;
  const {page,saved}=pairing(r=>{
    calls.push(r.url.split('/').pop());
    if (r.url.endsWith('/ping')) return r.success({statusCode:200,data:{ok:true,app:'kuaichuan'}});
    respond=()=>r.success({statusCode:200,data:{ok:true,host:'书房电脑'}});
  },true);
  saved.kc_lan_only=true;
  const flush=()=>new Promise(resolve=>setImmediate(resolve));
  try {
    page.onLoad({});
    page.onShow();
    await flush();
    page.onHide();
    respond();
    await flush();
    assert.equal(page.data.stage,'setup');
    const work=localWork({getStorageSync:k=>saved[k],setStorageSync:(k,v)=>{saved[k]=v;}});
    work.setTabs(work.space(),[{id:'new-tab'}]);
    page.onShow();
    await flush();
    respond();
    await flush();
    assert.equal(page.data.stage,'home');
    assert.equal(page.data.connectedName,'书房电脑');
    assert.equal(page.data.online,true);
    assert.equal(page.data.sessions[0].id,'new-tab');
    assert.deepEqual(calls,['ping','info','ping','info']);
  } finally {
    page.onUnload();
    assert.equal(page._watching,false);
  }
});

test('a delayed startup check cannot take over after opening and cancelling a form', async () => {
  let respond;
  const {page,saved}=pairing(r=>{
    if (r.url.endsWith('/ping')) return r.success({statusCode:200,data:{ok:true,app:'kuaichuan'}});
    respond=()=>r.success({statusCode:200,data:{ok:true,host:'test PC'}});
  },true);
  saved.kc_lan_only=true;
  page.onLoad({});
  const pending=page.tryEnterHome();
  await new Promise(resolve=>setImmediate(resolve));
  page.goAddDev();
  page.backSetup();
  respond();
  await pending;
  assert.equal(page.data.stage,'setup');
});

test('automatic LAN detection ignores unrelated devices and cannot overwrite a draft or reset', async () => {
  for (const cancel of ['edit','reset','hide','denied','none']) {
    const calls=[];
    let respond;
    const {page,net,saved,user}=pairing(r=>{
      calls.push(r.url);
      if (r.url.endsWith('/ping')) {
        respond=()=>r.success({statusCode:200,data:{ok:true,app:'kuaichuan'}});
      } else r.success({statusCode:cancel==='denied'?403:200,data:{ok:cancel!=='denied'}});
    },true);
    const before={...saved};
    const pending=page.autoLan([
      {deviceCode:'222222',mine:true,lanIp:'192.0.2.2',lanPort:8765},
      {deviceCode:'111111',mine:true,lanIp:'192.0.2.3',lanPort:8765}
    ]);
    if (cancel==='edit') page.goAddDev();
    if (cancel==='reset') user.resetToLoggedOut();
    if (cancel==='hide') page.onHide();
    respond();
    await pending;
    assert.equal(calls[0],'http://192.0.2.3:8765/ping');
    if (cancel==='none') {
      assert.equal(saved.kc_lan_host,'192.0.2.3:8765');
      assert.equal(net.lanOk(),true);
    } else if (cancel==='reset') assert.deepEqual(saved,{kc_signed_out:true});
    else assert.deepEqual(saved,before);
  }
});

test('choosing an offline card cannot change the current device or inherit its LAN status', async () => {
  const {page, saved, link, wx} = pairing(r => r.success({data:{ok:true,list:[
    {deviceCode:'222222',mine:true,lastSeen:0}
  ]}}));
  link.findDevice = (devices,code) => devices.find(d=>d.deviceCode===code);
  link.check = async () => ({online:true,mode:'lan'});
  page.data.stage = 'setup';
  let message;
  wx.showLoading = wx.hideLoading = () => {};
  wx.showModal = options => { message=options.title; };
  await page.chooseDevice({currentTarget:{dataset:{code:'222222',name:'offline'}}});
  assert.equal(message,'电脑离线');
  assert.equal(page.data.stage,'setup');
  assert.equal(page.data.chosenCode,'111111');
  assert.equal(saved.kc_device_code,'111111');
  assert.equal(saved.kc_lan_token,'111111');
});

test('offline new window does not leave a phantom tab', async () => {
  const {page,saved,link,wx}=pairing();
  wx.showModal=()=>{};
  link.check=async()=>({online:false});
  await page.newWindow('agent');
  assert.equal(saved.kc_sessions,undefined);
});

test('failed background refresh ages out stale cards without a second request', async () => {
  let requests=0;
  const {page,saved}=pairing(r=>{ requests++;r.fail({errMsg:'network timeout'}); });
  page.data.myDevices=[{deviceCode:'111111',lastSeen:Date.now(),online:true}];
  await page.pollStatus();
  assert.equal(requests,1);
  assert.equal(page.data.myDevices[0].uncertain,true);
  assert.equal(page.data.myDevices[0].online,false);
  assert.equal(page.data.online,false);
  page.data.myDevices[0].lastSeen=Date.now()-80000;
  await page.pollStatus();
  assert.equal(requests,2);
  assert.equal(page.data.myDevices[0].uncertain,false);
  assert.equal(page.data.myDevices[0].online,false);
  assert.equal(saved.kc_setup_done,true);
});

test('a rejected or incomplete cloud claim preserves the previous pairing', async () => {
  for (const data of [{ok:false,error:'确认码不匹配'},{ok:true},{ok:true,token:' '},{ok:true,token:42}]) {
    const {page,saved}=pairing(r=>r.success({data}));
    const before={...saved};
    page.goAddDev();
    page.pickAddCloud();
    page.onCode({detail:{value:'222222'}});
    page.onConfirmCode({detail:{value:'123456'}});
    await page.testConnection();
    assert.deepEqual(saved,before);
    assert.equal(page.data.stage,'add');
    assert.equal(page.data.testing,false);
    assert.ok(page.data.hint);
  }
});

test('a late cloud claim cannot undo a local account reset', async () => {
  let reply;
  const {page,saved,user}=pairing(r=>{
    reply=()=>r.success({data:{ok:true,token:'ignored'}});
  });
  Object.assign(page.data,{stage:'add',code:'222222',confirmCode:'123456'});
  const pending=page.testConnection();
  user.resetToLoggedOut();
  reply();
  await pending;
  assert.deepEqual(saved,{kc_signed_out:true});
  assert.equal(page.data.stage,'add');
});

test('successful LAN verification commits once, but cancellation ignores a late result', async () => {
  for (const cancel of [true,false]) {
    let reply;
    const {page,saved,net}=pairing(r=>{
      if (r.url.endsWith('/ping')) return r.success({statusCode:200,data:{app:'kuaichuan',ok:true}});
      reply=()=>r.success({statusCode:200,data:{ok:true,host:'demo'}});
    });
    page.goAddDev();
    page.pickAddLan();
    page.onLanHost({detail:{value:'192.0.2.2:8765'}});
    page.onLanToken({detail:{value:'222222'}});
    const pending=page.testLan();
    await new Promise(resolve=>setImmediate(resolve));
    if (cancel) page.backSetup();
    reply();
    await pending;
    assert.equal(net.lanOk(),!cancel);
    assert.equal(saved.kc_device_code,cancel?'111111':'222222');
    assert.equal(saved.kc_lan_host,cancel?'192.0.2.1:8765':'192.0.2.2:8765');
    assert.equal(page.data.stage,cancel?'setup':'home');
  }
});

test('isolated LAN mode never queries the cloud for device status', async () => {
  const module={exports:{}};
  const saved={kc_lan_only:true,kc_device_code:'111111',kc_setup_done:true};
  const net={getLanHost:()=> '192.0.2.1:8765',probeLan:async()=>false,onChange(){}};
  const relay={getDeviceCode:()=>saved.kc_device_code,cloudToken:()=> 'mock',listDevices:()=>assert.fail('cloud lookup')};
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../src/utils/link.js'),'utf8'), {
    module,wx:{getStorageSync:k=>saved[k]},require:p=>p==='./net.js'?net:relay
  });
  assert.equal((await module.exports.check(true)).online,false);
});

test('editing or cancelling a LAN form never replaces the paired computer', () => {
  const {page,saved}=pairing(()=>assert.fail('no network while editing'));
  const before={...saved};
  page.goAddDev();
  page.pickAddLan();
  page.onLanHost({detail:{value:'192.0.2.2:8765'}});
  page.onLanToken({detail:{value:'222222'}});
  page.backSetup();
  assert.deepEqual(saved,before);
  assert.equal(page.data.lanHost,before.kc_lan_host);
  assert.equal(page.data.lanToken,before.kc_lan_token);
});

test('LAN verification is read-only and does not commit a rejected pairing', async () => {
  const requests=[];
  const {page,saved}=pairing(r=>{
    requests.push(r.url);
    if (r.url.endsWith('/ping')) return r.success({statusCode:200,data:{ok:true,app:'kuaichuan'}});
    r.success({statusCode:401,data:{error:'token mismatch'}});
  });
  const before={...saved};
  page.goAddDev();
  page.pickAddLan();
  page.onLanHost({detail:{value:'192.0.2.2:8765'}});
  page.onLanToken({detail:{value:'222222'}});
  await page.testLan();
  assert.deepEqual(requests,['http://192.0.2.2:8765/ping','http://192.0.2.2:8765/info']);
  assert.deepEqual(saved,before);
  assert.match(page.data.hint,/配对码/);
  assert.equal(page.data.lanTesting,false);
});

test('cloud pairing is one claim even on double tap, with no shell test or second claim', async () => {
  const calls=[];
  const {page,saved,relay}=pairing(r=>{
    calls.push(r.data.action);
    if (r.data.action==='claim') return r.success({data:{ok:true,token:'new-session'}});
    if (r.data.action==='devices') return r.fail({errMsg:'timeout'});
    r.fail({errMsg:'unexpected request'});
  });
  relay.run=()=>{ calls.push('run'); return Promise.reject(Error('unnecessary command')); };
  Object.assign(page.data,{stage:'add',addMode:'cloud',chosenCode:'222222',code:'222222',confirmCode:'123456'});
  await Promise.all([page.testConnection(),page.testConnection()]);
  await new Promise(r=>setImmediate(r));
  assert.deepEqual(calls,['claim','devices']);
  assert.equal(saved.kc_device_code,'222222');
  assert.equal(saved.kc_cloud_token,'new-session');
  assert.equal(saved.kc_setup_done,true);
  assert.equal(saved.kc_lan_host,'');
  assert.equal(page.data.stage,'home');
  assert.equal(page.data.confirmCode,'');
  assert.equal(page.data.testing,false);
  assert.equal(page.data.online,false);
});

test('a delayed list cannot restore a removed computer or replace a new session cache', async () => {
  const pending=[];
  const {relay,saved}=pairing(r=>pending.push(r));
  const old=relay.listDevices().catch(()=>null);
  await new Promise(r=>setImmediate(r));
  relay.forgetReleased('111111','session-1');
  Object.assign(saved,{kc_cloud_token:'session-2',kc_device_code:'222222'});
  const fresh=relay.listDevices();
  await new Promise(r=>setImmediate(r));
  assert.equal(pending.length,2);
  pending[1].success({data:{ok:true,list:[{deviceCode:'222222'}]}});
  await fresh;
  pending[0].success({data:{ok:true,list:[{deviceCode:'111111'}]}});
  await old;
  assert.equal(relay.cachedList()[0].deviceCode,'222222');
});

test('startup keeps offline device on the selection page until a fresh heartbeat', async () => {
  let seen=0;
  const {page}=pairing(r=>r.success({data:{ok:true,list:[{deviceCode:'111111',mine:true,lastSeen:seen}]}}));
  page.data.stage='setup';
  page._restoreDevice=true;
  await page.refresh();
  assert.equal(page.data.stage,'setup');
  assert.equal(page.data.myDevices[0].online,false);
  seen=Date.now();
  await page.refresh();
  assert.equal(page.data.stage,'home');
});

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
    r.success({statusCode:200,data:{ok:true,list:[{deviceCode:'111111',mine:true,name:'PC',lastSeen:Date.now()}]}});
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
    respond=()=>r.success({statusCode:200,data:{ok:true,app:'kuaichuan'}});
  });
  const pending=net.autoDiscover([{deviceCode:'111111',mine:true,lanIp:'192.0.2.2',lanPort:8765}]);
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
  const saved={kc_device_code:'first',kc_sessions:tabs};
  const wx = {
    getStorageSync: k => saved[k],
    setStorageSync: (key, value) => { saved[key] = value; },
    removeStorageSync() {}, showToast() {}, redirectTo() {}
  };
  localWork(wx).migrate();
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
  assert.equal(saved.kc_sessions.length, 1);
  assert.deepEqual(operations[0], ['close', 'test_tab']);
  rejectClose(new Error('offline'));
  await closing;
  assert.equal(saved.kc_sessions.length, 1);
  assert.equal(page.closing, false);
});

test('shell picker applies the choice only to the newly created session', async () => {
  const saved={kc_device_code:'first'};
  const wx = {
    getStorageSync:k=>saved[k], setStorageSync:(k,v)=>{saved[k]=v;}, redirectTo() {}
  };
  const work=localWork(wx);
  const calls = [];
  const page = load('src/pages/shell/shell.js', {
    relay: {}, link: { check: async () => ({ online: true, mode: 'lan' }) },
    net: { lanRequest: async (...args) => { calls.push(args); } }
  }, wx);
  page.pick({ currentTarget: { dataset: { shell: 'cmd' } } });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls[0][0], '/shell');
  assert.equal(calls[0][2].shell, 'cmd');
  assert.ok(calls[0][2].sid.startsWith('s'));
  assert.equal(work.tabs(work.space())[0].id, calls[0][2].sid);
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
