const express = require('express');
const http = require('http');
const { WebSocketServer } = require('ws');
const os = require('os');

const app = express();
const server = http.createServer(app);

const PORT = process.env.PORT || 3000;

app.get('/', async (req, res, next) => {
  let ip = '—';
  let country = '—';
  try {
    const response = await fetch('https://ipwho.is/');
    const data = await response.json();
    if (data && data.success !== false) {
      ip = data.ip || '—';
      country = data.country || '—';
    }
  } catch {
    // IP и страну определить не удалось — оставляем прочерки.
  }
  res.json({
    uptime: process.uptime(),
    freeMem: os.freemem(),
    totalMem: os.totalmem(),
    arch: os.arch(),
    ip,
    country,
  });
});

const wss = new WebSocketServer({ server, path: '/ws' });
wss.on('connection', (ws) => {
  ws.on('message', () => {
    ws.send('pong');
  });
});

app.use((err, req, res, next) => {
  res.status(500).json({ error: err.message || 'Server error' });
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`Listening on port ${PORT}`);
});
