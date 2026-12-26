// Exercise per-agent profile endpoints with an isolated USERPROFILE.
// Never touches the real user's agent configuration files.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const { spawn } = require('node:child_process');

(async () => {
  const listener = net.createServer();
  await new Promise(resolve => listener.listen(0, '127.0.0.1', resolve));
  const port = listener.address().port;
  await new Promise(resolve => listener.close(resolve));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kuaichuan-profiles-'));
  const home = path.join(dir, 'home');
  const local = path.join(dir, 'local');
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(local, { recursive: true });
  const exe = path.join(dir, 'kuaichuan.exe');
  const source = process.argv[2] ? path.resolve(process.argv[2]) : path.join(__dirname, '..', 'pc', 'target', 'release', 'kuaichuan.exe');
  fs.copyFileSync(source, exe);
  const child = spawn(exe, ['--lan', '--port', String(port), '--token', 'profile-test'], {
    cwd: dir,
    windowsHide: true,
    stdio: 'ignore',
    env: Object.assign({}, process.env, { USERPROFILE: home, LOCALAPPDATA: local })
  });
  const call = async (endpoint, data) => {
    const r = await fetch(`http://127.0.0.1:${port}${endpoint}`, {
      method: data ? 'POST' : 'GET',
      headers: { 'X-KC-Token': 'profile-test', 'Content-Type': 'application/json' },
      body: data ? JSON.stringify(data) : undefined, signal: AbortSignal.timeout(3000)
    });
    return r.json();
  };
  try {
    let ready = false;
    for (let i = 0; i < 30; i++) {
      try { await call('/ping'); ready = true; break; } catch (_) {}
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert.ok(ready, 'desktop executable did not start');

    const list = await call('/agent_profiles');
    assert.equal(list.ok, true);
    const names = list.profiles.map(p => p.id);
    for (const id of ['Claude Code', 'Codex CLI', 'Kimi Code', 'Qoder CLI', 'OpenCode', 'Antigravity', 'ZCode', 'Hermes',
      'Gemini CLI', 'Aider', 'Cursor CLI']) {
      assert.ok(names.includes(id), 'missing profile: ' + id);
    }
    assert.equal(names.length, 11);
    for (const p of list.profiles) {
      assert.ok(p.configId && p.summary && p.fields.length > 0);
      for (const f of p.fields) assert.ok(f.key && f.label && f.path && f.kind);
    }

    // Claude JSON: 从空文件开始，逐字段写入并保留合法 JSON
    const claude = path.join(home, '.claude', 'settings.json');
    assert.equal((await call('/profile_read', { configId: 'claude-settings', field: 'theme' })).exists, false);
    for (const [field, value] of [['theme', 'light'], ['includeCoAuthoredBy', 'false'], ['permissions.defaultMode', 'plan']]) {
      const r = await call('/profile_write', { configId: 'claude-settings', field, value });
      assert.equal(r.ok, true, 'write ' + field + ': ' + (r.error || ''));
    }
    const parsed = JSON.parse(fs.readFileSync(claude, 'utf8'));
    assert.equal(parsed.theme, 'light');
    assert.equal(parsed.includeCoAuthoredBy, false);
    assert.equal(parsed.permissions.defaultMode, 'plan');
    assert.equal((await call('/profile_read', { configId: 'claude-settings', field: 'permissions.defaultMode' })).value, 'plan');

    // 密钥字段不在允许列表里，借 profile_write 改密钥必须被拒
    const blocked = await call('/profile_write', { configId: 'claude-settings', field: 'ANTHROPIC_AUTH_TOKEN', value: 'evil' });
    assert.equal(blocked.ok, false);
    assert.equal(blocked.error, '不在允许字段里');

    // 真实配置里已有密钥行时，profile_write 不得破坏它
    fs.writeFileSync(claude, JSON.stringify({
      env: { ANTHROPIC_AUTH_TOKEN: 'sk-keep-me' },
      theme: 'dark'
    }, null, 2));
    assert.equal((await call('/profile_write', { configId: 'claude-settings', field: 'theme', value: 'light' })).ok, true);
    assert.match(fs.readFileSync(claude, 'utf8'), /sk-keep-me/);

    // Codex TOML
    for (const [field, value] of [['approval_policy', 'on-request'], ['sandbox_mode', 'workspace-write'], ['model', 'gpt-test']]) {
      const r = await call('/profile_write', { configId: 'codex-config', field, value });
      assert.equal(r.ok, true, 'write codex ' + field + ': ' + (r.error || ''));
    }
    const toml = fs.readFileSync(path.join(home, '.codex', 'config.toml'), 'utf8');
    assert.match(toml, /approval_policy = "on-request"/);
    assert.match(toml, /sandbox_mode = "workspace-write"/);
    assert.equal((await call('/profile_read', { configId: 'codex-config', field: 'approval_policy' })).value, 'on-request');

    // Hermes YAML
    assert.equal((await call('/profile_write', { configId: 'hermes-config', field: 'model.default', value: 'openai/gpt' })).ok, true);
    assert.equal((await call('/profile_read', { configId: 'hermes-config', field: 'model.default' })).value, 'openai/gpt');

    // Gemini CLI JSON：空文件逐字段写入，须保持合法 JSON
    for (const [field, value] of [['model.name', 'gemini-2.5-pro'], ['security.disableYoloMode', 'true'],
      ['output.format', 'json'], ['ui.theme', 'GitHub'], ['general.vimMode', 'false']]) {
      const r = await call('/profile_write', { configId: 'gemini-settings', field, value });
      assert.equal(r.ok, true, 'write gemini ' + field + ': ' + (r.error || ''));
    }
    const gemini = JSON.parse(fs.readFileSync(path.join(home, '.gemini', 'settings.json'), 'utf8'));
    assert.equal(gemini.model.name, 'gemini-2.5-pro');
    assert.equal(gemini.security.disableYoloMode, true);
    assert.equal(gemini.output.format, 'json');
    assert.equal(gemini.ui.theme, 'GitHub');
    assert.equal((await call('/profile_read', { configId: 'gemini-settings', field: 'model.name' })).value, 'gemini-2.5-pro');

    // Aider YAML：带连字符的顶层键
    for (const [field, value] of [['model', 'gpt-test'], ['weak-model', 'gpt-mini'], ['auto-commits', 'false'], ['yes-always', 'true']]) {
      const r = await call('/profile_write', { configId: 'aider-conf', field, value });
      assert.equal(r.ok, true, 'write aider ' + field + ': ' + (r.error || ''));
    }
    const aider = fs.readFileSync(path.join(home, '.aider.conf.yml'), 'utf8');
    assert.match(aider, /^model: "?gpt-test"?$/m);
    assert.match(aider, /^weak-model: "?gpt-mini"?$/m);
    assert.match(aider, /^auto-commits: false$/m);
    assert.match(aider, /^yes-always: true$/m);
    assert.equal((await call('/profile_read', { configId: 'aider-conf', field: 'model' })).value, 'gpt-test');

    // Cursor CLI JSON：审批模式与嵌套沙箱/编辑器键
    for (const [field, value] of [['approvalMode', 'allowlist'], ['sandbox.mode', 'enabled'], ['editor.vimMode', 'true'], ['maxMode', 'false']]) {
      const r = await call('/profile_write', { configId: 'cursor-cli-config', field, value });
      assert.equal(r.ok, true, 'write cursor ' + field + ': ' + (r.error || ''));
    }
    const cursor = JSON.parse(fs.readFileSync(path.join(home, '.cursor', 'cli-config.json'), 'utf8'));
    assert.equal(cursor.approvalMode, 'allowlist');
    assert.equal(cursor.sandbox.mode, 'enabled');
    assert.equal(cursor.editor.vimMode, true);
    assert.equal(cursor.maxMode, false);
    assert.equal((await call('/profile_read', { configId: 'cursor-cli-config', field: 'approvalMode' })).value, 'allowlist');

    // 备份文件应已生成
    assert.ok(fs.readdirSync(path.join(home, '.claude')).some(f => f.startsWith('settings.bak-')));
  } finally {
    child.kill();
    await new Promise(resolve => { child.once('exit', resolve); setTimeout(resolve, 1500); });
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
  }
  console.log('profiles e2e: OK');
})().catch(e => { console.error(e); process.exit(1); });
