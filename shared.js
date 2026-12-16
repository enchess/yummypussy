// Constants and logic shared by the browser client and the Node server (no browser/three.js imports here!).

export const WORLD_HALF = 1000; // baseplate is 2000 x 2000 metres

export const STATE = { IDLE: 0, RUN: 1, JUMP: 2, DANCE: 3 }; // DANCE + n = emote number n (see EMOTES)
export const EMOTES = ['Breakdance', 'Billy Bounce', 'Jog', 'Flip'];
export const ADMIN_NAME = 'enzae';
export const GIANT_SCALE = 3;

export const NET = {
  stateHz: 15,        // how often a client sends its position
  snapHz: 15,         // how often the server broadcasts the world
  maxPlayers: 32,
  maxName: 16,
};

export const BOT = {
  name: 'Nawi',
  speed: 4.4,         // m/s (players run at 5.6, so you can escape)
  stopDistance: 0.6,  // she runs right up to her target
  catchRadius: 0.9,   // closer than this (and not jumping over her) = caught -> back to the menu
  catchHeight: 1.0,   // she can't jump: if your feet are higher than this you are safe
  switchRatio: 0.8,   // only switch target if another player is this much closer
  spawn: { x: 14, z: 14 },
};

// Water spray: a stream from the player's chest, straight ahead. Hitting Nawi stuns her.
export const SPRAY = {
  range: 9,         // m
  halfWidth: 1.0,   // m, half width of the hitbox (includes Nawi's body)
  cooldown: 1.0,    // s between sprays
  stun: 3,          // s Nawi stands still after a hit
  speed: 13,        // m/s of the water droplets (visuals)
};

export function cleanName(s) {
  return String(s ?? '').replace(/[^\p{L}\p{N} _\-.]/gu, '').trim().slice(0, NET.maxName);
}

export function makeBot(id, x = BOT.spawn.x, z = BOT.spawn.z) {
  return { id, x, y: 0, z, r: 0, s: STATE.IDLE, targetId: null, stun: 0 };
}

/** Chase the nearest target. targets: [{id, x, z}] */
export function stepBot(bot, targets, dt) {
  if (bot.stun > 0) { bot.stun = Math.max(0, bot.stun - dt); bot.s = STATE.IDLE; return; } // stunned: stands still
  let best = null, bd = Infinity, cur = null, cd = Infinity;
  for (const t of targets) {
    const d = Math.hypot(t.x - bot.x, t.z - bot.z);
    if (d < bd) { bd = d; best = t; }
    if (t.id === bot.targetId) { cur = t; cd = d; }
  }
  // stick with the current target unless another one is clearly closer (avoids flip-flopping)
  if (cur && best !== cur && !(bd < cd * BOT.switchRatio)) { best = cur; bd = cd; }
  bot.targetId = best ? best.id : null;
  if (!best) { bot.s = STATE.IDLE; return; }

  const dx = best.x - bot.x, dz = best.z - bot.z;
  bot.r = Math.atan2(dx, dz);
  if (bd <= BOT.stopDistance) { bot.s = STATE.IDLE; return; }
  const step = Math.min(BOT.speed * dt, bd - BOT.stopDistance);
  bot.x = Math.max(-WORLD_HALF + 1, Math.min(WORLD_HALF - 1, bot.x + (dx / bd) * step));
  bot.z = Math.max(-WORLD_HALF + 1, Math.min(WORLD_HALF - 1, bot.z + (dz / bd) * step));
  bot.s = STATE.RUN;
}

/** Does a spray from (ox, oz) along the unit direction (dx, dz) hit this bot? */
export function sprayHitsBot(ox, oz, dx, dz, bot, range = SPRAY.range, halfWidth = SPRAY.halfWidth) {
  const rx = bot.x - ox, rz = bot.z - oz;
  const along = rx * dx + rz * dz;
  if (along < 0 || along > range) return false;
  return Math.abs(rx * dz - rz * dx) < halfWidth;
}

/** Apply a spray to all bots, returns how many were hit. */
export function applySpray(bots, ox, oz, dx, dz, range = SPRAY.range) {
  let hits = 0;
  for (const b of bots) if (sprayHitsBot(ox, oz, dx, dz, b, range)) { b.stun = SPRAY.stun; hits++; }
  return hits;
}

// ======================= free-for-all rounds =======================
export const GAME = {
  minPlayers: 2,        // a round starts when this many players are in
  countdown: 5,         // s before the first round of a lobby
  endDelay: 6,          // s between a round ending and the next one starting
  maxHp: 100,
  sprayDamage: 50,      // % of max hp per water hit (two hits = out)
  botDamage: 50,
  botHitCooldown: 1.5,  // s of protection after the bot hit you
  healAmount: 50,
  healTime: 3,          // s the heal takes; one use per round
  spawnProtect: 2,      // s the bot can't hurt you after a round starts
  playerRadius: 0.4,
  botRadius: 0.45,
  spawnRadius: 26,
  zone: { r0: 48, r1: 7, delay: 20, shrinkTime: 150, dps: 4 }, // slow shrinking damage zone (hp per second outside)
};

function mulberry32(a) {
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** (no walls any more; the giant chess pieces are circle colliders the client keeps up to date) */
export const OBSTACLES = [];
export const COLLIDERS = []; // {x, z, r}

// ---- chess board: 8x8 squares of 4 m, in the middle of the arena (the centre of the damage zone) ----
export const CHESS = { sq: 4, half: 16, cx: 0, cz: 0 };
export function squareCenter(i) { return { x: CHESS.cx - 3.5 * CHESS.sq + (i % 8) * CHESS.sq, z: CHESS.cz - 3.5 * CHESS.sq + Math.floor(i / 8) * CHESS.sq }; }
export function squareAt(x, z) {
  const c = Math.floor((x - CHESS.cx + CHESS.half) / CHESS.sq), r = Math.floor((z - CHESS.cz + CHESS.half) / CHESS.sq);
  return c < 0 || c > 7 || r < 0 || r > 7 ? -1 : r * 8 + c;
}
export function initialBoard() {
  const back = ['R', 'N', 'B', 'Q', 'K', 'B', 'N', 'R'], b = new Array(64).fill(null);
  for (let c = 0; c < 8; c++) { b[c] = 'b' + back[c]; b[8 + c] = 'bP'; b[48 + c] = 'wP'; b[56 + c] = 'w' + back[c]; }
  return b;
}

/** push a circle (o.x, o.z, radius) out of the obstacles; mutates o */
export function pushOut(o, rad) {
  for (const c of COLLIDERS) {
    const dx = o.x - c.x, dz = o.z - c.z, d = Math.hypot(dx, dz), min = c.r + rad;
    if (d >= min) continue;
    if (d > 1e-6) { o.x += (dx / d) * (min - d); o.z += (dz / d) * (min - d); } else o.x += min;
  }
  for (const b of OBSTACLES) {
    const cx = Math.max(b.x - b.hx, Math.min(b.x + b.hx, o.x)), cz = Math.max(b.z - b.hz, Math.min(b.z + b.hz, o.z));
    let dx = o.x - cx, dz = o.z - cz;
    const d2 = dx * dx + dz * dz;
    if (d2 >= rad * rad) continue;
    if (d2 > 1e-9) { const d = Math.sqrt(d2), k = (rad - d) / d; o.x += dx * k; o.z += dz * k; }
    else { // centre is inside the box: leave through the nearest side
      const px = b.hx - Math.abs(o.x - b.x), pz = b.hz - Math.abs(o.z - b.z);
      if (px < pz) o.x += (o.x >= b.x ? 1 : -1) * (px + rad); else o.z += (o.z >= b.z ? 1 : -1) * (pz + rad);
    }
  }
}

/** distance along (dx, dz) from (ox, oz) to the first obstacle, at most `max` */
export function rayDist(ox, oz, dx, dz, max) {
  let best = max;
  for (const b of OBSTACLES) {
    let t0 = 0, t1 = best;
    for (const [o, d, lo, hi] of [[ox, dx, b.x - b.hx, b.x + b.hx], [oz, dz, b.z - b.hz, b.z + b.hz]]) {
      if (Math.abs(d) < 1e-9) { if (o < lo || o > hi) { t1 = -1; break; } continue; }
      let a = (lo - o) / d, c = (hi - o) / d;
      if (a > c) [a, c] = [c, a];
      t0 = Math.max(t0, a); t1 = Math.min(t1, c);
      if (t0 > t1) { t1 = -1; break; }
    }
    if (t1 >= t0 && t1 >= 0 && t0 < best) best = t0;
  }
  return best;
}

const PHASE = ['wait', 'count', 'play', 'end'];
const r2 = (n) => Math.round(n * 100) / 100;

/**
 * The whole game rules (rounds, damage, zone, bot). Runs on the Node server, and locally in solo mode.
 * Call join/leave/setState/spray/heal for input, step(dt) every tick, drain() for targeted events,
 * snapshot() for the broadcast.
 */
export class Game {
  constructor({ minPlayers = GAME.minPlayers, botCount = 1 } = {}) {
    this.minPlayers = minPlayers;
    this.players = new Map();
    this.bots = Array.from({ length: botCount }, (_, i) => makeBot(`bot${i + 1}`, BOT.spawn.x + i * 3, BOT.spawn.z));
    this.phase = 0; // index into PHASE
    this.timer = 0;
    this.round = 0;
    this.roundT = 0;
    this.winner = '';
    this.t = 0;
    this.zoneR = GAME.zone.r0;
    this.events = [];
    this.board = initialBoard();
  }
  get phaseName() { return PHASE[this.phase]; }
  drain() { const e = this.events; this.events = []; return e; }

  join(id, name, admin = false) {
    if (this.players.has(id)) return true;
    if (this.players.size >= NET.maxPlayers) return false;
    this.players.set(id, {
      id, name, x: 0, y: 0, z: 0, r: 0, s: 0, hp: GAME.maxHp, hasPos: false, heal: 0, healUsed: false,
      alive: this.phaseName !== 'play', // joining during a round = spectator until the next one
      botImmune: 0, ignoreUntil: 0, lastSpray: -9,
      kills: 0, wins: 0, streak: 0, inRound: false, giant: false, range: false, admin,
    });
    this.events.push({ to: id, t: 'board', b: this.board });
    return true;
  }
  leave(id) { this.players.delete(id); }

  setState(id, x, y, z, r, s) {
    const p = this.players.get(id);
    if (!p || this.t < p.ignoreUntil) return;
    p.x = x; p.y = y; p.z = z; p.r = r;
    p.s = s === STATE.RUN || s === STATE.JUMP || (s >= STATE.DANCE && s < STATE.DANCE + EMOTES.length) ? s : STATE.IDLE;
    p.hasPos = true;
  }

  spray(id, dx, dz) {
    const p = this.players.get(id);
    if (!p || !p.hasPos || this.t - p.lastSpray < SPRAY.cooldown * 0.8) return;
    const len = Math.hypot(dx, dz);
    if (len < 0.5) return;
    dx /= len; dz /= len;
    p.lastSpray = this.t;
    const max = p.range ? 4000 : SPRAY.range; // admin: the whole map
    const range = rayDist(p.x, p.z, dx, dz, max);
    this.events.push({ t: 'fx', from: id, x: r2(p.x), y: r2(p.y), z: r2(p.z), dx: r2(dx), dz: r2(dz), rg: Math.min(range, 4000), h: p.giant ? GIANT_SCALE : 1 });
    if (!p.alive) return;
    applySpray(this.bots, p.x, p.z, dx, dz, range);
    if (this.phaseName !== 'play') return;
    for (const o of this.players.values()) {
      if (o === p || !o.alive || !o.hasPos) continue;
      if (sprayHitsBot(p.x, p.z, dx, dz, o, range, SPRAY.halfWidth * 0.8 * (o.giant ? GIANT_SCALE : 1))) this._damage(o, GAME.sprayDamage, p);
    }
  }

  heal(id) {
    const p = this.players.get(id);
    if (!p || !p.alive || this.phaseName !== 'play' || p.healUsed || p.heal > 0 || p.hp >= GAME.maxHp) return;
    p.heal = GAME.healTime;
    p.healUsed = true;
  }

  _damage(p, amt, by) {
    p.hp -= amt;
    if (p.hp <= 0) { p.hp = 0; p.alive = false; p.heal = 0; if (by && by !== p) by.kills++; }
  }

  /** admin panel toggles (only for admin players) */
  setAdmin(id, o) {
    const p = this.players.get(id);
    if (!p || !p.admin) return;
    if (typeof o.giant === 'boolean') p.giant = o.giant;
    if (typeof o.range === 'boolean') p.range = o.range;
    if (o.resetBoard) { this.board = initialBoard(); this.events.push({ t: 'board', b: this.board }); }
  }

  /** move a chess piece (you have to stand next to it and on the target square) */
  move(id, from, to) {
    const p = this.players.get(id);
    if (!p || !p.alive || !p.hasPos || !Number.isInteger(from) || !Number.isInteger(to)) return;
    if (from < 0 || from > 63 || to < 0 || to > 63 || from === to || !this.board[from]) return;
    const b = squareCenter(to), reach = (p.giant ? GIANT_SCALE : 1) * CHESS.sq * 0.9;
    if (Math.hypot(p.x - b.x, p.z - b.z) > reach) return; // you have to stand on the square you put the piece on
    this.board[to] = this.board[from];
    this.board[from] = null;
    this.events.push({ t: 'board', b: this.board });
  }

  _startRound() {
    this.round++;
    this.phase = 2; this.roundT = 0; this.winner = '';
    this.zoneR = GAME.zone.r0;
    const list = [...this.players.values()];
    const off = Math.random() * Math.PI * 2;
    list.forEach((p, i) => {
      const a = off + (i / list.length) * Math.PI * 2;
      p.x = Math.sin(a) * GAME.spawnRadius; p.z = Math.cos(a) * GAME.spawnRadius; p.y = 0;
      p.r = Math.atan2(-p.x, -p.z);
      p.hp = GAME.maxHp; p.alive = true; p.heal = 0; p.healUsed = false; p.botImmune = GAME.spawnProtect; p.inRound = true;
      p.ignoreUntil = this.t + 0.4;
      this.events.push({ to: p.id, t: 'spawn', x: r2(p.x), z: r2(p.z), r: r2(p.r) });
    });
    this.bots.forEach((b, i) => { b.x = i * 3; b.z = i * 3; b.y = 0; b.stun = 0; b.targetId = null; b.s = STATE.IDLE; });
  }

  _endRound(winner) {
    this.phase = 3; this.timer = GAME.endDelay;
    this.winner = winner ? winner.name : '';
    for (const p of this.players.values()) if (p.inRound) { if (p === winner) { p.streak++; p.wins++; } else p.streak = 0; p.inRound = false; }
  }

  step(dt) {
    this.t += dt;
    const n = this.players.size;
    for (const p of this.players.values()) {
      if (p.botImmune > 0) p.botImmune -= dt;
      if (p.alive && p.heal > 0) {
        p.heal -= dt;
        if (p.heal <= 0) { p.heal = 0; p.hp = Math.min(GAME.maxHp, p.hp + GAME.healAmount); }
      }
    }
    const ph = this.phaseName;
    if (ph === 'wait') {
      if (n >= this.minPlayers) { this.phase = 1; this.timer = GAME.countdown; }
    } else if (ph === 'count') {
      if (n < this.minPlayers) this.phase = 0;
      else { this.timer -= dt; if (this.timer <= 0) this._startRound(); }
    } else if (ph === 'end') {
      this.timer -= dt;
      if (this.timer <= 0) { if (n >= this.minPlayers) this._startRound(); else this.phase = 0; }
    }

    if (this.phaseName !== 'play') { for (const b of this.bots) stepBot(b, [], dt); return; }

    this.roundT += dt;
    const z = GAME.zone, k = Math.max(0, Math.min(1, (this.roundT - z.delay) / z.shrinkTime));
    this.zoneR = z.r0 + (z.r1 - z.r0) * k;

    const alive = [...this.players.values()].filter((p) => p.alive);
    const targets = alive.filter((p) => p.hasPos).map((p) => ({ id: p.id, x: p.x, z: p.z }));
    for (const b of this.bots) {
      stepBot(b, targets, dt);
      pushOut(b, GAME.botRadius);
    }
    for (const p of alive) {
      if (Math.hypot(p.x, p.z) > this.zoneR) this._damage(p, z.dps * dt);
      if (!p.alive || p.botImmune > 0 || p.y >= BOT.catchHeight) continue;
      for (const b of this.bots) {
        if (b.stun <= 0 && Math.hypot(b.x - p.x, b.z - p.z) < BOT.catchRadius) {
          this._damage(p, GAME.botDamage);
          p.botImmune = GAME.botHitCooldown;
          break;
        }
      }
    }
    const left = [...this.players.values()].filter((p) => p.alive);
    if (this.minPlayers > 1 ? left.length <= 1 : left.length === 0) this._endRound(left[0]);
  }

  snapshot() {
    return {
      t: 'snap', n: this.players.size, ph: this.phase, tm: r2(Math.max(0, this.timer)), rd: this.round, w: this.winner, z: r2(this.zoneR),
      p: [...this.players.values()].map((c) => [c.id, c.name, r2(c.x), r2(c.y), r2(c.z), r2(c.r), c.s, Math.ceil(c.hp), c.alive ? 1 : 0, r2(c.heal), c.healUsed ? 1 : 0, c.kills, c.streak, (c.giant ? 1 : 0) | (c.range ? 2 : 0) | (c.admin ? 4 : 0), c.wins]),
      b: this.bots.map((b) => [b.id, r2(b.x), r2(b.y), r2(b.z), r2(b.r), b.s, r2(b.stun)]),
    };
  }
}

/** compact snapshot (as sent over the wire) -> objects */
export function decodeSnap(m) {
  return {
    count: m.n, phase: PHASE[m.ph] || 'wait', timer: m.tm, round: m.rd, winner: m.w || '', zone: m.z,
    players: m.p.map((a) => ({ id: a[0], name: a[1], x: a[2], y: a[3], z: a[4], r: a[5], s: a[6], hp: a[7], alive: !!a[8], heal: a[9], used: !!a[10], kills: a[11] || 0, streak: a[12] || 0, giant: !!(a[13] & 1), range: !!(a[13] & 2), admin: !!(a[13] & 4), wins: a[14] || 0 })),
    bots: m.b.map((a) => ({ id: a[0], x: a[1], y: a[2], z: a[3], r: a[4], s: a[5], stun: a[6] || 0 })),
  };
}
