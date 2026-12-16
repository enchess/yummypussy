// One server for everything: serves the game files over HTTP and runs the multiplayer world over WebSocket (/ws).
//   npm install && npm start     ->  http://localhost:8080
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { WORLD_HALF, NET, Game, cleanName, ADMIN_NAME } from './shared.js';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 8080;
const BOT_COUNT = Math.max(0, Math.min(5, Number(process.env.BOTS ?? 0)));
const NEVER = new Set(['server.js', 'package.json', 'package-lock.json']);

const MIME = {
  '.webmanifest': 'application/manifest+json',
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.json': 'application/json',
  '.css': 'text/css', '.glb': 'model/gltf-binary', '.fbx': 'application/octet-stream', '.png': 'image/png',
  '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.ico': 'image/x-icon',
};

// ---------- static files ----------
const httpServer = http.createServer((req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/healthz') { res.writeHead(200, { 'Content-Type': 'text/plain' }).end('ok'); return; }
    let rel = decodeURIComponent(url.pathname).replace(/^\/+/, '');
    if (rel === '') rel = 'index.html';
    const ext0 = path.extname(rel).toLowerCase(); if (rel.includes('/') || NEVER.has(rel) || !MIME[ext0]) { res.writeHead(404).end('Not found'); return; }
    const file = path.resolve(ROOT, rel);
    if (!file.startsWith(ROOT + path.sep)) { res.writeHead(403).end('Forbidden'); return; }
    fs.stat(file, (err, st) => {
      if (err || !st.isFile()) { res.writeHead(404).end('Not found'); return; }
      const ext = path.extname(file).toLowerCase();
      res.writeHead(200, {
        'Content-Type': MIME[ext] || 'application/octet-stream',
        'Content-Length': st.size,
        'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=3600',
      });
      fs.createReadStream(file).pipe(res);
    });
  } catch {
    res.writeHead(400).end('Bad request');
  }
});

// ---------- game world ----------
const clients = new Set();
let nextId = 1;
const MIN_PLAYERS = Math.max(1, Number(process.env.MIN_PLAYERS ?? 2));
const game = new Game({ minPlayers: MIN_PLAYERS, botCount: BOT_COUNT });
const r2 = (n) => Math.round(n * 100) / 100;
const num = (v, lim) => (Number.isFinite(v) ? Math.max(-lim, Math.min(lim, v)) : null);

const wss = new WebSocketServer({ server: httpServer, path: '/ws', maxPayload: 512 });

function send(c, msg) {
  if (c.ws.readyState === 1) c.ws.send(JSON.stringify(msg));
}

wss.on('connection', (ws) => {
  const c = { id: String(nextId++), ws, name: '', joined: false, hasPos: false, x: 0, y: 0, z: 0, r: 0, s: 0, alive: true, lastState: 0 };
  clients.add(c);
  ws.on('pong', () => { c.alive = true; });
  ws.on('error', () => {});
  ws.on('close', () => { clients.delete(c); game.leave(c.id); });
  ws.on('message', (data) => {
    let m;
    try { m = JSON.parse(data.toString()); } catch { return; }
    if (!m || typeof m !== 'object') return;
    if (m.t === 'join' && !c.joined) {
      const nm = cleanName(m.name) || `Player${c.id}`;
      // admin = anybody who is called "enzae" (case-insensitive)
      const admin = nm.toLowerCase() === ADMIN_NAME;
      if (!game.join(c.id, nm, admin)) { send(c, { t: 'full' }); return; }
      c.joined = true;
    } else if (m.t === 'spray' && c.joined) {
      const dx = num(m.dx, 1), dz = num(m.dz, 1);
      if (dx === null || dz === null) return;
      game.spray(c.id, dx, dz); // origin = the position the server knows
    } else if (m.t === 'move' && c.joined) {
      game.move(c.id, m.from, m.to);
    } else if (m.t === 'admin' && c.joined) {
      game.setAdmin(c.id, { giant: m.giant, range: m.range, resetBoard: m.resetBoard === true });
    } else if (m.t === 'heal' && c.joined) {
      game.heal(c.id);
    } else if (m.t === 'leave') {
      c.joined = false;
      game.leave(c.id);
    } else if (m.t === 'state' && c.joined) {
      const now = Date.now();
      if (now - c.lastState < 30) return; // rate limit
      const x = num(m.x, WORLD_HALF), y = num(m.y, 200), z = num(m.z, WORLD_HALF), r = num(m.r, 10);
      if (x === null || y === null || z === null || r === null) return;
      c.lastState = now;
      game.setState(c.id, x, y, z, r, m.s);
    }
  });
  send(c, { t: 'welcome', id: c.id });
});

function broadcast() {
  if (clients.size === 0) return;
  const msg = JSON.stringify(game.snapshot());
  for (const c of clients) {
    if (c.ws.readyState === 1 && c.ws.bufferedAmount < 65536) c.ws.send(msg);
  }
}

let last = performance.now(), acc = 0;
setInterval(() => {
  const now = performance.now();
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  game.step(dt);
  for (const e of game.drain()) {
    const text = JSON.stringify(e);
    if (e.to) { for (const c of clients) if (c.id === e.to) send(c, e); }
    else for (const c of clients) if (c.id !== e.from && c.ws.readyState === 1) c.ws.send(text);
  }
  acc += dt;
  if (acc >= 1 / NET.snapHz) { acc = 0; broadcast(); }
}, 1000 / 30);

// drop dead connections
setInterval(() => {
  for (const c of clients) {
    if (!c.alive) { c.ws.terminate(); clients.delete(c); game.leave(c.id); continue; }
    c.alive = false;
    try { c.ws.ping(); } catch { /* ignore */ }
  }
}, 20000);

httpServer.listen(PORT, () => console.log(`Baseplate Runner server: http://localhost:${PORT}  (bots: ${BOT_COUNT})`));
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { wss.close(); httpServer.close(() => process.exit(0)); setTimeout(() => process.exit(0), 500); });
