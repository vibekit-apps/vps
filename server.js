const express = require('express');
const http = require('http');
const net = require('net');
const dgram = require('dgram');
const os = require('os');
const { WebSocketServer } = require('ws');

const UUID = 'a4f8c2d16e3b4a908c129f7e5b3a1d40';
let wsHits = 0;
const app = express();

app.get('/', async (req, res) => {
  let ip = '—';
  let country = '—';
  try {
    const response = await fetch('https://ipwho.is/');
    const data = await response.json();
    if (data && data.success !== false) {
      ip = data.ip || '—';
      country = data.country || '—';
    }
  } catch {}
  const html = `<!DOCTYPE html><html lang="ru"><head><meta charset="utf-8"><title>Мониторинг сервера</title><style>body{font-family:system-ui,sans-serif;padding:1rem;background:#0f172a;color:#e2e8f0}pre{background:#1e293b;padding:1rem;border-radius:8px}</style></head><body><h1>Сервер работает</h1><pre>uptime: ${Math.floor(process.uptime())} сек
свободная RAM: ${Math.round(os.freemem() / 1048576)} МБ
общая RAM: ${Math.round(os.totalmem() / 1048576)} МБ
архитектура: ${os.arch()}
IP: ${ip}
страна: ${country}
ws-подключений: ${wsHits}</pre></body></html>`;
  res.type('text/html; charset=utf-8').send(html);
});

const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws' });

wss.on('connection', (ws) => {
  wsHits++;
  let remote = null, udp = null, udpPort = 0, udpHost = '', hdrSent = false;
  const sendDown = (chunk) => {
    if (ws.readyState !== 1) return;
    if (!hdrSent) { hdrSent = true; ws.send(Buffer.concat([Buffer.from([0, 0]), chunk])); }
    else ws.send(chunk);
  };
  const feedUdp = (b) => {
    let o = 0;
    while (o + 2 <= b.length) {
      const l = b.readUInt16BE(o); o += 2;
      if (o + l > b.length) break;
      udp.send(b.subarray(o, o + l), udpPort, udpHost);
      o += l;
    }
  };
  ws.on('message', (data) => {
    const buf = Buffer.isBuffer(data) ? data : Buffer.from(data);
    if (remote) { if (!remote.destroyed) remote.write(buf); return; }
    if (udp) { feedUdp(buf); return; }
    if (buf.length < 24 || buf[0] !== 0 || buf.subarray(1, 17).toString('hex') !== UUID) return ws.close();
    let i = 18 + buf[17];
    const cmd = buf[i++];
    const port = buf.readUInt16BE(i); i += 2;
    const atyp = buf[i++];
    let host = '';
    if (atyp === 1) { host = Array.from(buf.subarray(i, i + 4)).join('.'); i += 4; }
    else if (atyp === 2) { const len = buf[i++]; host = buf.subarray(i, i + len).toString('utf8'); i += len; }
    else if (atyp === 3) { const p = []; for (let k = 0; k < 8; k++) p.push(buf.readUInt16BE(i + k * 2).toString(16)); host = p.join(':'); i += 16; }
    else return ws.close();
    const init = buf.subarray(i);
    if (cmd === 1) {
      remote = net.connect(port, host);
      if (init.length > 0) remote.write(init);
      remote.on('data', sendDown);
      remote.on('error', () => ws.close());
      remote.on('close', () => ws.close());
    } else if (cmd === 2) {
      udpPort = port; udpHost = host;
      udp = dgram.createSocket('udp4');
      udp.on('message', (msg) => {
        const lenBuf = Buffer.alloc(2); lenBuf.writeUInt16BE(msg.length, 0);
        sendDown(Buffer.concat([lenBuf, msg]));
      });
      udp.on('error', () => ws.close());
      if (init.length > 0) feedUdp(init);
    } else ws.close();
  });
  ws.on('close', () => { if (remote && !remote.destroyed) remote.destroy(); if (udp) try { udp.close(); } catch {} });
  ws.on('error', () => { if (remote && !remote.destroyed) remote.destroy(); if (udp) try { udp.close(); } catch {} });
});

server.listen(process.env.PORT || 3000, '0.0.0.0', () => console.log('Ready'));
