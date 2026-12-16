import * as THREE from 'three';
import { CHESS, COLLIDERS, squareCenter, squareAt } from './shared.js';

const WHITE = 0xe9e3d3, BLACK = 0x2f2f36;
const HEIGHT = { P: 4.6, R: 6.4, N: 7.4, B: 8.4, Q: 9.6, K: 11 };

function mats(color) {
  return new THREE.MeshStandardMaterial({ color, roughness: 0.55, metalness: 0.05 });
}

/** one giant chess piece, built from simple solids (feet at y = 0) */
function makePiece(type, color) {
  const m = mats(color);
  const g = new THREE.Group();
  const add = (geo, y, sx = 1, sz = 1) => {
    const mesh = new THREE.Mesh(geo, m);
    mesh.position.y = y;
    mesh.scale.set(sx, 1, sz);
    mesh.castShadow = mesh.receiveShadow = true;
    g.add(mesh);
    return mesh;
  };
  const cyl = (rt, rb, h) => new THREE.CylinderGeometry(rt, rb, h, 28);
  const sph = (r) => new THREE.SphereGeometry(r, 24, 16);
  const H = HEIGHT[type];
  add(cyl(2.1, 2.3, 0.6), 0.3);                 // foot
  add(cyl(1.7, 1.9, 0.4), 0.8);
  switch (type) {
    case 'P':
      add(cyl(0.7, 1.4, H - 2.6), 1.0 + (H - 2.6) / 2);
      add(cyl(1.3, 1.3, 0.3), H - 1.7);
      add(sph(1.15), H - 0.9);
      break;
    case 'R':
      add(cyl(1.2, 1.7, H - 2.2), 1.0 + (H - 2.2) / 2);
      add(cyl(1.9, 1.5, 1.2), H - 1.1);
      for (let i = 0; i < 4; i++) {
        const a = (i / 4) * Math.PI * 2 + Math.PI / 4;
        const b = add(new THREE.BoxGeometry(1.0, 0.9, 1.0), H + 0.3);
        b.position.x = Math.cos(a) * 1.25; b.position.z = Math.sin(a) * 1.25;
      }
      break;
    case 'N': {
      add(cyl(1.3, 1.7, 2.4), 2.2);
      const neck = add(new THREE.BoxGeometry(2.0, 4.2, 1.6), 4.6);
      neck.rotation.z = -0.25; neck.position.x = 0.15;
      const head = add(new THREE.BoxGeometry(3.0, 1.7, 1.6), H - 1.1);
      head.position.x = 0.9; head.rotation.z = 0.12;
      const ear = add(new THREE.BoxGeometry(0.6, 1.0, 0.5), H - 0.1);
      ear.position.x = -0.3; ear.position.z = 0.4;
      const ear2 = ear.clone(); ear2.position.z = -0.4; g.add(ear2);
      break;
    }
    case 'B':
      add(cyl(0.8, 1.5, H - 3.6), 1.0 + (H - 3.6) / 2);
      add(sph(1.55), H - 2.1, 1, 1).scale.y = 1.45;
      add(cyl(1.1, 1.1, 0.25), H - 3.3);
      add(sph(0.5), H + 0.1);
      break;
    case 'Q':
      add(cyl(1.0, 1.6, H - 3.0), 1.0 + (H - 3.0) / 2);
      add(cyl(2.1, 1.1, 2.0), H - 1.9);
      add(cyl(2.2, 2.2, 0.3), H - 0.8);
      add(sph(0.65), H - 0.1);
      break;
    case 'K':
      add(cyl(1.1, 1.7, H - 3.8), 1.0 + (H - 3.8) / 2);
      add(cyl(2.0, 1.2, 2.2), H - 3.0);
      add(cyl(2.1, 2.1, 0.3), H - 1.8);
      add(new THREE.BoxGeometry(0.7, 2.6, 0.7), H - 0.2);
      add(new THREE.BoxGeometry(1.8, 0.7, 0.7), H - 0.1);
      break;
    default: break;
  }
  g.userData.mats = [m];
  return g;
}

/** the giant chess board and its pieces (positions come from the server as a 64-slot array) */
export class ChessSet {
  constructor(scene) {
    this.group = new THREE.Group();
    scene.add(this.group);
    // floor
    const c = document.createElement('canvas');
    c.width = c.height = 512;
    const g = c.getContext('2d');
    for (let r = 0; r < 8; r++) for (let q = 0; q < 8; q++) {
      g.fillStyle = (r + q) % 2 ? '#5a3f2e' : '#e3d3ac';
      g.fillRect(q * 64, r * 64, 64, 64);
    }
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 8;
    const size = CHESS.sq * 8;
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(size, size), new THREE.MeshStandardMaterial({ map: tex, roughness: 0.6 }));
    floor.rotation.x = -Math.PI / 2;
    floor.position.set(CHESS.cx, 0.12, CHESS.cz);
    floor.receiveShadow = true;
    const frame = new THREE.Mesh(new THREE.BoxGeometry(size + CHESS.sq * 0.6, 0.15, size + CHESS.sq * 0.6), new THREE.MeshStandardMaterial({ color: '#2a1d14', roughness: 0.8 }));
    frame.position.set(CHESS.cx, -0.05, CHESS.cz);
    frame.receiveShadow = true;
    this.group.add(frame, floor);
    // marker for the square you stand on / the selected square
    this.marker = new THREE.Mesh(new THREE.PlaneGeometry(CHESS.sq, CHESS.sq), new THREE.MeshBasicMaterial({ color: 0x4cd964, transparent: true, opacity: 0.32, depthWrite: false }));
    this.marker.rotation.x = -Math.PI / 2;
    this.marker.position.y = 0.18;
    this.marker.visible = false;
    this.group.add(this.marker);
    this.pieces = new Array(64).fill(null); // {code, group, tx, tz}
    this.selected = -1;
    this.pool = new Map();
  }

  /** (re)build from the board array; pieces slide to their new squares */
  setBoard(board) {
    const old = this.pieces;
    const next = new Array(64).fill(null);
    const free = []; // pieces that left their square
    for (let i = 0; i < 64; i++) if (old[i] && old[i].code !== board[i]) free.push(old[i]);
    for (let i = 0; i < 64; i++) {
      const code = board[i];
      if (!code) continue;
      if (old[i] && old[i].code === code) { next[i] = old[i]; continue; }
      const k = free.findIndex((f) => f.code === code);
      let p;
      if (k >= 0) p = free.splice(k, 1)[0];
      else {
        p = { code, group: makePiece(code[1], code[0] === 'w' ? WHITE : BLACK) };
        const c = squareCenter(i);
        p.group.position.set(c.x, 0, c.z);
        p.group.scale.setScalar(CHESS.sq / 10);
        p.group.rotation.y = code[1] === 'N' ? (code[0] === 'w' ? -Math.PI / 2 : Math.PI / 2) : 0;
        this.group.add(p.group);
      }
      next[i] = p;
    }
    for (const f of free) { this.group.remove(f.group); } // captured
    this.pieces = next;
    for (let i = 0; i < 64; i++) if (next[i]) { const c = squareCenter(i); next[i].tx = c.x; next[i].tz = c.z; }
    COLLIDERS.length = 0;
    for (let i = 0; i < 64; i++) if (next[i]) COLLIDERS.push({ x: next[i].tx, z: next[i].tz, r: CHESS.sq * 0.19, piece: next[i] });
    if (this.selected >= 0 && !next[this.selected]) this.select(-1);
  }

  /** nearest piece within `maxD` metres of (x, z), as a square index (or -1) */
  nearest(x, z, maxD) {
    let best = -1, bd = maxD;
    for (let i = 0; i < 64; i++) {
      const p = this.pieces[i];
      if (!p) continue;
      const d = Math.hypot(p.tx - x, p.tz - z);
      if (d < bd) { bd = d; best = i; }
    }
    return best;
  }

  select(sq) {
    if (this.selected >= 0 && this.pieces[this.selected]) this._glow(this.pieces[this.selected], 0);
    this.selected = sq;
    if (sq >= 0 && this.pieces[sq]) this._glow(this.pieces[sq], 1);
  }

  _glow(p, on) {
    for (const m of p.group.userData.mats) { m.emissive.set(on ? 0xffc400 : 0x000000); m.emissiveIntensity = on ? 0.55 : 0; }
  }

  /** highlight the square under (x, z) while the player is on the board */
  update(dt, x, z) {
    const sq = squareAt(x, z);
    this.marker.visible = sq >= 0;
    if (sq >= 0) { const c = squareCenter(sq); this.marker.position.x = c.x; this.marker.position.z = c.z; }
    const k = 1 - Math.exp(-dt * 6);
    for (const p of this.pieces) {
      if (!p) continue;
      const pos = p.group.position;
      pos.x += (p.tx - pos.x) * k;
      pos.z += (p.tz - pos.z) * k;
    }
    for (const c of COLLIDERS) { c.x = c.piece.group.position.x; c.z = c.piece.group.position.z; }
  }
}
