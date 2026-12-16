import { Game, decodeSnap, NET, ADMIN_NAME } from './shared.js';

const ADMIN_KEY = new URLSearchParams(location.search).get('admin') || '';

const r2 = (n) => Math.round(n * 100) / 100;
const ME = 'me';

/** Solo mode: the same game rules as the server (but a round already starts with one player). */
class LocalServer {
  constructor() {
    this.game = new Game({ minPlayers: 1, botCount: 0 });
    this.acc = 0;
  }
}

/**
 * Connects to the game server (WebSocket). If that fails, or the connection drops, it switches to solo mode,
 * so the rest of the game doesn't care which one it is.
 */
export class Net {
  constructor(url) {
    this.url = url;
    this.ws = null;
    this.online = false;
    this.selfId = null;
    this.joined = false;
    this.selfState = null;
    this.local = new LocalServer();
    this.onSnap = () => {};
    this.onStatus = () => {};
    this.onFx = () => {};
    this.onEvent = () => {};
    this._sendT = 0;
    this.connecting = null;
  }

  connect(timeoutMs = 3500) {
    if (!this.url) { this._goOffline('nourl'); return Promise.resolve(false); }
    this.connecting = new Promise((resolve) => {
      let settled = false;
      const fail = () => { if (settled) return; settled = true; try { ws.close(); } catch { /* ignore */ } this._goOffline('failed'); resolve(false); };
      let ws;
      try { ws = new WebSocket(this.url); } catch { fail(); return; }
      const timer = setTimeout(fail, timeoutMs);
      ws.onopen = () => {
        if (settled) return;
        settled = true; clearTimeout(timer);
        this.ws = ws; this.online = true;
        this.onStatus('online');
        if (this.joined) this._send({ t: 'join', name: this.name, key: ADMIN_KEY });
        resolve(true);
      };
      ws.onmessage = (e) => this._onMessage(e.data);
      ws.onerror = () => { if (!settled) { clearTimeout(timer); fail(); } };
      ws.onclose = () => {
        if (!settled) { clearTimeout(timer); fail(); return; }
        if (this.online) { this.online = false; this._goOffline('lost'); }
      };
    });
    return this.connecting;
  }

  _goOffline(why) {
    this.online = false;
    this.selfId = ME;
    if (this.joined) this.local.game.join(ME, this.name, this.name.toLowerCase() === ADMIN_NAME);
    this.onStatus(why === 'lost' ? 'lost' : 'offline');
  }

  _send(obj) {
    if (this.ws && this.ws.readyState === 1) this.ws.send(JSON.stringify(obj));
  }

  _onMessage(raw) {
    let m;
    try { m = JSON.parse(raw); } catch { return; }
    if (m.t === 'welcome') this.selfId = m.id;
    else if (m.t === 'full') { this.onStatus('full'); try { this.ws.close(); } catch { /* ignore */ } }
    else if (m.t === 'fx') this.onFx(m);
    else if (m.t === 'spawn' || m.t === 'board') this.onEvent(m);
    else if (m.t === 'snap') this.onSnap(decodeSnap(m));
  }

  join(name) {
    this.joined = true;
    this.name = name;
    if (this.online) this._send({ t: 'join', name, key: ADMIN_KEY });
    else this.local.game.join(ME, name, String(name).toLowerCase() === ADMIN_NAME);
  }

  /** tell the server (or the solo-mode bot) about a spray; dx/dz = unit direction */
  sendSpray(dx, dz) {
    if (this.online) this._send({ t: 'spray', dx: r2(dx), dz: r2(dz) });
    else this.local.game.spray(ME, dx, dz);
  }

  sendMove(from, to) {
    if (this.online) this._send({ t: 'move', from, to });
    else this.local.game.move(ME, from, to);
  }

  sendAdmin(o) {
    if (this.online) this._send({ t: 'admin', ...o });
    else this.local.game.setAdmin(ME, o);
  }

  sendHeal() {
    if (this.online) this._send({ t: 'heal' });
    else this.local.game.heal(ME);
  }

  /** back to the menu: stop being a player (the bot stops chasing you) */
  leave() {
    this.joined = false;
    this.selfState = null;
    this.local.game.leave(ME);
    if (this.online) this._send({ t: 'leave' });
  }

  /** call every frame while playing; sends at most NET.stateHz times per second */
  sendState(st) {
    this.selfState = st;
    if (!this.joined) return;
    if (!this.online) { this.local.game.setState(ME, st.x, st.y, st.z, st.r, st.s); return; }
    const now = performance.now();
    if (now - this._sendT < 1000 / NET.stateHz) return;
    this._sendT = now;
    this._send({ t: 'state', x: r2(st.x), y: r2(st.y), z: r2(st.z), r: r2(st.r), s: st.s });
  }

  /** call every frame; advances the solo-mode world */
  tick(dt) {
    if (this.online) return;
    const L = this.local;
    L.game.step(dt);
    for (const e of L.game.drain()) if (e.to === ME || (!e.to && e.t === 'board')) this.onEvent(e);
    L.acc += dt;
    if (L.acc >= 1 / NET.snapHz) { L.acc = 0; this.onSnap(decodeSnap(L.game.snapshot())); }
  }
}

