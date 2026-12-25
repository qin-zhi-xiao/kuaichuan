'use strict';

// Durable ownership only. Heartbeats, confirmation codes, commands, tokens,
// terminal frames and LAN addresses never enter this schema.
const columns = `code AS "deviceCode", owner, owner_name AS "ownerName", revision`;

class Bindings {
  constructor(db) {
    this.db = db;
  }

  async init() {
    // A pre-provisioned runtime role can run with no DDL permissions.
    const existing = await this.db.query("SELECT to_regclass('kc_private.bindings') AS name");
    if (existing.rows[0].name) {
      await this.db.query(`SELECT ${columns}, secret_hash FROM kc_private.bindings LIMIT 0`);
      return;
    }
    await this.db.query('CREATE SCHEMA IF NOT EXISTS kc_private');
    await this.db.query(`CREATE TABLE IF NOT EXISTS kc_private.bindings (
      code text PRIMARY KEY,
      secret_hash text NOT NULL,
      owner text NOT NULL DEFAULT '',
      owner_name text NOT NULL DEFAULT '',
      revision bigint NOT NULL DEFAULT 0
    )`);
    await this.db.query(`CREATE UNIQUE INDEX IF NOT EXISTS kc_binding_owner
      ON kc_private.bindings(owner) WHERE owner <> ''`);
  }

  async register(code, hash) {
    // A restart must not change either the owner or an existing device secret.
    const result = await this.db.query(`INSERT INTO kc_private.bindings AS b (code, secret_hash)
      VALUES ($1, $2) ON CONFLICT (code) DO UPDATE SET code = excluded.code
      WHERE b.secret_hash = excluded.secret_hash RETURNING ${columns}`, [code, hash]);
    return result.rows[0];
  }

  async get(code) {
    const r = await this.db.query(`SELECT ${columns} FROM kc_private.bindings WHERE code=$1`, [code]);
    return r.rows[0];
  }

  async list(req) {
    if (req.isDevice) return [await this.get(req.deviceCode)].filter(Boolean);
    if (req.isAdmin && !req.uid) {
      return (await this.db.query(`SELECT ${columns} FROM kc_private.bindings LIMIT 50`)).rows;
    }
    if (!req.uid) return [];
    return (await this.db.query(`SELECT ${columns} FROM kc_private.bindings WHERE owner=$1`, [req.uid])).rows;
  }

  async claim(code, revision, owner, nick) {
    const r = await this.db.query(`UPDATE kc_private.bindings
      SET owner=$3, owner_name=$4, revision=revision+1
      WHERE code=$1 AND revision=$2 AND owner='' RETURNING code`, [code, revision, owner, nick]);
    return r.rows.length === 1;
  }

  async renameOwner(code, owner, nick) {
    await this.db.query(`UPDATE kc_private.bindings SET owner_name=$3
      WHERE code=$1 AND owner=$2`, [code, owner, nick]);
  }

  async release(code, owner, revision) {
    const r = await this.db.query(`UPDATE kc_private.bindings
      SET owner='', owner_name='', revision=revision+1
      WHERE code=$1 AND owner=$2 AND revision=$3 RETURNING code`, [code, owner, revision]);
    return r.rows.length === 1;
  }
}

// CloudBase hosted PostgreSQL has no user-managed LOGIN roles. Use an
// allowlisted RPC with the hosting platform's short-lived service identity.
class HostedBindings {
  constructor(client) { this.client = client; }

  async call(operation, args) {
    const {data, error} = await this.client.rpc('kc_binding_v1', {operation, args});
    if (error || !data || typeof data !== 'object') {
      // 云托管容器没有交互式终端，只能靠启动日志定位托管身份 / RPC 权限问题
      const reason = error && (error.message || error.msg || error.code) || JSON.stringify(error || {});
      console.error('[kuaichuan-relay] 绑定服务 RPC 失败：' + reason +
        ' data=' + JSON.stringify(data === undefined ? null : data));
      throw new Error('绑定服务暂不可用');
    }
    return data;
  }

  async init() {
    if ((await this.call('check', {})).version !== 1) throw new Error('绑定服务版本不匹配');
  }
  async register(code, hash) { return (await this.call('register', {code, hash})).row; }
  async get(code) { return (await this.call('get', {code})).row; }
  async list(req) {
    if (req.isDevice) return [await this.get(req.deviceCode)].filter(Boolean);
    return req.uid ? this.call('list', {owner:req.uid}) : [];
  }
  async claim(code, revision, owner, nick) {
    return (await this.call('claim', {code, revision, owner, nick})).changed === true;
  }
  async release(code, owner, revision) {
    return (await this.call('release', {code, owner, revision})).changed === true;
  }
  async renameOwner(code, owner, nick) { await this.call('rename', {code, owner, nick}); }
}

function connect(url, env) {
  if (!url && process.env.KC_STORE === 'cloudbase') {
    const app = require('@cloudbase/node-sdk').init({env});
    return new HostedBindings(app.rdb());
  }
  if (!url) throw new Error('未配置 KC_DATABASE_URL，无法持久化设备绑定');
  const { Pool } = require('pg');
  const pool = new Pool({ connectionString: url, max: 4, connectionTimeoutMillis: 5000, query_timeout: 8000 });
  pool.on('error', () => console.error('[relay] 绑定数据库连接中断'));
  return new Bindings(pool);
}

module.exports = { Bindings, HostedBindings, connect };
