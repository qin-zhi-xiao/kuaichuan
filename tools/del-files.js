#!/usr/bin/env node
/**
 * 在平台 web IDE 里删除指定文件/目录（右键 → 删除文件 → 确认）。
 *   node tools/del-files.js pages/config utils/config.js
 * 前提：Edge 调试端口 9222，已登录，停在项目编辑器代码视图。
 * 安全：只删命令行显式给出的名字，不做任何通配。
 */
const http = require('http');

const HOST = '127.0.0.1', PORT = 9222;
const TARGETS = process.argv.slice(2);
const sleep = ms => new Promise(r => setTimeout(r, ms));

const get = p => new Promise((res, rej) => {
  http.get({ host: HOST, port: PORT, path: p }, r => {
    let b = ''; r.on('data', c => b += c); r.on('end', () => { try { res(JSON.parse(b)); } catch { res(b); } });
  }).on('error', rej);
});

if (!TARGETS.length) { console.error('用法: node del-files.js <名字> [名字...]'); process.exit(1); }

(async () => {
  const list = await get('/json/list');
  const t = list.find(x => x.type === 'page' && (x.url || '').includes('/editor/'));
  if (!t) throw new Error('找不到编辑器页面');
  const ws = new WebSocket(t.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; setTimeout(() => rej(new Error('ws 超时')), 8000); });

  let id = 0; const pend = new Map();
  ws.onmessage = ev => {
    const m = JSON.parse(ev.data);
    if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); }
  };
  const send = (method, params = {}) => new Promise((res, rej) => {
    const i = ++id;
    const timer = setTimeout(() => { pend.delete(i); rej(new Error('timeout ' + method)); }, 20000);
    pend.set(i, m => { clearTimeout(timer); res(m); });
    ws.send(JSON.stringify({ id: i, method, params }));
  });
  const js = async expr => {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true });
    if (r.result.exceptionDetails) return 'EXC';
    return r.result.result.value;
  };
  const click = async (x, y, btn = 'left') => {
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: btn, clickCount: 1 });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: btn, clickCount: 1 });
  };
  // 在文件树里找一行（按名字精确匹配，取高度最大的那个容器）
  // 关键：必须先把行 scrollIntoView 到可视区中间再右键，否则菜单根本不弹（踩过这个坑）
  const findRow = async name => JSON.parse(await js(`JSON.stringify((function(){
    var c = document.querySelector('.file-tree-container');
    if (!c) return null;
    var pick = function(){
      var rows = [].slice.call(c.querySelectorAll('div'))
        .filter(function(x){ return (x.innerText||'').trim().split(String.fromCharCode(10))[0].trim() === ${JSON.stringify(name)}; })
        .map(function(x){ var r=x.getBoundingClientRect();
          return {x:Math.round(r.x+r.width/2), y:Math.round(r.y+r.height/2), h:Math.round(r.height), w:Math.round(r.width)}; })
        .filter(function(o){ return o.w>0 && o.h>0 && o.h<40; })
        .sort(function(a,b){ return b.h-a.h; });
      return rows[0] || null;
    };
    var el = [].slice.call(c.querySelectorAll('div')).find(function(x){
      return (x.innerText||'').trim().split(String.fromCharCode(10))[0].trim() === ${JSON.stringify(name)}
             && x.getBoundingClientRect().height < 40;
    });
    if (el) el.scrollIntoView({block:'center'});
    return pick();
  })())`));
  const findBtn = async text => JSON.parse(await js(`JSON.stringify((function(){
    var els = [].slice.call(document.querySelectorAll('div,span,a,button,li'))
      .filter(function(x){ return (x.innerText||'').trim() === ${JSON.stringify(text)}; })
      .map(function(x){ var r=x.getBoundingClientRect();
        return {x:Math.round(r.x+r.width/2), y:Math.round(r.y+r.height/2), a:r.width*r.height}; })
      .filter(function(o){ return o.a>0; })
      .sort(function(p,q){ return p.a-q.a; });
    return els[0] || null;
  })())`));
  // 关掉可能残留的弹窗
  const dismiss = async () => {
    const b = await findBtn('取消') || await findBtn('确定');
    if (b) { await click(b.x, b.y); await sleep(600); }
  };

  await send('Page.bringToFront').catch(() => {});

  const failed = [];
  for (const name of TARGETS) {
    const base = name.split('/').pop();
    console.log(`\n--- 删除 ${name} ---`);
    try {
      await dismiss();
      const row = await findRow(base);
      if (!row) { console.log('  ✗ 文件树里找不到 ' + base); failed.push(name); continue; }
      console.log(`  行 @${row.x},${row.y}`);
      await click(row.x, row.y, 'right');
      await sleep(1200);

      const del = await findBtn('删除文件') || await findBtn('删除文件夹');
      if (!del) {
        console.log('  ✗ 右键菜单里没有删除项');
        const shot = await send('Page.captureScreenshot', { format: 'png' });
        require('fs').writeFileSync('del-fail-' + base + '.png', Buffer.from(shot.result.data, 'base64'));
        failed.push(name); continue;
      }
      console.log(`  菜单项「${(await js(`(function(){var e=[].slice.call(document.querySelectorAll('div,span,li')).find(function(x){return (x.innerText||'').trim().indexOf('删除')===0});return e?e.innerText.trim():'?'})()`))}」`);
      await click(del.x, del.y);
      await sleep(1500);

      // 平台不一定弹确认框：弹了就点，不弹就直接删了（实测单文件是直接删）
      const ok = await findBtn('删除') || await findBtn('确定');
      if (ok) {
        console.log('  有确认框，点确认');
        await click(ok.x, ok.y);
        await sleep(1800);
      } else {
        console.log('  无确认框（平台直接删）');
        await sleep(800);
      }

      const still = await findRow(base);
      console.log(still ? '  ✗ 仍然存在，删除失败' : '  ✓ 已删除');
      if (still) failed.push(name);
    } catch (e) {
      console.log('  ✗ 异常：' + e.message);
      failed.push(name);
    }
  }

  console.log(failed.length ? `\ndone (失败 ${failed.length}): ${failed.join(', ')}` : '\ndone (全部删除成功)');
  ws.close();
  process.exit(failed.length ? 2 : 0);
})().catch(e => { console.error('ERR ' + e.message); process.exit(1); });
