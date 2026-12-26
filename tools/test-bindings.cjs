// Only a local PostgreSQL engine and a loopback listener, never deployment credentials.
const test = require('node:test');
const assert = require('node:assert/strict');
const local = require('node:module').createRequire(require.resolve('../cloud/kuaichuan-relay'));
const { PGlite } = local('@electric-sql/pglite');
const storage = local('./bindings');
const file = local.resolve('./index.js');
Object.assign(process.env, {
  NODE_ENV: 'test', KC_STORE: 'postgres', KC_DATABASE_URL: 'local-test-only',
  KC_API_KEY: 'test-admin', KC_DEV_SECRET: 'test-dev-secret', KC_SESS_SECRET: 'test-session-secret'
});

for (const hosted of [false,true]) test((hosted ? 'managed RPC' : 'direct PG') + ': persistent claims survive cold starts and real revocation is final', async t => {
  let db = new PGlite();
  if (hosted) {
    await db.exec('CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;');
    await db.exec(require('node:fs').readFileSync(local.resolve('./bindings.sql'),'utf8'));
    for (const role of ['anon','authenticated','service_role']) {
      const result = await db.query(`SELECT has_function_privilege($1,'public.kc_binding_v1(text,jsonb)','execute') AS rpc,
        has_table_privilege($1,'kc_private.bindings','select') AS direct`,[role]);
      assert.equal(result.rows[0].rpc,role==='service_role');
      assert.equal(result.rows[0].direct,false);
    }
  }
  let relay;
  let fail = false;
  const original = storage.connect;
  storage.connect = () => hosted ? new storage.HostedBindings({
    async rpc(name, { operation, args }) {
      assert.equal(name, 'kc_binding_v1');
      if (fail) return {error:'unavailable'};
      const result = await db.query('SELECT public.kc_binding_v1($1,$2::jsonb) AS result',[operation,JSON.stringify(args)]);
      return { data:result.rows[0].result };
    }
  }) : new storage.Bindings({
    query(sql, params) {
      if (fail) throw Error('private connection details');
      return db.query(sql, params);
    }
  });
  async function stop() {
    if (!relay) return;
    relay.server.closeAllConnections();
    await new Promise(resolve => relay.server.close(resolve));
    delete require.cache[file];
    relay = null;
  }
  async function start() {
    relay = require(file);
    await relay.init();
    await new Promise(resolve => relay.server.listen(0, '127.0.0.1', resolve));
  }
  t.after(async () => {
    storage.connect = original;
    await stop();
    await db.close();
  });
  async function call(action, data={}, user='', device='') {
    const url = `http://127.0.0.1:${relay.server.address().port}`;
    const r = await fetch(url, {
      method:'POST', body:JSON.stringify({action,...data}),
      headers:{'content-type':'application/json','x-kc-token':user,authorization:'Bearer '+device}
    });
    return {status:r.status, ...await r.json()};
  }
  const code = '112233', secret = 'test-device-secret-001', confirmCode='223344';
  const enroll = () => call('device_auth', {code,secret,confirmCode});
  const query = user => call('binding_status', {deviceCode:code}, user);
  await start();
  const a = await enroll();
  assert.ok(a.token);
  const pair = () => call('claim',{code,confirmCode,nick:'test'});
  const attempts = await Promise.all([pair(), pair()]);
  assert.equal(attempts.filter(r => r.ok).length, 1);
  const user = attempts.find(r => r.ok).token;
  assert.equal((await query(user)).state, 'bound');
  assert.equal((await call('device_auth',{code,secret:'wrong-secret-of-sufficient-length'})).ok,false);
  const b = await enroll();
  assert.equal((await call('device_self_status',{},'',b.token)).bound,true);
  assert.equal((await call('heartbeat',{confirmCode,lanIp:'192.0.2.1'},'',b.token)).ok,true);
  // 正常心跳 → lastSeen 新鲜；退出前的下线心跳 → lastSeen 清零但绑定关系保留
  assert.ok((await call('devices',{},user)).list[0].lastSeen > 0);
  assert.equal((await call('heartbeat',{offline:true},'',b.token)).ok,true);
  const offline = (await call('devices',{},user)).list[0];
  assert.equal(offline.lastSeen,0);
  assert.equal(offline.owner.startsWith('pair:'),true);
  assert.equal((await call('device_self_status',{},'',b.token)).bound,true);
  assert.equal((await call('heartbeat',{sessionProtocol:1},'',b.token)).ok,true);
  assert.ok((await call('devices',{},user)).list[0].lastSeen > 0);
  const stored = (await db.query('SELECT * FROM kc_private.bindings')).rows[0];
  assert.deepEqual(Object.keys(stored).sort(),['code','owner','owner_name','revision','secret_hash']);
  assert.notEqual(stored.secret_hash,secret);
  await stop();
  const snapshot = await db.dumpDataDir();
  await db.close();
  db = new PGlite({loadDataDir:snapshot});
  await start();
  const devices = await call('devices',{},user);
  assert.deepEqual(devices.list.map(d=>d.deviceCode),[code]);
  assert.equal(devices.list[0].lastSeen,undefined);
  assert.equal(devices.list[0].lanIp,'');
  assert.equal((await call('sync',{},'',b.token)).bound,true);
  assert.equal((await call('device_self_status',{},'',(await enroll()).token)).bound,true);
  assert.equal((await call('claim',{code},user)).already,true);
  fail = true;
  assert.equal((await call('devices',{},user)).status,503);
  assert.equal((await query(user)).state,undefined);
  fail = false;
  assert.equal((await query(user)).state,'bound');
  assert.equal((await call('device_remove',{deviceCode:code},user)).ok,true);
  assert.equal((await query(user)).state,'revoked');
  assert.equal((await pair()).ok,false);
  await stop();
  await start();
  assert.equal((await query(user)).state,'revoked');
  assert.equal((await call('claim',{code},user)).ok,false);
  const next = await call('device_auth',{code,secret,confirmCode:'334455'});
  const other = await call('claim',{code,confirmCode:'334455'});
  assert.ok(other.token);
  assert.equal((await call('device_remove',{deviceCode:code},user)).ok,false);
  assert.equal((await query(other.token)).state,'bound');
  assert.equal((await call('device_self_release',{},'',next.token)).ok,true);
  assert.equal((await query(other.token)).state,'revoked');
});
