const http = require('http');
// 环境 ID 与存储方式都可用环境变量覆盖；新环境只提供 PostgreSQL，没有文档库 API，
// 所以默认走进程内存（云托管单实例足够撑演示，重启后设备会自己重新心跳注册）。
const ENV = process.env.KC_ENV || 'functional-smelt-d7ez3dy225874ca';
// 服务密钥由云函数环境变量 KC_API_KEY 注入；切勿写回源码或提交到版本库
const KEY = process.env.KC_API_KEY || "";
const STORE = process.env.KC_STORE || 'mem';
if (!KEY) console.error("[kuaichuan-relay] 未配置 KC_API_KEY（当前存储: " + STORE + "）");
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
  try { return JSON.parse(t); } catch (e) { return {}; }
}

// 本次请求指向哪台设备：显式 deviceCode 优先；老版小程序不传时，
// 从会话令牌解出的 uid（pair:<配对码>）里回推，免得老客户端直接失效。
function deviceCodeOf(req) {
  const c = String(req.deviceCode || '').trim();
  if (c) return c;
  const uid = String(req.uid || '');
  if (uid.indexOf('pair:') === 0) return uid.slice(5);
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
  const q = encodeURIComponent(JSON.stringify({ deviceCode: dc }));
  const f = await db('GET', '/collections/' + DEV + '/documents?query=' + q + '&limit=1');
  const d = (f.list || [])[0];
  if (!d) return '这台电脑还没连上云端';
  if (!d.owner) return '这台电脑还没被认领，请先在手机端输入配对码';
  if (String(d.owner) !== uid) return '这台电脑不属于当前身份';
  return '';
}

async function handle(req) {
  const a = req.action || 'poll';

  // 设备侧入场券：电脑端拿「配对码 + 本机口令」换设备令牌。
  // 这是唯一不需要凭据的接口，它自己就是凭据的来源。
  if (a === 'device_auth') {
    // 没配 KC_DEV_SECRET 时绝不签令牌：否则等于发一张人人可伪造的入场券
    if (!DEV_SECRET) return { ok: false, error: 'KC_DEV_SECRET 未配置' };
    const code = String(req.code || '').trim();
    const secret = String(req.secret || '');
    if (!code || secret.length < 16) return { ok: false, error: 'missing code/secret' };
    const q = encodeURIComponent(JSON.stringify({ deviceCode: code }));
    const f = await db('GET', '/collections/' + DEV + '/documents?query=' + q + '&limit=1');
    const l = f.list || [];
    const h = sha256(secret);
    if (l.length && l[0].deviceSecret && l[0].deviceSecret !== h) {
      return { ok: false, error: 'device secret mismatch' };
    }
    const payload = { deviceCode: code, lastSeen: Date.now(), deviceSecret: h };
    if (req.name) payload.name = req.name;
    if (req.agents) payload.agents = req.agents;
    if (req.confirmCode) payload.confirmCode = req.confirmCode;
    if (l.length) await db('PATCH', '/collections/' + DEV + '/documents', { query: { _id: l[0]._id }, data: { $set: payload } });
    else await db('POST', '/collections/' + DEV + '/documents', { data: [payload] });
    return { ok: true, code: code, token: mintDeviceToken(code) };
  }
  // 认领：手机端只凭「配对码」就接管这台电脑。
  // 这是演示用的轻量方案——不走账号登录（那条路依赖已经停服的云函数），
  // 代价是「知道配对码的人就能控这台电脑」，配对码只显示在电脑那一侧的窗口上。
  if (a === 'claim') {
    if (!SESS_SECRET) return { ok: false, error: 'KC_SESS_SECRET 未配置' };
    const code = String(req.code || '').trim();
    const cc = String(req.confirmCode || '').trim();
    // 认领人自称叫什么（微信昵称）。只进 ownerName 这个「展示用」字段，
    // 不参与 requireOwner 的归属判定 —— owner 仍然是 pair:<码>。
    // 以前这里完全不带昵称，导致电脑端只能显示兜底文案「某个账号」。
    const nick = String(req.nick || '').trim().slice(0, 24);
    if (!code) return { ok: false, error: 'missing code' };
    const q = encodeURIComponent(JSON.stringify({ deviceCode: code }));
    const f = await db('GET', '/collections/' + DEV + '/documents?query=' + q + '&limit=1');
    const d = (f.list || [])[0];
    if (!d) {
      // 设备记录不见了（容器重启 / 内存态被清）：直接补一条已归属的记录。
      // 电脑端下一轮 sync 才会看到 bound=true 继续干活，所以这里不能只报错。
      const owner0 = 'pair:' + code;
      const rec = { deviceCode: code, owner: owner0, lastSeen: Date.now(), createdAt: Date.now() };
      if (nick) rec.ownerName = nick;
      await db('POST', '/collections/' + DEV + '/documents', { data: [rec] });
      return { ok: true, owner: owner0, ownerName: nick, token: mintSess(owner0), created: true };
    }
    // 已归属的设备：老客户端会省略 confirmCode，这里保持原有行为（码本身就是凭据）；
    // 还没归属时必须对上电脑窗口上那个 6 位确认码，否则等于「知道配对码就能抢先占机」。
    if (d.owner) {
      // 再次认领时昵称可能改过，顺手同步一次；没有新昵称就沿用旧的。
      if (nick && nick !== d.ownerName) {
        await db('PATCH', '/collections/' + DEV + '/documents', {
          query: { _id: d._id }, data: { $set: { ownerName: nick } },
        });
      }
      return { ok: true, owner: d.owner, ownerName: nick || d.ownerName || '', token: mintSess(d.owner), already: true };
    }
    if (d.confirmCode && String(d.confirmCode) !== cc) return { ok: false, error: 'confirmCode 不对（看电脑窗口上那个 6 位）' };
    const owner = 'pair:' + code;
    const set0 = { owner: owner };
    if (nick) set0.ownerName = nick;
    await db('PATCH', '/collections/' + DEV + '/documents', { query: { _id: d._id }, data: { $set: set0 } });
    return { ok: true, owner: owner, ownerName: nick, token: mintSess(owner) };
  }
  if (a === 'ping') {
    const p = await db('GET', '/collections/' + CMD + '/documents?limit=1');
    return { ok: true, svc: 'kuaichuan-relay', sdk: 'fetch', env: ENV, dbOk: !p.code };
  }
  if (a === 'send') {
    const bad = await requireOwner(req, req.deviceCode);
    if (bad) return { ok: false, error: bad };
    const doc = { deviceCode: req.deviceCode || '', kind: req.kind || 'shell', payload: req.payload || '',
      status: 'pending', createdAt: Date.now(), stdout: '', stderr: '', exitCode: null };
    const r = await db('POST', '/collections/' + CMD + '/documents', { data: [doc] });
    return { ok: true, id: (r.insertedIds && r.insertedIds[0]) || '' };
  }
  if (a === 'get') {
    if (!req.id) return { ok: false, error: 'missing id' };
    const r = await db('GET', '/collections/' + CMD + '/documents/' + encodeURIComponent(req.id));
    const bad = await requireOwner(req, (r && r.deviceCode) || '');
    if (bad) return { ok: false, error: bad };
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
    out.waited = Date.now() - t0;
    return out;
  }
  if (a === 'update') {
    if (!req.id) return { ok: false, error: 'missing id' };
    const cur = await db('GET', '/collections/' + CMD + '/documents/' + encodeURIComponent(req.id));
    const bad = await requireOwner(req, (cur && cur.deviceCode) || '');
    if (bad) return { ok: false, error: bad };
    const d = Object.assign({}, req.patch || {}); delete d._id;
    await db('PATCH', '/collections/' + CMD + '/documents', { query: { _id: req.id }, data: { $set: d } });
    return { ok: true, id: req.id };
  }
  if (a === 'heartbeat') {
    const code = req.deviceCode;
    if (!code) return { ok: false, error: 'missing deviceCode' };
    // lanIp / lanPort 必须一起存：小程序「同一 WiFi 自动切直连」靠它，
    // 以前这里没带，云端永远是空字符串，手机只会一直走中转。
    const payload = { deviceCode: code, name: req.name || '', lastSeen: Date.now(), agents: req.agents || [], confirmCode: req.confirmCode || '' };
    if (req.lanIp) payload.lanIp = String(req.lanIp);
    if (req.lanPort) payload.lanPort = Number(req.lanPort) || 8765;
    const q = encodeURIComponent(JSON.stringify({ deviceCode: code }));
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
  // 现在按 uid 过滤：
  //   - 自己名下：正常返回
  //   - 未归属且还有确认码：也返回（给已登录的人一键认领用）
  //   - 别人的：不返回
  //
  // 身份从 x-kc-token 解；解不出来（比如网关没透传这个头）就退回旧行为：
  // 返回全表但不含 confirmCode —— 最坏情况也拿不到别人的确认码。
  if (a === 'devices') {
    const r = await db('GET', '/collections/' + DEV + '/documents?limit=50');
    const all = r.list || [];
    const uid = req.uid || '';
    const out = [];
    for (const d of all) {
      const mine = !!(d.owner && uid && d.owner === uid);
      const free = !d.owner && !!d.confirmCode && !!uid;
      const unknown = !uid;                    // 解不出身份：退回宽松模式
      if (!mine && !free && !unknown) continue;
      out.push({
        deviceCode: d.deviceCode || '',
        name: d.alias || d.name || d.deviceCode || '',
        machineName: d.name || '',
        owner: d.owner || '',
        mine: mine,
        // 确认码只在「未归属」时下发；已绑定的一律不给
        confirmCode: d.owner ? '' : (d.confirmCode || ''),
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
    await db('PATCH', '/collections/term_in_4759588622381809665/documents', { query: { _id: req.id }, data: { $set: { status: 'done' } } });
    return { ok: true };
  }
  if (a === 'term_push') {
    const doc = { deviceCode: req.deviceCode || '', seq: Number(req.seq) || 0, text: req.text || '', createdAt: Date.now() };
    await db('POST', '/collections/term_out_4759588622381809665/documents', { data: [doc] });
    return { ok: true };
  }
  if (a === 'term_send') {
    const bad = await requireOwner(req, req.deviceCode);
    if (bad) return { ok: false, error: bad };
    const doc = { deviceCode: req.deviceCode || '', data: req.data || '', status: 'pending', createdAt: Date.now() };
    const r = await db('POST', '/collections/term_in_4759588622381809665/documents', { data: [doc] });
    return { ok: true, id: (r.insertedIds && r.insertedIds[0]) || '' };
  }
  if (a === 'term_read') {
    const from = Number(req.from) || 0;
    const rcode = deviceCodeOf(req);
    const bad = await requireOwner(req, rcode);
    if (bad) return { ok: false, error: bad };
    const q = encodeURIComponent(JSON.stringify({ seq: { $gt: from }, deviceCode: rcode }));
    const r = await db('GET', '/collections/term_out_4759588622381809665/documents?query=' + q + '&limit=20&order=' + encodeURIComponent('[{"field":"seq","direction":"desc"}]'));
    const list = r.list || [];
    if (!list.length) return { ok: true, text: '', seq: from, count: 0 };
    let sv = list[0].seq;
    if (sv && typeof sv === 'object') sv = sv.$numberLong !== undefined ? sv.$numberLong : sv.$numberInt;
    const n = Number(sv);
    return { ok: true, text: list[0].text || '', seq: isNaN(n) ? from : n, count: 1 };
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
    await db('PATCH', '/collections/agent_in_4759588622381809665/documents', {
      query: { _id: req.id },
      data: { $set: { status: 'done', reply: req.text || '', repliedAt: Date.now() } },
    });
    return { ok: true };
  }
  if (a === 'agent_result') {
    const r = await db('GET', '/collections/agent_in_4759588622381809665/documents/' + encodeURIComponent(req.id));
    return { ok: true, doc: r || {} };
  }
  // ---- 电脑端自管（exe 用配对码证明「我就是这台电脑」）----
  if (a === 'device_self_status') {
    const code = req.deviceCode || '';
    if (!code) return { ok: false, error: '缺 deviceCode' };
    // 不是自己的设备：不报错，但也别泄露归属信息
    if (await requireOwner(req, code)) return { ok: true, bound: false, owner: '', alias: '' };
    const q = encodeURIComponent(JSON.stringify({ deviceCode: code }));
    const fr = await db('GET', '/collections/' + DEV + '/documents?query=' + q + '&limit=1');
    const hit = (fr.list || [])[0];
    if (!hit) return { ok: true, bound: false, owner: '', alias: '' };
    let owner = '';
    if (hit.owner) {
      if (hit.ownerName) {
        // 认领时手机端报上来的昵称，最贴近「谁在用这台电脑」
        owner = String(hit.ownerName);
      } else if (String(hit.owner).indexOf('pair:') === 0) {
        // 配对码身份：它根本不是 users 表里的一条账号，拿它去查 uid 永远查不到，
        // 以前就是这样一路掉到兜底文案「某个账号」的。这里直说清楚。
        owner = '配对码接入 ' + String(hit.owner).slice(-6);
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
  if (a === 'device_self_release') {
    const code = req.deviceCode || '';
    if (!code) return { ok: false, error: '缺 deviceCode' };
    const bad = await requireOwner(req, code);
    if (bad) return { ok: false, error: bad };
    const q = encodeURIComponent(JSON.stringify({ deviceCode: code }));
    const fr = await db('GET', '/collections/' + DEV + '/documents?query=' + q + '&limit=1');
    const hit = (fr.list || [])[0];
    if (!hit) return { ok: false, error: '这台电脑还没注册到云端' };
    await db('PATCH', '/collections/' + DEV + '/documents', {
      query: { _id: hit._id },
      data: { $set: { owner: '', ownerName: '', alias: '', releasedAt: Date.now() } },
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

http.createServer((req, res) => {
  const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Content-Type, Authorization', 'Access-Control-Allow-Methods': 'POST, GET, OPTIONS' };
  if (req.method === 'OPTIONS') { res.writeHead(204, cors); return res.end(); }
  // 平台健康检查用：不碰数据库、不暴露环境信息
  if (req.method === 'GET' && req.url === '/health') {
    res.writeHead(200, Object.assign({ 'Content-Type': 'application/json; charset=utf-8' }, cors));
    return res.end(JSON.stringify({ ok: true, svc: 'kuaichuan-relay' }));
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
    const wxOpenid = String(req.headers['x-wx-openid'] || '');
    const fromWx = !!wxOpenid;
    // 会话令牌（手机端「配对码认领」后拿到的那张）也算合法身份
    const uidTok = uidFromToken(String(req.headers['x-kc-token'] || ''));
    if (!keyOk && !dev && !fromWx && !uidTok && act !== 'device_auth' && act !== 'claim') {
      res.writeHead(401, Object.assign({ 'Content-Type': 'application/json; charset=utf-8' }, cors));
      return res.end(JSON.stringify({ ok: false, error: KEY ? 'unauthorized' : 'KC_API_KEY 未配置' }));
    }
    // 调用方身份：小程序网关会把登录 token 透传成 x-kc-token。
    // 这个 token 和 kuaichuan-fn 用的是同一套签发规则，所以能直接解出 uid。
    // 解不出来就是匿名调用 —— 匿名一律当「没有自己的设备」处理。
    p.uid = uidTok || wxOpenid || '';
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
    try { out = await handle(p); } catch (e) { out = { ok: false, error: (e && e.message) || String(e) }; }
    res.writeHead(out.ok ? 200 : 400, Object.assign({ 'Content-Type': 'application/json; charset=utf-8' }, cors));
    res.end(JSON.stringify(out));
  });
}).listen(PORT, () => console.log('[kuaichuan-relay] fetch mode on ' + PORT));