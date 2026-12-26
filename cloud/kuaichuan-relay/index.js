const http = require('http');
// PostgreSQL 只存设备身份和归属。临时消息仍留在单实例内存中。
const ENV = process.env.KC_ENV || 'functional-smelt-d7ez3dy225874ca';
// 服务密钥由云函数环境变量 KC_API_KEY 注入；切勿写回源码或提交到版本库
const KEY = process.env.KC_API_KEY || "";
const STORE = process.env.KC_DATABASE_URL ? 'postgres' : (process.env.KC_STORE || 'postgres');
if (!['mem', 'api', 'postgres', 'cloudbase'].includes(STORE) || (STORE === 'mem' && process.env.NODE_ENV === 'production')) {
  throw new Error('生产环境须配置持久化存储，不允许回退到内存');
}
const bindings = ['postgres','cloudbase'].includes(STORE) ? require('./bindings').connect(process.env.KC_DATABASE_URL, ENV) : null;
if (!KEY && STORE === 'api') throw new Error("文档库模式缺少 KC_API_KEY");
const BASE = 'https://' + ENV + '.api.tcloudbasegateway.com/v1/database/instances/(default)/databases/(default)';
const PORT = process.env.PORT || 80;
const CMD = 'commands';
const DEV = 'devices';

// ---------------- 内存文档库：模拟我们用到的那几个 db() 调用 ----------------
const MEM = { data: Object.create(null), seq: 1 };
function memColl(p) {
  const m = p.match(/^\/collections\/([^\/]+)\/documents/);
  if (!m) return null;
  const n = m[1];
  if (!MEM.data[n]) MEM.data[n] = [];
  return MEM.data[n];
}
function memMatch(doc, q) {
  if (!q) return true;
  for (const k of Object.keys(q)) {
    const c = q[k];
    if (c && typeof c === 'object' && !Array.isArray(c)) {
      if ('$gt' in c) { if (!(Number(doc[k]) > Number(c.$gt))) return false; continue; }
      if ('$in' in c) { if (!c.$in.includes(doc[k])) return false; continue; }
      return false;
    }
    if (doc[k] !== c) return false;
  }
  return true;
}
function dbMem(method, path, body) {
  const coll = memColl(path);
  if (!coll) return {};
  const qs = (path.split('?')[1] || '');
  const qp = new URLSearchParams(qs);
  const q = qp.get('query') ? JSON.parse(qp.get('query')) : null;
  const limit = Number(qp.get('limit') || 20);
  const order = qp.get('order') ? JSON.parse(qp.get('order')) : null;
  const idm = path.match(/\/documents\/([^?\/]+)$/);
  if (method === 'POST') {
    const docs = (body && body.data) || [];
    const ids = docs.map(function (d) {
      const id = d._id || ('m' + (MEM.seq++) + '_' + Date.now());
      const copy = Object.assign({}, d); copy._id = id; coll.push(copy); return id;
    });
    return { insertedIds: ids };
  }
  if (method === 'GET' && idm) return coll.find(function (d) { return d._id === decodeURIComponent(idm[1]); }) || {};
  if (method === 'GET') {
    let list = coll.filter(function (d) { return memMatch(d, q); });
    if (order && order.length) {
      const f = order[0].field, dir = order[0].direction === 'desc' ? -1 : 1;
      list = list.slice().sort(function (a, b) { return (a[f] > b[f] ? 1 : a[f] < b[f] ? -1 : 0) * dir; });
    }
    return { list: list.slice(0, limit) };
  }
  if (method === 'PATCH') {
    const sel = (body && body.query) || {};
    const set = (body && body.data && body.data.$set) || {};
    let n = 0;
    coll.forEach(function (d) { if (memMatch(d, sel)) { Object.assign(d, set); n++; } });
    return { updated: n };
  }
  return {};
}

async function db(method, path, body) {
  if (STORE !== 'api') return dbMem(method, path, body);
  const opts = { method, headers: { 'Authorization': 'Bearer ' + KEY, 'Content-Type': 'application/json' } };
  if (body) opts.body = JSON.stringify(body);
  const r = await fetch(BASE + path, opts);
  const t = await r.text();
  const result = JSON.parse(t);
  if (!r.ok || result.code) throw new Error('数据库请求失败');
  return result;
}

function runtimeDevice(code) {
  return (MEM.data[DEV] || []).find(d => d.deviceCode === code);
}

async function deviceState(code) {
  if (bindings) {
    const row = await bindings.get(code);
    return row && { ...runtimeDevice(code), ...row };
  }
  const q = encodeURIComponent(JSON.stringify({ deviceCode: code }));
  const r = await db('GET', '/collections/' + DEV + '/documents?query=' + q + '&limit=1');
  return (r.list || [])[0];
}

// 本次请求指向哪台设备：显式 deviceCode 优先；老版小程序不传时，
// 从会话令牌解出的 uid（pair:<配对码>）里回推，免得老客户端直接失效。
function deviceCodeOf(req) {
  const c = String(req.deviceCode || '').trim();
  if (c) return c;
  const uid = String(req.uid || '');
  if (uid.indexOf('pair:') === 0) return uid.split(':')[1];
  return '';
}

// 设备归属校验：手机端（会话令牌 → uid = pair:<配对码>）只能操作自己认领的那台电脑。
// 电脑端（设备令牌）在网关层已被锁死成自己的 deviceCode，这里直接放行。
async function requireOwner(req, code) {
  if (req.isDevice) {
    const dc0 = String(code || '').trim();
    if (dc0 && dc0 !== String(req.deviceCode || '')) return 'device mismatch';
    return '';
  }
  if (req.isAdmin && !req.uid) return '';
  const uid = String(req.uid || '');
  if (!uid) return '需要登录身份：匿名不能操作设备';
  const dc = String(code || '').trim() || deviceCodeOf(req);
  if (!dc) return '缺 deviceCode';
  const d = await deviceState(dc);
  if (!d) return '这台电脑还没连上云端';
  if (!d.owner) return '这台电脑还没被认领，请先在手机端输入配对码';
  if (String(d.owner) !== uid) return '这台电脑不属于当前身份';
  return '';
}

async function handle(req) {
  const a = req.action || 'poll';
  if (['sync','poll','term_in','term_ack','term_push','agent_in','agent_reply','heartbeat','update'].includes(a)
      && !req.isDevice && !req.isAdmin) return { ok: false, error: 'device required' };
  const sid = String(req.sid === undefined ? 'main' : req.sid);
  if (a.startsWith('term_') && !/^[A-Za-z0-9_-]{1,64}$/.test(sid)) {
    return { ok: false, error: 'invalid sid' };
  }

  // 设备侧入场券：电脑端拿「配对码 + 本机口令」换设备令牌。
  // 这是唯一不需要凭据的接口，它自己就是凭据的来源。
  if (a === 'device_auth') {
    // 没配 KC_DEV_SECRET 时绝不签令牌：否则等于发一张人人可伪造的入场券
    if (!DEV_SECRET) return { ok: false, error: 'KC_DEV_SECRET 未配置' };
    const code = String(req.code || '').trim();
    const secret = String(req.secret || '');
    if (!code || secret.length < 16) return { ok: false, error: 'missing code/secret' };
    const h = sha256(secret);
    const binding = bindings && await bindings.register(code, h);
    if (bindings && !binding) return { ok: false, error: 'device secret mismatch' };
    const q = encodeURIComponent(JSON.stringify({ deviceCode: code }));
    const f = await db('GET', '/collections/' + DEV + '/documents?query=' + q + '&limit=1');
    const l = f.list || [];
    if (l.length && l[0].deviceSecret && l[0].deviceSecret !== h) {
      return { ok: false, error: 'device secret mismatch' };
    }
    const payload = { deviceCode: code, lastSeen: Date.now(), deviceSecret: h };
    if (req.name) payload.name = req.name;
    if (req.agents) payload.agents = req.agents;
    const bound = Boolean((binding || l[0])?.owner);
    if (binding) payload.challengeRevision = binding.revision;
    payload.confirmCode = bound ? '' : (req.confirmCode || '');
    if (l.length) await db('PATCH', '/collections/' + DEV + '/documents', { query: { _id: l[0]._id }, data: { $set: payload } });
    else await db('POST', '/collections/' + DEV + '/documents', { data: [payload] });
    return { ok: true, code, token: mintDeviceToken(code), bound };
  }
  // 首次认领需要电脑确认码；续签只接受当前归属人的有效会话。
  if (a === 'claim') {
    if (!SESS_SECRET) return { ok: false, error: 'KC_SESS_SECRET 未配置' };
    const code = String(req.code || '').trim();
    const cc = String(req.confirmCode || '').trim();
    // 认领人自称叫什么（微信昵称）。只进 ownerName 这个「展示用」字段，
    // 不参与 requireOwner 的归属判定 —— owner 仍然是 pair:<码>。
    // 以前这里完全不带昵称，导致电脑端只能显示兜底文案「某个账号」。
    const nick = String(req.nick || '').trim().slice(0, 24);
    if (!code) return { ok: false, error: 'missing code' };
    const d = await deviceState(code);
    if (!d) return { ok: false, error: '请等待电脑端上线后再绑定' };
    if (d.owner) {
      if (!req.uid || req.uid !== d.owner) return { ok:false, error:'请在原绑定手机的账号页解除旧绑定后重新确认' };
      // 再次认领时昵称可能改过，顺手同步一次；没有新昵称就沿用旧的。
      if (nick && nick !== d.ownerName) {
        if (bindings) await bindings.renameOwner(code, d.owner, nick);
        else await db('PATCH', '/collections/' + DEV + '/documents', {
          query: { _id: d._id }, data: { $set: { ownerName: nick } },
        });
      }
      return { ok: true, owner: d.owner, ownerName: nick || d.ownerName || '', token: mintSess(d.owner), already: true };
    }
    if (!/^\d{6}$/.test(cc) || String(d.confirmCode) !== cc || Date.now() - Number(d.lastSeen || 0) > 120000)
      return { ok: false, error: '请核对电脑窗口上的动态确认码' };
    const owner = 'pair:' + code + ':' + crypto.randomBytes(16).toString('hex');
    if (bindings) {
      if (d.challengeRevision !== d.revision || !await bindings.claim(code, d.revision, owner, nick)) {
        return { ok: false, error: '绑定状态已改变，请刷新' };
      }
      const live = runtimeDevice(code);
      if (live) live.confirmCode = '';
      return { ok: true, owner, ownerName: nick, token: mintSess(owner) };
    }
    const set0 = { owner, confirmCode: '' };
    if (nick) set0.ownerName = nick;
    await db('PATCH', '/collections/' + DEV + '/documents', { query: { _id: d._id, confirmCode: cc }, data: { $set: set0 } });
    if ((await deviceState(code))?.owner !== owner) return {ok:false,error:'绑定状态已改变，请刷新'};
    return { ok: true, owner: owner, ownerName: nick, token: mintSess(owner) };
  }
  if (a === 'ping') {
    const p = await db('GET', '/collections/' + CMD + '/documents?limit=1');
    return { ok: true, svc: 'kuaichuan-relay', sdk: 'fetch', env: ENV, dbOk: !p.code, sessionProtocol: 1, configProtocol: 1 };
  }
  if (a === 'send') {
    const bad = await requireOwner(req, req.deviceCode);
    if (bad) return { ok: false, error: bad };
    if (req.kind === 'config') {
      const r = await db('GET', '/collections/' + DEV + '/documents?query=' + encodeURIComponent(JSON.stringify({ deviceCode: req.deviceCode })) + '&limit=1');
      if (!r.list || !r.list[0] || r.list[0].configProtocol !== 1) return { ok: false, error: '请先升级电脑端以支持云端配置' };
      let p;
      try { p = JSON.parse(req.payload); } catch (_) { return { ok: false, error: 'invalid config request' }; }
      if (!['configs', 'config_read', 'config_write'].includes(p.action)) return { ok: false, error: 'invalid config operation' };
      if (String(req.payload).length > 1200000) return { ok: false, error: 'config request too large' };
    }
    const doc = { deviceCode: req.deviceCode || '', kind: req.kind || 'shell', payload: req.payload || '',
      status: 'pending', createdAt: Date.now(), stdout: '', stderr: '', exitCode: null };
    if (req.kind === 'config') doc.expiresAt = Date.now() + 45000;
    const r = await db('POST', '/collections/' + CMD + '/documents', { data: [doc] });
    return { ok: true, id: (r.insertedIds && r.insertedIds[0]) || '' };
  }
  if (a === 'get') {
    if (!req.id) return { ok: false, error: 'missing id' };
    const r = await db('GET', '/collections/' + CMD + '/documents/' + encodeURIComponent(req.id));
    const bad = await requireOwner(req, (r && r.deviceCode) || '');
    if (bad) return { ok: false, error: bad };
    if (r && r.kind === 'config') {
      // Return only the masked reply/status, never echo a submitted config body.
      return { ok: true, doc: { status: r.status, stdout: r.stdout || '', stderr: r.stderr || '' } };
    }
    return { ok: true, doc: r || {} };
  }
  if (a === 'poll') {
    const limit = Math.min(Number(req.limit) || 5, 20);
    // 必须声明是哪台设备：待执行队列默认是全局的，不按设备过滤等于把所有人的命令
    // 都发给第一个来取的人（远程命令执行）。没带 deviceCode 一律不给。
    const pcode = String(req.deviceCode || '').trim();
    if (!pcode) return { ok: true, list: [] };
    const q = encodeURIComponent(JSON.stringify({ status: 'pending', deviceCode: pcode }));
    const r = await db('GET', '/collections/' + CMD + '/documents?query=' + q + '&limit=' + limit);
    return { ok: true, list: r.list || [] };
  }
  if (a === 'sync') {
    // 一次请求拉全：命令 / 终端输入 / 智能体消息 / shell 状态，并支持长轮询 hold（毫秒）。
    // 目的：把 exe 端每轮 3~4 次串行 HTTP RTT 合并成 1 次并发；有数据立即返回，无数据挂起到 hold 上限。
    const limit = Math.min(Number(req.limit) || 5, 20);
    const hold = Math.min(Math.max(Number(req.hold) || 0, 0), 25000);
    const code = req.deviceCode || '';
    // 同 poll：不声明设备的 sync 一律当「没有活儿」，否则全局队列会把别人的命令
    // 交给第一台来取的电脑执行。
    if (!String(code).trim()) return { ok: true, commands: [], termIn: [], agentIn: [], waited: 0 };
    const deadline = Date.now() + hold;
    const qPending = encodeURIComponent(JSON.stringify({ status: 'pending', deviceCode: code }));
    const t0 = Date.now();
    let out = null;
    do {
      const reqs = [
        db('GET', '/collections/' + CMD + '/documents?query=' + qPending + '&limit=' + limit),
        db('GET', '/collections/term_in_4759588622381809665/documents?query=' + qPending + '&limit=5'),
        db('GET', '/collections/agent_in_4759588622381809665/documents?query=' + qPending + '&limit=3'),
      ];
      if (code) reqs.push(db('GET', '/collections/' + DEV + '/documents?query=' + encodeURIComponent(JSON.stringify({ deviceCode: code })) + '&limit=1'));
      const rs = await Promise.all(reqs);
      const cmds = rs[0].list || [], termIn = rs[1].list || [], agentIn = rs[2].list || [];
      out = { ok: true, commands: cmds, termIn: termIn, agentIn: agentIn, waited: 0 };
      if (code) {
        const d = ((rs[3] || {}).list || [])[0] || {};
        let ra = d.termRestartAt;
        if (ra && typeof ra === 'object') ra = ra.$numberLong !== undefined ? ra.$numberLong : ra.$numberInt;
        out.shell = d.termShell || 'gitbash';
        out.restartAt = Number(ra) || 0;
        out.bound = !!d.owner;
        out.confirmCode = d.confirmCode || '';
      }
      if (cmds.length || termIn.length || agentIn.length) break;
      if (!hold) break;
      await new Promise(r => setTimeout(r, 100));
    } while (Date.now() < deadline);
    if (bindings) {
      // Read once per completed long poll, not every 100 ms.
      const binding = await bindings.get(code);
      out.bound = !!binding?.owner;
      if (out.bound) out.confirmCode = '';
    }
    out.waited = Date.now() - t0;
    return out;
  }
  if (a === 'update') {
    if (!req.id) return { ok: false, error: 'missing id' };
    const cur = await db('GET', '/collections/' + CMD + '/documents/' + encodeURIComponent(req.id));
    const bad = await requireOwner(req, (cur && cur.deviceCode) || '');
    if (bad) return { ok: false, error: bad };
    const d = Object.assign({}, req.patch || {}); delete d._id;
    if (cur.kind === 'config' && ['done', 'error'].includes(d.status)) d.payload = '';
    await db('PATCH', '/collections/' + CMD + '/documents', { query: { _id: req.id }, data: { $set: d } });
    return { ok: true, id: req.id };
  }
  if (a === 'heartbeat') {
    if (!req.isDevice && !req.isAdmin) return { ok: false, error: 'device required' };
    const code = req.deviceCode;
    if (!code) return { ok: false, error: 'missing deviceCode' };
    const q = encodeURIComponent(JSON.stringify({ deviceCode: code }));
    // 电脑端正常退出前的「下线心跳」：只把 lastSeen 清零，保留设备名 / agents /
    // 绑定关系等资料。手机端下一次判定立刻看到心跳过期，不用再等整个 STALE 窗口。
    if (req.offline === true || req.offline === '1') {
      const f = await db('GET', '/collections/' + DEV + '/documents?query=' + q + '&limit=1');
      const l = f.list || [];
      if (l.length) await db('PATCH', '/collections/' + DEV + '/documents', { query: { _id: l[0]._id }, data: { $set: { lastSeen: 0 } } });
      return { ok: true, deviceCode: code, offline: true };
    }
    // lanIp / lanPort 必须一起存：小程序「同一 WiFi 自动切直连」靠它，
    // 以前这里没带，云端永远是空字符串，手机只会一直走中转。
    const payload = { deviceCode: code, name: req.name || '', lastSeen: Date.now(), agents: req.agents || [], confirmCode: req.confirmCode || '', sessionProtocol: Number(req.sessionProtocol) || 0, configProtocol: Number(req.configProtocol) || 0 };
    if (bindings) {
      const binding = await bindings.get(code);
      if (!binding) return { ok:false, error:'请重新启动电脑端以登记设备' };
      payload.challengeRevision = binding.revision;
      if (binding.owner) payload.confirmCode = '';
    }
    if (req.lanIp) payload.lanIp = String(req.lanIp);
    if (req.lanPort) payload.lanPort = Number(req.lanPort) || 8765;
    const f = await db('GET', '/collections/' + DEV + '/documents?query=' + q + '&limit=1');
    const l = f.list || [];
    if (l.length) await db('PATCH', '/collections/' + DEV + '/documents', { query: { _id: l[0]._id }, data: { $set: payload } });
    else await db('POST', '/collections/' + DEV + '/documents', { data: [payload] });
    return { ok: true, deviceCode: code };
  }
  // 设备列表：只给调用方自己的。
  //
  // 以前这里是「全表裸返回」，任何持有 API key 的地方调一次就能拿到所有设备的
  // deviceCode 和 confirmCode —— 拿到确认码就能把别人的电脑认领走。
  //
  // A missing row is not proof of release. A session can only check its own grant.
  if (a === 'binding_status') {
    const code = String(req.deviceCode || '').trim();
    if (!code || !req.uid || !req.uid.startsWith('pair:') || req.uid.split(':')[1] !== code) {
      return {ok:false, error:'当前会话与设备不匹配'};
    }
    const d = await deviceState(code);
    const state = d?.owner === req.uid ? 'bound'
      : d && (d.owner || d.releasedAt || Number(d.revision) > 0) ? 'revoked' : 'unknown';
    return { ok:true, state };
  }
  if (a === 'devices') {
    const all = bindings
      ? (await bindings.list(req)).map(row => ({ ...runtimeDevice(row.deviceCode), ...row }))
      : (await db('GET', '/collections/' + DEV + '/documents?limit=50')).list;
    if (!Array.isArray(all)) return {ok:false, error:'设备列表暂不可用'};
    const uid = req.uid || '';
    const out = [];
    for (const d of all) {
      const mine = !!(d.owner && uid && d.owner === uid);
      if (!mine && !req.isAdmin && !(req.isDevice && req.deviceCode === d.deviceCode)) continue;
      out.push({
        deviceCode: d.deviceCode || '',
        name: d.alias || d.name || d.deviceCode || '',
        machineName: d.name || '',
        owner: d.owner || '',
        mine: mine,
        // 不通过设备列表下发确认码。
        confirmCode: '',
        alias: d.alias || '',
        agents: d.agents || [],
        lanIp: d.lanIp || '',
        lanPort: d.lanPort,
        lastSeen: d.lastSeen,
      });
    }
    return { ok: true, list: out, loggedIn: !!uid };
  }
  if (a === 'term_in') {
    const tcode = String(req.deviceCode || '').trim();
    if (!tcode) return { ok: true, list: [] };
    const q = encodeURIComponent(JSON.stringify({ status: 'pending', deviceCode: tcode }));
    const r = await db('GET', '/collections/term_in_4759588622381809665/documents?query=' + q + '&limit=5');
    return { ok: true, list: r.list || [] };
  }
  if (a === 'term_ack') {
    if (!req.id) return { ok: false, error: 'missing id' };
    if (!req.isDevice && !req.isAdmin) return { ok: false, error: 'device required' };
    const item = await db('GET', '/collections/term_in_4759588622381809665/documents/' + encodeURIComponent(req.id));
    const bad = await requireOwner(req, item.deviceCode);
    if (bad) return { ok: false, error: bad };
    await db('PATCH', '/collections/term_in_4759588622381809665/documents', { query: { _id: req.id }, data: { $set: { status: 'done', error: String(req.error || '') } } });
    return { ok: true };
  }
  if (a === 'term_result') {
    if (!req.id) return { ok: false, error: 'missing id' };
    const item = await db('GET', '/collections/term_in_4759588622381809665/documents/' + encodeURIComponent(req.id));
    const bad = await requireOwner(req, item.deviceCode);
    if (bad) return { ok: false, error: bad };
    return { ok: true, status: item.status || 'missing', error: item.error || '' };
  }
  if (a === 'term_push') {
    if (!req.isDevice && !req.isAdmin) return { ok: false, error: 'device required' };
    const doc = { deviceCode: req.deviceCode || '', sid, running: req.running !== false, seq: Number(req.seq) || 0, text: req.text || '', createdAt: Date.now() };
    await db('POST', '/collections/term_out_4759588622381809665/documents', { data: [doc] });
    return { ok: true };
  }
  if (a === 'term_send') {
    const bad = await requireOwner(req, req.deviceCode);
    if (bad) return { ok: false, error: bad };
    const op = req.op || 'input';
    if (!['input', 'open', 'close', 'shell', 'restart'].includes(op)) return { ok: false, error: 'invalid terminal operation' };
    if (op === 'close' && sid === 'main') return { ok: false, error: '不能关闭 main' };
    if (op === 'shell' && !['gitbash', 'cmd', 'powershell'].includes(req.shell)) return { ok: false, error: 'invalid shell' };
    if (sid !== 'main' || op !== 'input') {
      const r = await db('GET', '/collections/' + DEV + '/documents?query=' + encodeURIComponent(JSON.stringify({ deviceCode: req.deviceCode })) + '&limit=1');
      if (!r.list || !r.list[0] || r.list[0].sessionProtocol !== 1) return { ok: false, error: '请先升级电脑端以支持独立终端' };
    }
    const doc = { deviceCode: req.deviceCode || '', sid, op, shell: req.shell || '', data: req.data || '', status: 'pending', createdAt: Date.now(), expiresAt: Date.now() + 45000 };
    const r = await db('POST', '/collections/term_in_4759588622381809665/documents', { data: [doc] });
    return { ok: true, id: (r.insertedIds && r.insertedIds[0]) || '' };
  }
  if (a === 'term_read') {
    const from = Number(req.from) || 0;
    const rcode = deviceCodeOf(req);
    const bad = await requireOwner(req, rcode);
    if (bad) return { ok: false, error: bad };
    const q = encodeURIComponent(JSON.stringify({ seq: { $gt: from }, deviceCode: rcode, sid }));
    const r = await db('GET', '/collections/term_out_4759588622381809665/documents?query=' + q + '&limit=20&order=' + encodeURIComponent('[{"field":"seq","direction":"desc"}]'));
    const list = r.list || [];
    if (!list.length) return { ok: true, sessionProtocol: 1, text: '', seq: from, count: 0 };
    let sv = list[0].seq;
    if (sv && typeof sv === 'object') sv = sv.$numberLong !== undefined ? sv.$numberLong : sv.$numberInt;
    const n = Number(sv);
    return { ok: true, sessionProtocol: 1, running: list[0].running !== false, text: list[0].text || '', seq: isNaN(n) ? from : n, count: 1 };
  }
  if (a === 'term_shell_set') {
    const bad = await requireOwner(req, req.deviceCode);
    if (bad) return { ok: false, error: bad };
    await db('PATCH', '/collections/devices/documents', {
      query: { deviceCode: req.deviceCode },
      data: { $set: { termShell: req.shell || 'gitbash', termShellAt: Date.now() } },
    });
    return { ok: true };
  }
  if (a === 'term_restart') {
    const bad = await requireOwner(req, req.deviceCode);
    if (bad) return { ok: false, error: bad };
    await db('PATCH', '/collections/devices/documents', {
      query: { deviceCode: req.deviceCode },
      data: { $set: { termRestartAt: Date.now() } },
    });
    return { ok: true };
  }
  if (a === 'term_shell_get') {
    const r = await db('GET', '/collections/devices/documents?query=' + encodeURIComponent(JSON.stringify({ deviceCode: req.deviceCode })) + '&limit=1');
    const d = (r.list || [])[0] || {};
    let ra = d.termRestartAt; if (ra && typeof ra === 'object') ra = ra.$numberLong !== undefined ? ra.$numberLong : ra.$numberInt;
      return { ok: true, shell: d.termShell || 'gitbash', at: d.termShellAt || 0, restartAt: Number(ra) || 0 };
  }
  if (a === 'agent_in') {
    const acode = String(req.deviceCode || '').trim();
    if (!acode) return { ok: true, list: [] };
    const q = encodeURIComponent(JSON.stringify({ status: 'pending', deviceCode: acode }));
    const r = await db('GET', '/collections/agent_in_4759588622381809665/documents?query=' + q + '&limit=3');
    return { ok: true, list: r.list || [] };
  }
  if (a === 'agent_send') {
    const bad = await requireOwner(req, req.deviceCode);
    if (bad) return { ok: false, error: bad };
    const doc = {
      deviceCode: req.deviceCode || '', agent: req.agent || 'claude', exe: req.exe || req.agent || 'claude',
      text: req.text || '', headless: req.headless || '0', status: 'pending', createdAt: Date.now(),
    };
    const r = await db('POST', '/collections/agent_in_4759588622381809665/documents', { data: [doc] });
    return { ok: true, id: (r.insertedIds && r.insertedIds[0]) || '' };
  }
  if (a === 'agent_reply') {
    if (!req.id) return { ok: false, error: 'missing id' };
    const item = await db('GET', '/collections/agent_in_4759588622381809665/documents/' + encodeURIComponent(req.id));
    if (!item.deviceCode || await requireOwner(req, item.deviceCode)) return {ok:false,error:'device mismatch'};
    await db('PATCH', '/collections/agent_in_4759588622381809665/documents', {
      query: { _id: req.id },
      data: { $set: { status: 'done', reply: req.text || '', repliedAt: Date.now() } },
    });
    return { ok: true };
  }
  if (a === 'agent_result') {
    const r = await db('GET', '/collections/agent_in_4759588622381809665/documents/' + encodeURIComponent(req.id));
    if (!r.deviceCode || await requireOwner(req, r.deviceCode)) return {ok:false,error:'device mismatch'};
    return { ok: true, doc: r || {} };
  }
  // ---- 电脑端自管（exe 用配对码证明「我就是这台电脑」）----
  if (a === 'device_self_status') {
    const code = req.deviceCode || '';
    if (!code) return { ok: false, error: '缺 deviceCode' };
    // 不是自己的设备：不报错，但也别泄露归属信息
    if (await requireOwner(req, code)) return { ok: true, bound: false, owner: '', alias: '' };
    const hit = await deviceState(code);
    if (!hit) return { ok: true, bound: false, owner: '', alias: '' };
    let owner = '';
    if (hit.owner) {
      if (hit.ownerName) {
        // 认领时手机端报上来的昵称，最贴近「谁在用这台电脑」
        owner = String(hit.ownerName);
      } else if (String(hit.owner).indexOf('pair:') === 0) {
        // 配对码身份：它根本不是 users 表里的一条账号，拿它去查 uid 永远查不到，
        // 以前就是这样一路掉到兜底文案「某个账号」的。这里直说清楚。
        owner = '配对码接入 ' + code;
      } else {
        const uq = encodeURIComponent(JSON.stringify({ uid: hit.owner }));
        const uf = await db('GET', '/collections/users/documents?query=' + uq + '&limit=1');
        const u = (uf.list || [])[0];
        // 连真账号都查不到时给出可辨认的短码，别再含糊成「某个账号」
        owner = u ? (u.nickname || u.email || ('账号 #' + String(hit.owner).slice(-6)))
                  : ('账号 #' + String(hit.owner).slice(-6));
      }
    }
    return { ok: true, bound: !!hit.owner, owner: owner, alias: hit.alias || '' };
  }
  if (a === 'device_self_release' || a === 'device_remove') {
    const code = req.deviceCode || '';
    if (!code) return { ok: false, error: '缺 deviceCode' };
    const bad = await requireOwner(req, code);
    if (bad) return { ok: false, error: bad };
    const hit = await deviceState(code);
    if (!hit) return { ok: false, error: '这台电脑还没注册到云端' };
    if (!req.isDevice && !req.isAdmin && hit.owner !== req.uid) return {ok:false, error:'归属已改变'};
    if (bindings) {
      if (!await bindings.release(code, hit.owner, hit.revision)) return {ok:false, error:'归属已改变'};
      const live = runtimeDevice(code);
      if (live) live.confirmCode = '';
      return {ok:true};
    }
    await db('PATCH', '/collections/' + DEV + '/documents', {
      query: { _id: hit._id },
      data: { $set: { owner: '', ownerName: '', alias: '', confirmCode: '', releasedAt: Date.now() } },
    });
    return { ok: true };
  }
  return { ok: false, error: 'unknown action: ' + a };
}

// 网关鉴权，两种凭据都接受：
//   1) Authorization: Bearer <KC_API_KEY> —— 老版本电脑端（要管理员密钥，正在淘汰）
//   2) 设备令牌 —— 电脑端首次用「配对码 + 本机口令」换来的短凭据，见 device_auth
// 服务端永远只用自己的 KC_API_KEY 访问数据库，客户端凭据只用于证明「我是谁」。
const crypto = require('crypto');
function tokenOk(given) {
  if (!KEY) return false;
  const a = Buffer.from(String(given || ''));
  const b = Buffer.from(KEY);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// ---- 设备令牌 ----
// 设备口令（每台电脑自己生成、存在 .device-secret）在首次 device_auth 时登记成
// deviceSecret 的 sha256；以后每次换令牌都要再报一次口令，对不上就拒绝。
// 这样别人的 exe 拿不到我们的密钥，也冒充不了已有设备。
// 不设弱密钥回退：没配就是没配，宁可快速失败也不让线上裸奔。
// 与 kuaichuan-fn 的约定一致 —— 会话密钥只在 KC_SESS_SECRET 里，绝不用设备密钥顶替。
const DEV_SECRET = process.env.KC_DEV_SECRET || '';
if (!DEV_SECRET) console.error("[kuaichuan-relay] 未配置 KC_DEV_SECRET：设备令牌接口将不可用");
const sha256 = s => crypto.createHash('sha256').update(String(s)).digest('hex');
const DEV_TTL_MS = 30 * 24 * 3600 * 1000;

function mintDeviceToken(code) {
  if (!DEV_SECRET) return '';
  const body = b64u(code + '|' + (Date.now() + DEV_TTL_MS));
  const sig = crypto.createHmac('sha256', DEV_SECRET).update(body).digest('hex').slice(0, 32);
  return body + '.' + sig;
}

function deviceFromToken(tok) {
  if (!tok) return '';
  const s = String(tok);
  const i = s.lastIndexOf('.');
  if (i <= 0) return '';
  const body = s.slice(0, i);
  const sig = s.slice(i + 1);
  const want = crypto.createHmac('sha256', DEV_SECRET).update(body).digest('hex').slice(0, 32);
  const a = Buffer.from(sig), b = Buffer.from(want);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return '';
  let plain = '';
  try { plain = unb64u(body); } catch (e) { return ''; }
  const seg = plain.split('|');
  if (seg.length < 2) return '';
  const code = seg[0];
  const exp = Number(seg[1]) || 0;
  if (!code || !exp || exp < Date.now()) return '';
  return code;
}

// 登录 token 校验，规则必须和 kuaichuan-fn 完全一致：
//   body  = base64url(uid + '|' + expireMs)      // + → - , / → _ , 去掉尾部 =
//   token = body + '.' + hmacSha256(body, SESS_SECRET).hex.slice(0, 32)
// 先用 HMAC 防伪造，再解析出 uid。任何一步不对都返回空串（= 匿名）。
// 登录会话密钥必须独立配置，绝不回退到设备密钥或硬编码值。
// 缺配置时 uidFromToken() 会返回空串（= 匿名），登录类操作应报「未配置」。
const SESS_SECRET = process.env.KC_SESS_SECRET || '';
if (!SESS_SECRET) console.error("[kuaichuan-relay] 未配置 KC_SESS_SECRET：登录会话校验将不可用");
const b64u = s => Buffer.from(s).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64u = s => Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString();

// 会话令牌：给「凭配对码认领」的手机端发一张，格式与 uidFromToken 完全一致。
function mintSess(uid) {
  if (!SESS_SECRET) return '';
  const body = b64u(uid + '|' + (Date.now() + DEV_TTL_MS));
  const sig = crypto.createHmac('sha256', SESS_SECRET).update(body).digest('hex').slice(0, 32);
  return body + '.' + sig;
}
function uidFromToken(tok) {
  if (!tok || !SESS_SECRET) return '';
  const s = String(tok);
  const i = s.lastIndexOf('.');
  if (i <= 0) return '';
  const body = s.slice(0, i);
  const sig = s.slice(i + 1);
  const want = crypto.createHmac('sha256', SESS_SECRET).update(body).digest('hex').slice(0, 32);
  const a = Buffer.from(sig);
  const b = Buffer.from(want);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return '';
  let plain = '';
  try { plain = unb64u(body); } catch (e) { return ''; }
  const seg = plain.split('|');
  if (seg.length < 2) return '';
  const uid = seg[0];
  const exp = Number(seg[1]) || 0;
  if (!uid || !exp || exp < Date.now()) return '';
  return uid;
}

const server = http.createServer((req, res) => {
  const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Content-Type, Authorization', 'Access-Control-Allow-Methods': 'POST, GET, OPTIONS' };
  if (req.method === 'OPTIONS') { res.writeHead(204, cors); return res.end(); }
  // 平台健康检查用：不碰数据库、不暴露环境信息
  if (req.method === 'GET' && req.url === '/health') {
    res.writeHead(200, Object.assign({ 'Content-Type': 'application/json; charset=utf-8' }, cors));
    return res.end(JSON.stringify({ ok: true, svc: 'kuaichuan-relay', bindingProtocol: bindings ? 1 : 0 }));
  }
  const auth = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  let raw = '';
  req.on('data', c => raw += c);
  req.on('end', async () => {
    let p = {};
    if (raw) { try { p = JSON.parse(raw); } catch (e) { p = {}; } }
    const act = p.action || 'poll';
    // 设备令牌：头部优先，其次 Authorization（老 exe 只发 Bearer）
    const dev = deviceFromToken(String(req.headers['x-kc-device'] || auth));
    const keyOk = tokenOk(auth);
    // 云托管：平台会注入 x-wx-openid（走 callContainer 时的用户身份）。
    // 有它就说明请求来自同环境的小程序，不再要求 API Key —— 客户端不该带密钥。
    // 公网入口不信任未经签名的身份头。
    // 会话令牌（手机端「配对码认领」后拿到的那张）也算合法身份
    const uidTok = uidFromToken(String(req.headers['x-kc-token'] || ''));
    if (!keyOk && !dev && !uidTok && act !== 'device_auth' && act !== 'claim') {
      res.writeHead(401, Object.assign({ 'Content-Type': 'application/json; charset=utf-8' }, cors));
      return res.end(JSON.stringify({ ok: false, error: KEY ? 'unauthorized' : 'KC_API_KEY 未配置' }));
    }
    // 调用方身份：小程序网关会把登录 token 透传成 x-kc-token。
    // 这个 token 和 kuaichuan-fn 用的是同一套签发规则，所以能直接解出 uid。
    // 解不出来就是匿名调用 —— 匿名一律当「没有自己的设备」处理。
    p.uid = uidTok || '';
    // 身份上下文交给 handle：管理员密钥 / 设备令牌
    p.isAdmin = keyOk;
    p.isDevice = !!dev;
    // 设备令牌只能操作自己那台设备：客户端报的 deviceCode 一律覆盖成令牌里的。
    if (dev) {
      if (p.deviceCode && String(p.deviceCode) !== dev) {
        res.writeHead(403, Object.assign({ 'Content-Type': 'application/json; charset=utf-8' }, cors));
        return res.end(JSON.stringify({ ok: false, error: 'device mismatch' }));
      }
      p.deviceCode = dev;
    }
    let out;
    try { out = await handle(p); } catch (e) {
      res.writeHead(503, Object.assign({ 'Content-Type': 'application/json; charset=utf-8' }, cors));
      return res.end(JSON.stringify({ ok:false, error:'服务暂不可用，请稍后重试' }));
    }
    res.writeHead(out.ok ? 200 : 400, Object.assign({ 'Content-Type': 'application/json; charset=utf-8' }, cors));
    res.end(JSON.stringify(out));
  });
});
async function init() {
  if (bindings) await bindings.init();
}
if (require.main === module) init().then(() => {
  server.listen(PORT, () => console.log('[kuaichuan-relay] storage=' + STORE + ' port=' + PORT));
}).catch(err => {
  // 云端部署日志只收 stdout/stderr，把原因打全才能判断是 RPC 权限还是托管身份问题
  console.error('[kuaichuan-relay] 绑定数据库初始化失败，已停止启动：' +
    (err && err.message ? err.message : String(err)));
  process.exit(1);
});
module.exports = { server, init };
