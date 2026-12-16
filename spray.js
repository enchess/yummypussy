import * as THREE from 'three';
import { SPRAY } from './shared.js';

/** Water droplets (instanced, semi-transparent blue). */
export class SprayFX {
  constructor(scene, max = 480) {
    this.max = max;
    const geo = new THREE.IcosahedronGeometry(0.075, 0);
    const mat = new THREE.MeshBasicMaterial({ color: 0x5ab8ff, transparent: true, opacity: 0.5, depthWrite: false, toneMapped: false });
    this.mesh = new THREE.InstancedMesh(geo, mat, max);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 5;
    scene.add(this.mesh);
    this.p = Array.from({ length: max }, () => ({ pos: new THREE.Vector3(), vel: new THREE.Vector3(), life: 0, delay: 0, size: 1 }));
    this.next = 0;
    this._m = new THREE.Matrix4();
    this._s = new THREE.Vector3();
    this._q = new THREE.Quaternion();
    for (let i = 0; i < max; i++) this.mesh.setMatrixAt(i, this._m.makeScale(0, 0, 0));
  }

  _spawn(x, y, z, vx, vy, vz, delay, life, size) {
    const p = this.p[this.next];
    this.next = (this.next + 1) % this.max;
    p.pos.set(x, y, z); p.vel.set(vx, vy, vz); p.life = life; p.delay = delay; p.size = size;
  }

  /** a stream from (x, y, z) along the unit horizontal direction (dx, dz) */
  emit(x, y, z, dx, dz, range = SPRAY.range, big = 1) {
    if (range > SPRAY.range * 1.5) return this._beam(x, y, z, dx, dz, range, big);
    const n = 40;
    for (let i = 0; i < n; i++) {
      const spread = 1.3;
      const sx = -dz, sz = dx; // sideways
      const side = (Math.random() - 0.5) * spread;
      const v = SPRAY.speed * (0.85 + Math.random() * 0.3);
      this._spawn(x, y, z, dx * v + sx * side, 1.2 + (Math.random() - 0.5) * 1.6, dz * v + sz * side,
        (i / n) * 0.35, 0.8, 0.6 + Math.random() * 0.8 * big);
    }
  }

  /** admin spray: a long beam of droplets over the whole range (instant, short lived) */
  _beam(x, y, z, dx, dz, range, big) {
    const n = Math.min(this.max / 2, 220);
    for (let i = 0; i < n; i++) {
      const t = Math.pow(i / n, 1.6) * Math.min(range, 1200);
      const j = (Math.random() - 0.5) * 0.9 * big;
      this._spawn(x + dx * t - dz * j, y + (Math.random() - 0.5) * 0.4 * big, z + dz * t + dx * j, 0, 0, 0, 0, 0.45 + Math.random() * 0.3, (1 + t * 0.012) * big);
    }
  }

  /** a small splash around a point (when Nawi gets hit) */
  burst(x, y, z) {
    for (let i = 0; i < 24; i++) {
      const a = Math.random() * Math.PI * 2, s = 1.5 + Math.random() * 2.5;
      this._spawn(x, y, z, Math.cos(a) * s, 2 + Math.random() * 2.5, Math.sin(a) * s, 0, 0.7, 0.7 + Math.random() * 0.7);
    }
  }

  update(dt) {
    for (let i = 0; i < this.max; i++) {
      const p = this.p[i];
      if (p.life <= 0) { continue; }
      if (p.delay > 0) { p.delay -= dt; this.mesh.setMatrixAt(i, this._m.makeScale(0, 0, 0)); continue; }
      p.life -= dt;
      p.vel.y -= 7 * dt;
      p.pos.addScaledVector(p.vel, dt);
      if (p.pos.y < 0.03) p.life = 0;
      const k = p.life > 0 ? p.size * Math.min(1, p.life / 0.25 + 0.3) : 0;
      this._m.compose(p.pos, this._q, this._s.set(k, k, k));
      this.mesh.setMatrixAt(i, this._m);
      if (p.life <= 0) this.mesh.setMatrixAt(i, this._m.makeScale(0, 0, 0));
    }
    this.mesh.instanceMatrix.needsUpdate = true;
  }
}
