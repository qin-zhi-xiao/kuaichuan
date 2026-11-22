// 读调试 Edge 里教育平台页面的当前状态
const http = require('http');
http.get({ host: '127.0.0.1', port: 9222, path: '/json/list' }, r => {
  let b = '';
  r.on('data', c => b += c);
  r.on('end', () => {
    const list = JSON.parse(b);
    const page = list.find(x => x.type === 'page' && x.url.includes('edu.weixin.qq.com'));
    if (!page) { console.log('no edu page'); process.exit(1); }
    const ws = new WebSocket(page.webSocketDebuggerUrl);
    let id = 0; const pend = new Map();
    ws.onmessage = e => {
      const m = JSON.parse(e.data);
      if (m.id && pend.has(m.id)) { pend.get(m.id)(m.result); pend.delete(m.id); }
    };
    const send = (method, params = {}) => new Promise(res => {
      const i = ++id; pend.set(i, res); ws.send(JSON.stringify({ id: i, method, params }));
    });
    ws.onopen = async () => {
      await send('Runtime.enable');
      const expr = "JSON.stringify({url:location.href,title:document.title,ua:navigator.userAgent,body:(document.body.innerText||'').slice(0,120)})";
      const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true });
      console.log(r.result.value);
      ws.close(); process.exit(0);
    };
    setTimeout(() => { console.log('timeout'); process.exit(1); }, 20000);
  });
}).on('error', e => { console.log('ERR ' + e.message); process.exit(1); });
