// 极简 HTTP CONNECT 代理：把 github.com 的流量转到能连通的 IP 上。
// 只在本地 127.0.0.1:8899 监听，用完就关。
// 这几个 IP 时通时不通，所以按顺序试，谁先握手成功就用谁。
const net = require('net');
const http = require('http');

const PORT = 8899;
const GH_IPS = ['20.205.243.166', '140.82.113.4', '20.27.177.113'];
const GH_HOSTS = new Set(['github.com', 'api.github.com', 'codeload.github.com', 'objects.githubusercontent.com']);

function tryConnect(ips, i, onOk, onFail) {
  if (i >= ips.length) return onFail(new Error('all IPs failed'));
  const sock = net.connect(443, ips[i], () => onOk(sock, ips[i]));
  sock.setTimeout(8000, () => { sock.destroy(); });
  sock.on('error', () => { try { sock.destroy(); } catch (e) {} tryConnect(ips, i + 1, onOk, onFail); });
}

const server = http.createServer((req, res) => {
  res.writeHead(400);
  res.end('CONNECT only');
});

server.on('connect', (req, clientSock, head) => {
  const [host, portStr] = req.url.split(':');
  const port = Number(portStr) || 443;
  const useIps = GH_HOSTS.has(host) ? GH_IPS : [host];

  tryConnect(useIps, 0, (upstream, ip) => {
    console.log('[CONNECT]', req.url, '->', ip);
    clientSock.write('HTTP/1.1 200 Connection Established\r\n\r\n');
    if (head && head.length) upstream.write(head);
    upstream.setTimeout(0);
    upstream.pipe(clientSock);
    clientSock.pipe(upstream);
    const die = () => { try { clientSock.destroy(); } catch (e) {} try { upstream.destroy(); } catch (e) {} };
    upstream.on('error', die);
    upstream.on('close', die);
    clientSock.on('error', die);
    clientSock.on('close', die);
  }, err => {
    console.log('[fail]', req.url, err.message);
    try { clientSock.end('HTTP/1.1 502 Bad Gateway\r\n\r\n'); } catch (e) {}
  });
});

server.listen(PORT, '127.0.0.1', () => console.log('proxy on 127.0.0.1:' + PORT));
