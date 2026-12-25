// Exercise a standalone desktop build over loopback HTTP, without cloud registration.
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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kuaichuan-baseline-'));
  const exe = path.join(dir, 'kuaichuan.exe');
  const source = process.argv[2] ? path.resolve(process.argv[2]) : path.join(__dirname, '..', 'pc', 'target', 'release', 'kuaichuan.exe');
  fs.copyFileSync(source, exe);
  const child = spawn(exe, ['--lan', '--port', String(port), '--token', 'baseline-test'], {
    cwd: dir, windowsHide: true, stdio: 'ignore'
  });
  const call = async (endpoint, data) => {
    const r = await fetch(`http://127.0.0.1:${port}${endpoint}`, {
      method: data ? 'POST' : 'GET',
      headers: { 'X-KC-Token': 'baseline-test', 'Content-Type': 'application/json' },
      body: data ? JSON.stringify(data) : undefined, signal: AbortSignal.timeout(3000)
    });
    return r.json();
  };
  const waitLine = async (sid, text) => {
    const until = Date.now() + 10000;
    while (Date.now() < until) {
      const r = await call('/screen?sid=' + sid);
      if ((r.screen || '').split('\n').some(line => line.trim() === text)) return;
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    throw new Error('terminal ' + sid + ' did not produce ' + text);
  };
  try {
    let ready = false;
    for (let i = 0; i < 30; i++) {
      try { await call('/ping'); ready = true; break; } catch (_) {}
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    if (!ready) throw new Error('baseline executable did not start');
    await call('/shell', { shell: 'gitbash' });
    await call('/screen');
    await new Promise(resolve => setTimeout(resolve, 1200));
    await call('/input', { text: "printf 'BASE_%s\\n' OK\r" }).catch(() => {});
    await new Promise(resolve => setTimeout(resolve, 1200));
    const initial = await call('/screen');
    const screen = initial.screen || '';
    assert.ok(screen.split('\n').some(line => line.trim() === 'BASE_OK'), 'Git Bash command output missing');
    let measuredMs;
    if (initial.sessionProtocol === 1) {
      await call('/input', { text: "printf '\\033[31mCOLOR_%s\\033[0m\\n' OK\r" });
      await waitLine('main', 'COLOR_OK');
      assert.match((await call('/screen')).screen, /#K/, 'ANSI color metadata should reach the client');
      for (const sid of ['desktop_a', 'desktop_b']) {
        assert.equal((await call('/shell', { sid, shell: 'cmd' })).ok, true);
      }
      await call('/input', { sid: 'desktop_a', text: 'set KC_ROUTE=FIRST\r' });
      await call('/input', { sid: 'desktop_b', text: 'set KC_ROUTE=SECOND\r' });
      const start = Date.now();
      await call('/input', { sid: 'desktop_a', text: 'echo %KC_ROUTE%\r' });
      await waitLine('desktop_a', 'FIRST');
      measuredMs = Date.now() - start;
      await call('/input', { sid: 'desktop_b', text: 'echo %KC_ROUTE%\r' });
      await waitLine('desktop_b', 'SECOND');
      assert.ok(!(await call('/screen?sid=desktop_a')).screen.split('\n').some(l => l.trim() === 'SECOND'));
      await call('/shell', { sid: 'desktop_a', shell: 'powershell' });
      await call('/input', { sid: 'desktop_a', text: "Write-Output ('POWER' + 'SHELL_OK')\r" });
      await waitLine('desktop_a', 'POWERSHELL_OK');
      await call('/input', { sid: 'desktop_a', text: "Write-Output ('中' + '文')\r" });
      await waitLine('desktop_a', '中文');
      await call('/input', { sid: 'desktop_b', text: 'ping -n 30 127.0.0.1\r' });
      await new Promise(resolve => setTimeout(resolve, 300));
      await call('/input', { sid: 'desktop_b', text: '\x03' });
      await new Promise(resolve => setTimeout(resolve, 200));
      await call('/input', { sid: 'desktop_b', text: 'echo INTERRUPTED\r' });
      await waitLine('desktop_b', 'INTERRUPTED');
      const stream = await fetch(`http://127.0.0.1:${port}/events?sid=desktop_b&since=0`, {
        headers: { 'X-KC-Token': 'baseline-test' }, signal: AbortSignal.timeout(3000)
      });
      assert.equal(stream.headers.get('content-type').split(';')[0], 'text/event-stream');
      const reader = stream.body.getReader();
      const chunk = await reader.read();
      assert.match(Buffer.from(chunk.value).toString(), /INTERRUPTED/);
      await reader.cancel();
      assert.equal((await call('/session_close', { sid: 'desktop_a' })).ok, true);
      assert.equal((await call('/screen?sid=desktop_a')).ok, false, 'late poll cannot reopen closed session');
      await call('/input', { sid: 'desktop_b', text: 'echo STILL_OPEN\r' });
      await waitLine('desktop_b', 'STILL_OPEN');
      assert.equal((await call('/session_restart', { sid: 'desktop_b' })).ok, true);
      await call('/input', { sid: 'desktop_b', text: 'echo RESTARTED\r' });
      await waitLine('desktop_b', 'RESTARTED');
      await call('/input', { sid: 'desktop_b', text: 'exit\r' });
      const deadline = Date.now() + 3000;
      while ((await call('/screen?sid=desktop_b')).running !== false) {
        if (Date.now() >= deadline) throw new Error('process exit was not reported');
        await new Promise(resolve => setTimeout(resolve, 25));
      }
      assert.equal((await call('/input', { sid: 'desktop_b', text: 'echo stale\r' })).ok, false);
      assert.equal((await call('/config_write', { id: 'outside_allowlist', content: 'test' })).ok, false);
      assert.equal((await call('/session_close', { sid: 'desktop_b' })).ok, true);
    }
    console.log(JSON.stringify({
      executable: source,
      bashCommandSucceeded: screen.split('\n').some(line => line.trim() === 'BASE_OK'),
      windowsObjectAccessError: screen.includes('NtCreateDirectoryObject') && screen.includes('0xC0000022'),
      sessionProtocol: initial.sessionProtocol || 0,
      multiSessionShellSwitchInterruptSseRestart: initial.sessionProtocol === 1 ? 'passed' : 'not supported by baseline',
      loopbackInputToFrameMs: measuredMs,
      temporaryDirectory: dir
    }, null, 2));
  } finally {
    if (child.pid && child.exitCode === null) {
      await new Promise(resolve => {
        const stop = spawn('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
        stop.on('exit', resolve); stop.on('error', resolve);
      });
    }
  }
})().catch(error => { console.error(error.message); process.exitCode = 1; });
