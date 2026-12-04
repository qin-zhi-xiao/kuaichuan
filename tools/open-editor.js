// 清掉所有 edu 标签（编辑器撑爆内存时用），再新开一个干净的编辑器标签。
//   node tools/open-editor.js [URL]
const http = require('http');

const EDITOR = process.argv[2] || 'https://edu.weixin.qq.com/editor/4759588622381809665';

function call(method, path) {
  return new Promise((res, rej) => {
    const req = http.request({ host: '127.0.0.1', port: 9222, path, method }, (r) => {
      let b = '';
      r.on('data', (c) => (b += c));
      r.on('end', () => { try { res(JSON.parse(b)); } catch { res(b); } });
    });
    req.on('error', rej);
    req.end();
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const list = await call('GET', '/json/list');
  const pages = (Array.isArray(list) ? list : []).filter((t) => t.type === 'page' && (t.url || '').includes('edu.weixin.qq.com'));
  console.log('先关掉 ' + pages.length + ' 个 edu 标签');
  for (const p of pages) await call('GET', '/json/close/' + p.id);
  await sleep(1200);

  const created = await call('PUT', '/json/new?' + encodeURIComponent(EDITOR));
  console.log('新标签: ' + (created && created.id ? created.id : JSON.stringify(created).slice(0, 120)));
  console.log('等编辑器加载…');
  await sleep(18000);

  const after = await call('GET', '/json/list');
  const tabs = (Array.isArray(after) ? after : []).filter((t) => t.type === 'page');
  console.log('当前页面: ' + tabs.map((t) => t.url.slice(0, 80)).join(' | '));
  process.exit(0);
})().catch((e) => { console.log('ERR ' + e.message); process.exit(2); });
