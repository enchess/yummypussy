import * as THREE from 'three';
import { WORLD_HALF, GAME, pushOut } from './shared.js';
import { isTouch } from './config.js';

export const CONFIG = {
  runSpeed: 5.6,        // m/s
  runNaturalSpeed: 3.4, // ground speed (m/s) the Running clip was authored for; playback is scaled by speed / this
  groundAccel: 70,
  airAccel: 22,
  turnRate: 14,         // how quickly the character faces the movement direction
  gravity: 30,          // m/s^2
  jumpTimeScale: 1.0,   // playback speed of the jump clip; lower = floatier, longer jumps
  camDistance: 5.5,
  camHeight: 1.55,      // look-at height above the feet
  mouseSens: 0.0024,
  fade: 0.18,           // animation cross-fade seconds
};

const _v = new THREE.Vector3();
const _t = new THREE.Vector3();

export class Player {
  /**
   * @param {object} o
   * @param {THREE.Group} o.root      group that is moved/rotated in the world (feet at y=0)
   * @param {THREE.Object3D} o.model  the animated GLB scene
   * @param {{idle:THREE.AnimationClip, run:THREE.AnimationClip, jump:THREE.AnimationClip}} o.clips
   * @param {THREE.PerspectiveCamera} o.camera
   * @param {HTMLElement} o.dom
   */
  constructor({ root, model, clips, camera, dom }) {
    this.root = root;
    this.camera = camera;
    this.dom = dom;

    this.vel = new THREE.Vector3();
    this.grounded = true;
    this.facing = 0; // radians, 0 = +Z
    this.yaw = Math.PI; // camera starts behind the character
    this.pitch = 0.35;
    this.keys = new Set();
    this.state = 'idle';
    this.manageCamera = true;
    this.touchMove = null;   // {x, z} from the on-screen stick
    this.touchJump = false;  // on-screen jump button

    this.mixer = new THREE.AnimationMixer(model);
    this.actions = {
      idle: this.mixer.clipAction(clips.idle),
      run: this.mixer.clipAction(clips.run),
      jump: this.mixer.clipAction(clips.jump),
    };
    clips.emotes.forEach((c, i) => { this.actions['e' + i] = this.mixer.clipAction(c); });
    this.emote = -1;      // index of the playing emote, -1 = none
    this.scaleMul = 1;    // 3 for the admin giant
    this.actions.jump.setLoop(THREE.LoopOnce, 1);
    this.actions.jump.clampWhenFinished = true;
    // Jump physics are derived from the clip, so the body lands exactly when the animation does.
    const { takeoff = 0, landing = clips.jump.duration } = clips.jump.userData;
    this.jumpTakeoff = takeoff;
    const airTime = (landing - takeoff) / CONFIG.jumpTimeScale;
    this.jumpVelocity = (CONFIG.gravity * airTime) / 2;
    this.jumpHeight = (CONFIG.gravity * airTime * airTime) / 8;
    this.actions.idle.play();
    this.current = this.actions.idle;

    this._bindInput();
  }

  _bindInput() {
    const typing = (e) => e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement;
    const down = (e) => {
      if (typing(e)) return; // don't steal keys from the name field
      if (e.code === 'Space') e.preventDefault();
      this.keys.add(e.code);
    };
    addEventListener('keydown', down);
    addEventListener('keyup', (e) => this.keys.delete(e.code));
    addEventListener('blur', () => this.keys.clear());

    const dom = this.dom;
    const look = (dx, dy) => {
      this.yaw -= dx * CONFIG.mouseSens;
      this.pitch = THREE.MathUtils.clamp(this.pitch + dy * CONFIG.mouseSens, -0.2, 1.1);
    };
    dom.addEventListener('click', () => {
      if (isTouch) return;
      if (document.pointerLockElement !== dom) dom.requestPointerLock?.();
    });
    addEventListener('mousemove', (e) => {
      if (document.pointerLockElement === dom || (e.buttons & 1)) look(e.movementX, e.movementY);
    });
    // touch: one finger drags to look, two fingers pinch to zoom (the stick and buttons are separate elements)
    const touches = new Map(); // pointerId -> {x, y}
    let pinch = 0;
    const dist = () => { const [a, b] = [...touches.values()]; return Math.hypot(a.x - b.x, a.y - b.y); };
    dom.addEventListener('pointerdown', (e) => {
      if (e.pointerType !== 'touch') return;
      touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (touches.size === 2) pinch = dist();
      try { dom.setPointerCapture(e.pointerId); } catch { /* ignore */ }
    });
    dom.addEventListener('pointermove', (e) => {
      const t = touches.get(e.pointerId);
      if (!t) return;
      if (touches.size === 1) look((e.clientX - t.x) * 1.5, (e.clientY - t.y) * 1.5);
      t.x = e.clientX; t.y = e.clientY;
      if (touches.size === 2) {
        const d = dist();
        if (pinch > 0 && Math.abs(d - pinch) < 150) CONFIG.camDistance = THREE.MathUtils.clamp(CONFIG.camDistance * Math.pow(pinch / d, 0.6), 3.5, 14);
        pinch = d;
      }
    });
    const endLook = (e) => { touches.delete(e.pointerId); pinch = 0; };
    dom.addEventListener('pointerup', endLook);
    dom.addEventListener('pointercancel', endLook);
    dom.addEventListener('lostpointercapture', endLook);
    // never keep "ghost" fingers (a missed pointerup would make every move look like a pinch)
    const syncTouches = (e) => { if (!e.touches || e.touches.length < 2) { pinch = 0; if (!e.touches || e.touches.length === 0) touches.clear(); } };
    addEventListener('touchend', syncTouches, { passive: true });
    addEventListener('touchcancel', syncTouches, { passive: true });
    addEventListener('blur', () => { touches.clear(); pinch = 0; });
    // stop Safari from zooming the whole page
    for (const ev of ['gesturestart', 'gesturechange', 'gestureend']) addEventListener(ev, (e) => e.preventDefault());
    addEventListener('touchmove', (e) => { if (e.touches.length > 1) e.preventDefault(); }, { passive: false });
    addEventListener('wheel', (e) => {
      CONFIG.camDistance = THREE.MathUtils.clamp(CONFIG.camDistance + Math.sign(e.deltaY) * 0.5, 3.5, 12);
    }, { passive: true });
  }

  _input() {
    const k = this.keys;
    const x = (k.has('KeyD') || k.has('ArrowRight') ? 1 : 0) - (k.has('KeyA') || k.has('ArrowLeft') ? 1 : 0);
    const z = (k.has('KeyW') || k.has('ArrowUp') ? 1 : 0) - (k.has('KeyS') || k.has('ArrowDown') ? 1 : 0);
    let tx = x, tz = z;
    if (this.touchMove) { tx += this.touchMove.x; tz += this.touchMove.z; }
    const m = Math.hypot(tx, tz);
    if (m > 1) { tx /= m; tz /= m; }
    if (m < 0.2) { tx = 0; tz = 0; } // dead zone
    return { x: tx, z: tz, jump: k.has('Space') || this.touchJump };
  }

  _play(name, { fade = CONFIG.fade, timeScale = 1, time } = {}) {
    const next = this.actions[name];
    if (this.current === next) {
      next.timeScale = timeScale;
      return;
    }
    next.reset();
    if (time !== undefined) next.time = time;
    next.timeScale = timeScale;
    next.enabled = true;
    next.setEffectiveWeight(1);
    next.play();
    this.current.fadeOut(fade);
    next.fadeIn(fade);
    this.current = next;
    this.state = name;
  }

  update(dt) {
    dt = Math.min(dt, 0.05);
    const inp = this._input();
    const s = Math.sin(this.yaw), c = Math.cos(this.yaw);
    const fwd = _v.set(-s, 0, -c);
    // camera-relative movement
    const mx = fwd.x * inp.z + c * inp.x;
    const mz = fwd.z * inp.z - s * inp.x;
    const len = Math.hypot(mx, mz);
    const moving = len > 0.001;

    const sp = CONFIG.runSpeed * (this.scaleMul > 1 ? 1.6 : 1);
    const tx = moving ? (mx / len) * sp : 0;
    const tz = moving ? (mz / len) * sp : 0;
    const accel = (this.grounded ? CONFIG.groundAccel : CONFIG.airAccel) * dt;
    const dx = tx - this.vel.x, dz = tz - this.vel.z;
    const dl = Math.hypot(dx, dz);
    if (dl <= accel) { this.vel.x = tx; this.vel.z = tz; }
    else { this.vel.x += (dx / dl) * accel; this.vel.z += (dz / dl) * accel; }

    // jump
    if (inp.jump && this.grounded) {
      this.emote = -1;
      this.vel.y = this.jumpVelocity;
      this.grounded = false;
      this._play('jump', { fade: 0.08, time: this.jumpTakeoff, timeScale: CONFIG.jumpTimeScale });
    }

    // gravity + integrate
    this.vel.y -= CONFIG.gravity * dt;
    const p = this.root.position;
    p.addScaledVector(this.vel, dt);
    p.x = THREE.MathUtils.clamp(p.x, -WORLD_HALF + 1, WORLD_HALF - 1);
    p.z = THREE.MathUtils.clamp(p.z, -WORLD_HALF + 1, WORLD_HALF - 1);
    pushOut(p, GAME.playerRadius * this.scaleMul); // walls and pillars
    let justLanded = false;
    if (p.y <= 0) {
      p.y = 0;
      if (!this.grounded) justLanded = true;
      this.grounded = true;
      this.vel.y = 0;
    }

    // face movement direction
    const hSpeed = Math.hypot(this.vel.x, this.vel.z);
    if (hSpeed > 0.5) {
      const target = Math.atan2(this.vel.x, this.vel.z);
      let d = target - this.facing;
      d = Math.atan2(Math.sin(d), Math.cos(d));
      this.facing += d * Math.min(1, CONFIG.turnRate * dt);
      this.root.rotation.y = this.facing;
    }

    // animation state
    if (this.grounded) {
      if (hSpeed > 0.8) { this.emote = -1; this._play('run', { timeScale: THREE.MathUtils.clamp(hSpeed / CONFIG.runNaturalSpeed, 0.5, 1.8) }); }
      else if (this.emote >= 0) this._play('e' + this.emote);
      else this._play('idle');
    }
    this.mixer.update(dt);

    if (this.manageCamera) this._updateCamera();
    return { justLanded, hSpeed };
  }

  /** where the follow camera wants to be (also used for the menu -> game camera transition) */
  cameraPose(outPos, outTarget, at = this.root.position) {
    const p = at;
    const cp = Math.cos(this.pitch), sp = Math.sin(this.pitch);
    const m = 1 + (this.scaleMul - 1) * 0.4, dist = CONFIG.camDistance * m; // the camera backs off a bit for the giant
    outTarget.set(p.x, p.y * 0.6 + CONFIG.camHeight * m, p.z);
    outPos.set(
      outTarget.x + Math.sin(this.yaw) * cp * dist,
      Math.max(0.3, outTarget.y + sp * dist),
      outTarget.z + Math.cos(this.yaw) * cp * dist,
    );
  }

  _updateCamera() {
    this.cameraPose(this.camera.position, _t);
    this.camera.lookAt(_t);
  }

  /** play emote n (-1 = stop; choosing the playing one again stops it). Any movement cancels it. */
  setEmote(n) { this.emote = this.grounded && n !== this.emote ? n : -1; }

  setScale(m) { this.scaleMul = m; this.root.scale.setScalar(m); }

  /** put the player at (x, z) facing the middle of the map, camera behind */
  spawn(x, z) {
    this.root.position.set(x, 0, z);
    this.vel.set(0, 0, 0);
    this.emote = -1;
    this.facing = Math.atan2(-x, -z);
    this.root.rotation.y = this.facing;
    this.yaw = this.facing + Math.PI;
    this.pitch = 0.35;
  }

  /** 0 idle / 1 run / 2 jump, as sent over the network */
  get netState() {
    return this.state === 'jump' ? 2 : this.state === 'run' ? 1 : /^e\d+$/.test(this.state) ? 3 + Number(this.state.slice(1)) : 0;
  }
}
