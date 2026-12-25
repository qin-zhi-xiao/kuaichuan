// Isolated HTTP integration test; never contacts the deployed service.
const test = require('node:test');
const assert = require('node:assert/strict');
process.env.KC_STORE = 'mem';
process.env.NODE_ENV = 'test';
delete process.env.KC_DATABASE_URL;
process.env.KC_API_KEY = 'local-test-admin';
process.env.KC_DEV_SECRET = 'local-test-device-signing-secret';
process.env.KC_SESS_SECRET = 'local-test-session-signing-secret';
const { server } = require('../cloud/kuaichuan-relay/index.js');

test('relay routes terminal frames, input and close acknowledgements by device and session', async () => {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}`;
  async function call(action, payload, token, device = false) {
    const headers = { 'Content-Type': 'application/json' };
    headers[device ? 'Authorization' : 'x-kc-token'] = device ? 'Bearer ' + token : token;
    const r = await fetch(url, { method: 'POST', headers, body: JSON.stringify({ action, ...payload }) });
    return r.json();
  }
  try {
    const a = await call('device_auth', { code: '111111', secret: 'local-device-a-secret', confirmCode: '123456' }, '');
    const b = await call('device_auth', { code: '222222', secret: 'local-device-b-secret', confirmCode: '234567' }, '');
    assert.ok(a.token && b.token);
    for (const [code, token] of [['111111', a.token], ['222222', b.token]]) {
      assert.equal((await call('heartbeat', { deviceCode: code, sessionProtocol: 1, confirmCode: code === '111111' ? '123456' : '234567' }, token, true)).ok, true);
    }
    assert.equal((await call('claim', { code:'333333' }, '')).ok, false);
    assert.equal((await call('claim', { code:'111111' }, '')).ok, false);
    const user = await call('claim', { code: '111111', confirmCode: '123456' }, '');
    assert.ok(user.token);
    assert.equal((await call('claim', {code:'111111'}, '')).ok, false);
    assert.equal((await call('claim', {code:'111111'}, user.token)).ok, true);
    assert.equal((await call('sync', {deviceCode:'111111'}, user.token)).ok, false);
    assert.deepEqual((await call('devices', {}, user.token)).list.map(d=>d.deviceCode), ['111111']);
    for (const [sid, text] of [['tab_a', 'LEFT'], ['tab_b', 'RIGHT']]) {
      assert.equal((await call('term_push', { deviceCode: '111111', sid, seq: 100, text }, a.token, true)).ok, true);
    }
    const left = await call('term_read', { deviceCode: '111111', sid: 'tab_a' }, user.token);
    assert.equal(left.text, 'LEFT');
    assert.equal(left.sessionProtocol, 1);
    assert.equal((await call('term_read', { deviceCode: '111111', sid: 'tab_b' }, user.token)).text, 'RIGHT');
    assert.equal((await call('term_read', { deviceCode: '111111', sid: 'missing' }, user.token)).text, '');
    assert.equal((await call('term_read', { deviceCode: '222222', sid: 'tab_a' }, user.token)).ok, false);
    const sent = await call('term_send', { deviceCode: '111111', sid: 'tab_a', op: 'close' }, user.token);
    assert.ok(sent.id);
    const sync = await call('sync', { deviceCode: '111111' }, a.token, true);
    assert.equal(sync.termIn[0].sid, 'tab_a');
    assert.equal(sync.termIn[0].op, 'close');
    assert.equal((await call('sync', { deviceCode: '222222' }, b.token, true)).termIn.length, 0);
    assert.equal((await call('term_result', { id: sent.id }, user.token)).status, 'pending');
    assert.equal((await call('term_ack', { id: sent.id }, b.token, true)).ok, false);
    assert.equal((await call('term_ack', { id: sent.id }, a.token, true)).ok, true);
    assert.equal((await call('term_result', { id: sent.id }, user.token)).status, 'done');
    assert.equal((await call('term_send', { deviceCode: '111111', sid: 'main', op: 'close' }, user.token)).ok, false);
    assert.equal((await call('term_send', { deviceCode: '111111', sid: '../bad', op: 'open' }, user.token)).ok, false);
    const config = { deviceCode: '111111', kind: 'config', payload: JSON.stringify({ action: 'configs' }) };
    assert.equal((await call('send', config, user.token)).ok, false, 'old desktop cannot receive config commands');
    assert.equal((await call('heartbeat', { deviceCode: '111111', configProtocol: 1 }, user.token)).ok, false);
    await call('heartbeat', { deviceCode: '111111', configProtocol: 1, sessionProtocol: 1 }, a.token, true);
    const request = await call('send', config, user.token);
    assert.ok(request.id);
    const pending = await call('sync', { deviceCode: '111111' }, a.token, true);
    assert.equal(pending.commands[0].kind, 'config');
    assert.ok(pending.commands[0].expiresAt > Date.now());
    assert.equal((await call('send', { ...config, payload: JSON.stringify({ action: 'exec' }) }, user.token)).ok, false);
    assert.equal((await call('send', { ...config, deviceCode: '222222' }, user.token)).ok, false);
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
});
