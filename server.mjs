// Fablebound server: serves the game page AND the online relay, with no dependencies. Needs Node 18 or newer.
//   node server.mjs            (then open http://localhost:8080)
//   PORT=3000 node server.mjs  (pick another port)
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Relay } from './relay-core.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const PORT = +process.env.PORT || 8080;
const relay = new Relay();
const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  if (url.pathname === '/fablebound-relay') { res.writeHead(200, { 'content-type': 'text/plain', 'access-control-allow-origin': '*' }); res.end('ok'); return; }
  if (url.pathname === '/' || url.pathname === '/index.html') {
    fs.readFile(path.join(here, 'index.html'), (e, buf) => {
      if (e) { res.writeHead(500); res.end('index.html is missing next to server.mjs'); return; }
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache' }); res.end(buf);
    });
    return;
  }
  if (/^\/game-\d+\.js$/.test(url.pathname)) { // the game's code, split in parts so each file is small enough for GitHub's web upload
    fs.readFile(path.join(here, url.pathname.slice(1)), (e, buf) => {
      if (e) { res.writeHead(404); res.end('Not found'); return; }
      res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-cache' }); res.end(buf);
    });
    return;
  }
  res.writeHead(404); res.end('Not found');
});

function frame(opcode, payload) {
  const len = payload.length;
  const head = len < 126 ? Buffer.from([0x80 | opcode, len]) : len < 65536 ? Buffer.from([0x80 | opcode, 126, len >> 8, len & 255]) : (() => { const b = Buffer.alloc(10); b[0] = 0x80 | opcode; b[1] = 127; b.writeBigUInt64BE(BigInt(len), 2); return b; })();
  return Buffer.concat([head, payload]);
}

server.on('upgrade', (req, socket) => {
  const url = new URL(req.url, 'http://x');
  const key = req.headers['sec-websocket-key'];
  if (url.pathname !== '/ws' || !key) { socket.destroy(); return; }
  socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' + crypto.createHash('sha1').update(key + GUID).digest('base64') + '\r\n\r\n');
  socket.setNoDelay(true);
  let closed = false, buf = Buffer.alloc(0), parts = [], partOp = 0;
  const raw = b => { if (!closed && !socket.destroyed) socket.write(b); };
  const handle = relay.connect(url.searchParams.get('room') || '', {
    send: s => raw(frame(1, Buffer.from(String(s)))),
    close: (code, reason) => { const r = Buffer.from(String(reason || '')); const p = Buffer.alloc(2 + r.length); p.writeUInt16BE(code || 1000); r.copy(p, 2); raw(frame(8, p)); closed = true; socket.end(); },
  });
  if (!handle) return;
  const done = () => { if (closed && !handle) return; closed = true; handle.close(); };
  socket.on('data', chunk => {
    buf = Buffer.concat([buf, chunk]);
    for (;;) {
      if (buf.length < 2) return;
      const fin = !!(buf[0] & 0x80), op = buf[0] & 15, masked = !!(buf[1] & 0x80); let len = buf[1] & 127, off = 2;
      if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); off = 4; }
      else if (len === 127) { if (buf.length < 10) return; len = Number(buf.readBigUInt64BE(2)); off = 10; }
      if (len > 65536) { socket.destroy(); return; }
      if (buf.length < off + (masked ? 4 : 0) + len) return;
      let payload = buf.subarray(off + (masked ? 4 : 0), off + (masked ? 4 : 0) + len);
      if (masked) { const m = buf.subarray(off, off + 4); payload = Buffer.from(payload.map((b, i) => b ^ m[i & 3])); }
      buf = buf.subarray(off + (masked ? 4 : 0) + len);
      if (op === 8) { raw(frame(8, payload.subarray(0, 2))); closed = true; socket.end(); return; }
      if (op === 9) { raw(frame(10, payload)); continue; }
      if (op === 10) continue;
      if (op === 1 || op === 2) { parts = [payload]; partOp = op; } else if (op === 0) parts.push(payload);
      if (fin && parts.length) { const msg = Buffer.concat(parts).toString('utf8'); parts = []; if (partOp === 1) handle.message(msg); }
    }
  });
  socket.on('close', done); socket.on('error', done);
});

server.listen(PORT, '0.0.0.0', () => {
  console.log('\nFablebound is running.\n');
  console.log('  On this computer:   http://localhost:' + PORT);
  for (const list of Object.values(os.networkInterfaces())) for (const i of list || []) if (i.family === 'IPv4' && !i.internal) console.log('  Same Wi-Fi / LAN:   http://' + i.address + ':' + PORT);
  console.log('\nFriends elsewhere: see README.txt (a free tunnel gives you a public link).\nPress Ctrl+C to stop.\n');
});
