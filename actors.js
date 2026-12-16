import * as THREE from 'three';
import { clone as cloneSkinned } from 'three/addons/utils/SkeletonUtils.js';
import { STATE } from './shared.js';
import { CONFIG } from './player.js';

const angleLerp = (a, b, k) => {
  let d = b - a;
  d = Math.atan2(Math.sin(d), Math.cos(d));
  return a + d * k;
};

class Actor {
  constructor() {
    this.group = new THREE.Group();
    this.target = new THREE.Vector3();
    this.targetYaw = 0;
    this.s = STATE.IDLE;
    this.yaw = 0;
    this.first = true;
    this.speed = 0;
    this._prev = new THREE.Vector3();
    this.height = 1.8;
  }
  setTarget(x, y, z, r, s, stun = 0) {
    this.stun = stun;
    this.target.set(x, y, z);
    this.targetYaw = r;
    this.s = s;
    if (this.first) {
      this.first = false;
      this.group.position.copy(this.target);
      this._prev.copy(this.target);
      this.yaw = r;
    }
  }
  _move(dt) {
    const k = 1 - Math.exp(-14 * dt);
    this._prev.copy(this.group.position);
    this.group.position.lerp(this.target, k);
    this.yaw = angleLerp(this.yaw, this.targetYaw, 1 - Math.exp(-12 * dt));
    this.group.rotation.y = this.yaw;
    const moved = Math.hypot(this.group.position.x - this._prev.x, this.group.position.z - this._prev.z);
    this.speed += (moved / Math.max(dt, 1e-4) - this.speed) * (1 - Math.exp(-10 * dt));
  }
  dispose() {
    this.group.removeFromParent();
    this.mixer?.stopAllAction();
  }
}

/** Another human player: a clone of the Rigify character with the same baked clips. */
export class RemotePlayer extends Actor {
  constructor({ model, scale, clips }) {
    super();
    const holder = new THREE.Group();
    holder.scale.setScalar(scale);
    this.body = cloneSkinned(model);
    holder.add(this.body);
    this.group.add(holder);
    this.clips = clips;
    this.mixer = new THREE.AnimationMixer(this.body);
    this.actions = {
      idle: this.mixer.clipAction(clips.idle),
      run: this.mixer.clipAction(clips.run),
      jump: this.mixer.clipAction(clips.jump),
    };
    clips.emotes.forEach((c, i) => { this.actions['e' + i] = this.mixer.clipAction(c); });
    this.scaleTo = 1;
    this.actions.jump.setLoop(THREE.LoopOnce, 1);
    this.actions.jump.clampWhenFinished = true;
    this.actions.idle.play();
    this.current = this.actions.idle;
    this.name = 'idle';
  }
  _play(name, timeScale = 1, fade = CONFIG.fade, time) {
    const next = this.actions[name];
    if (this.current === next) { next.timeScale = timeScale; return; }
    next.reset();
    if (time !== undefined) next.time = time;
    next.timeScale = timeScale;
    next.enabled = true;
    next.setEffectiveWeight(1);
    next.play();
    this.current.fadeOut(fade);
    next.fadeIn(fade);
    this.current = next;
    this.name = name;
  }
  update(dt) {
    this._move(dt);
    if (this.s === STATE.JUMP) {
      this._play('jump', CONFIG.jumpTimeScale, 0.08, this.clips.jump.userData.takeoff || 0);
    } else if (this.s >= STATE.DANCE) {
      this._play('e' + (this.s - STATE.DANCE));
    } else if (this.s === STATE.RUN) {
      this._play('run', THREE.MathUtils.clamp(this.speed / CONFIG.runNaturalSpeed, 0.5, 1.8));
    } else {
      this._play('idle');
    }
    this.mixer.update(dt);
  }
}
