import * as THREE from 'three';

/**
 * Retargets Mixamo animations onto the Rigify-style skeleton of the character GLB.
 *
 * Both rigs rest in a T-pose, so we work in world space:
 *   delta(t)   = sourceWorldRot(t) * inverse(sourceWorldRotAtRest)
 *   targetWorld = delta(t) * targetWorldRotAtRest
 *   targetLocal = inverse(parentWorldRot) * targetWorld
 * The result is baked into a plain THREE.AnimationClip on the GLB's own bones,
 * so playback afterwards is just a normal AnimationMixer.
 */

// three's loaders strip . [ ] : / from node names, so compare names without them.
const norm = (n) => n.replace(/[.\[\]:/]/g, '');

/**
 * Rigify exports leave the limbs hanging off a separate control chain (torso > ... > ORG-*), because the
 * Blender constraints that tie them to the deform spine are not exported. Re-parent the limb roots onto the
 * deform spine (keeping their rest pose) so legs/arms follow hips and chest like they do in Blender.
 */
export function fixRigHierarchy(root) {
  const byName = new Map();
  root.traverse((o) => byName.set(norm(o.name), o));
  root.updateMatrixWorld(true);
  const link = (child, parent) => {
    const c = byName.get(norm(child + '_Male_Rig')), p = byName.get(norm(parent + '_Male_Rig'));
    if (c && p) p.attach(c);
    else console.warn('rig fix: missing', child, parent);
  };
  link('ORG-spine', 'DEF-spine');                 // legs + pelvis follow the hips
  link('ORG-shoulder.L', 'DEF-spine.003');        // arms follow the chest
  link('ORG-shoulder.R', 'DEF-spine.003');
  root.updateMatrixWorld(true);
}

// Mixamo bone (without the "mixamorig:" prefix) -> Rigify DEF bone (without prefix/suffix)
export const BONE_MAP = (() => {
  const m = {
    Hips: 'spine',
    Spine: 'spine.001',
    Spine1: 'spine.002',
    Spine2: 'spine.003',
    Neck: 'spine.004',
    Head: 'spine.006',
  };
  for (const [S, s] of [['Left', 'L'], ['Right', 'R']]) {
    m[`${S}Shoulder`] = `shoulder.${s}`;
    m[`${S}Arm`] = `upper_arm.${s}`;
    m[`${S}ForeArm`] = `forearm.${s}`;
    m[`${S}Hand`] = `hand.${s}`;
    m[`${S}UpLeg`] = `thigh.${s}`;
    m[`${S}Leg`] = `shin.${s}`;
    m[`${S}Foot`] = `foot.${s}`;
    m[`${S}ToeBase`] = `toe.${s}`;
    for (const [mx, rg] of [['Thumb', 'thumb'], ['Index', 'f_index'], ['Middle', 'f_middle'], ['Ring', 'f_ring'], ['Pinky', 'f_pinky']]) {
      for (let i = 1; i <= 3; i++) m[`${S}Hand${mx}${i}`] = `${rg}.0${i}.${s}`;
    }
  }
  return m;
})();

// Which bone each bone points towards; used to align the two rigs' rest directions.
const CHILD = {
  Hips: 'Spine', Spine: 'Spine1', Spine1: 'Spine2', Spine2: 'Neck', Neck: 'Head',
  LeftShoulder: 'LeftArm', LeftArm: 'LeftForeArm', LeftForeArm: 'LeftHand', LeftHand: 'LeftHandMiddle1',
  RightShoulder: 'RightArm', RightArm: 'RightForeArm', RightForeArm: 'RightHand', RightHand: 'RightHandMiddle1',
  LeftUpLeg: 'LeftLeg', LeftLeg: 'LeftFoot', LeftFoot: 'LeftToeBase',
  RightUpLeg: 'RightLeg', RightLeg: 'RightFoot', RightFoot: 'RightToeBase',
};
for (const S of ['Left', 'Right']) {
  for (const f of ['Thumb', 'Index', 'Middle', 'Ring', 'Pinky']) {
    CHILD[`${S}Hand${f}1`] = `${S}Hand${f}2`;
    CHILD[`${S}Hand${f}2`] = `${S}Hand${f}3`;
  }
}

const targetName = (base) => norm(`DEF-${base}_Male_Rig`);

// Unreal-mannequin style skeleton (e.g. Fortnite emotes), as exported by Sketchfab: every node name carries a
// "_0<index>" suffix, e.g. "upperarm_l_011". Maps the Mixamo key -> bone name without that suffix.
export const UE_MAP = (() => {
  const m = {
    Hips: 'pelvis', Spine: 'spine_01', Spine1: 'spine_03', Spine2: 'spine_05', Neck: 'neck_01', Head: 'head',
  };
  for (const [S, s] of [['Left', 'l'], ['Right', 'r']]) {
    m[`${S}Shoulder`] = `clavicle_${s}`;
    m[`${S}Arm`] = `upperarm_${s}`;
    m[`${S}ForeArm`] = `lowerarm_${s}`;
    m[`${S}Hand`] = `hand_${s}`;
    m[`${S}UpLeg`] = `thigh_${s}`;
    m[`${S}Leg`] = `calf_${s}`;
    m[`${S}Foot`] = `foot_${s}`;
    m[`${S}ToeBase`] = `ball_${s}`;
    for (const f of ['Thumb', 'Index', 'Middle', 'Ring', 'Pinky']) {
      for (let i = 1; i <= 3; i++) m[`${S}Hand${f}${i}`] = `${f.toLowerCase()}_0${i}_${s}`;
    }
  }
  return m;
})();
export const UE_SOURCE = { map: UE_MAP, clean: (n) => norm(n).replace(/_0\d+$/, '') };
// "Billy Bounce" comes on a creature skeleton (Root / Torso / Arm_L / Thigh_L ...), node names look like "Thigh_L_02_41".
export const BILLY_MAP = (() => {
  const m = { Hips: 'Root', Spine: 'Torso', Head: 'Head' };
  for (const [S, s] of [['Left', 'L'], ['Right', 'R']]) {
    Object.assign(m, {
      [`${S}Arm`]: `Arm_${s}`, [`${S}ForeArm`]: `Forearm_${s}`, [`${S}Hand`]: `Hand_${s}`,
      [`${S}UpLeg`]: `Thigh_${s}`, [`${S}Leg`]: `Leg_${s}`, [`${S}Foot`]: `Foot_${s}`,
      [`${S}HandIndex1`]: `Index1_${s}`, [`${S}HandIndex2`]: `Index2_${s}`,
      [`${S}HandPinky1`]: `Pinky1_${s}`, [`${S}HandPinky2`]: `Pinky2_${s}`,
      [`${S}HandThumb1`]: `Thumb1_${s}`, [`${S}HandThumb2`]: `Thumb2_${s}`,
    });
  }
  return m;
})();
export const BILLY_SOURCE = { map: BILLY_MAP, directional: true, child: { Spine: 'Head', LeftHand: 'LeftHandIndex1', RightHand: 'RightHandIndex1' }, clean: (n) => norm(n).replace(/_\d+$/, '').replace(/_0\d+$/, '') };
const MIXAMO_SOURCE = { map: null, clean: (n) => norm(n).replace(/^mixamorig/, '') };

/** Collect {key, target, source?} pairs; key is the Mixamo name. */
function buildPairs(targetRoot, sourceRoot, src = MIXAMO_SOURCE) {
  const tByName = new Map();
  targetRoot.traverse((o) => tByName.set(norm(o.name), o));
  const sByName = new Map();
  if (sourceRoot) sourceRoot.traverse((o) => { const k = src.clean(o.name); if (!sByName.has(k)) sByName.set(k, o); });

  const wanted = new Set();
  const pairs = new Map();
  for (const [mx, rg] of Object.entries(BONE_MAP)) {
    const t = tByName.get(targetName(rg));
    if (!t) { console.warn('target bone missing:', rg); continue; }
    const s = sourceRoot ? sByName.get(src.map ? src.map[mx] : mx) : null;
    if (sourceRoot && !s) { console.warn('source bone missing:', mx); continue; }
    pairs.set(t, { key: mx, target: t, source: s });
    wanted.add(t);
  }
  // parent-before-child order
  const ordered = [];
  targetRoot.traverse((o) => { if (wanted.has(o)) ordered.push(pairs.get(o)); });
  return ordered;
}

const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();

function worldQuat(o, out) {
  o.matrixWorld.decompose(_p, out, _s);
  return out;
}

/**
 * Core baker. `frameFn(frameIndex, time, pair, deltaOut)` fills the world-space delta
 * rotation for one bone; `hipsFn(frameIndex, time)` returns the vertical hips offset in metres.
 */
function bake({ targetRoot, pairs, name, duration, fps, frameFn, hipsFn, beforeFrame }) {
  const frames = Math.max(2, Math.round(duration * fps) + 1);
  const times = new Float32Array(frames);

  targetRoot.updateMatrixWorld(true);
  const rest = new Map();
  for (const pr of pairs) {
    rest.set(pr.target, {
      lq: pr.target.quaternion.clone(),
      lp: pr.target.position.clone(),
      wq: worldQuat(pr.target, new THREE.Quaternion()),
      wp: new THREE.Vector3().setFromMatrixPosition(pr.target.matrixWorld),
    });
  }
  // snapshot rest locals of every node so we can reset between frames
  const allNodes = [];
  targetRoot.traverse((o) => { if (o.isBone) allNodes.push([o, o.position.clone(), o.quaternion.clone()]); });

  const qTracks = new Map(pairs.map((pr) => [pr.target, new Float32Array(frames * 4)]));
  const hipsPair = pairs.find((p) => p.key === 'Hips');
  const hipsPos = new Float32Array(frames * 3);

  const delta = new THREE.Quaternion();
  const wt = new THREE.Quaternion();
  const pw = new THREE.Quaternion();
  const loc = new THREE.Quaternion();
  const prev = new Map();

  for (let f = 0; f < frames; f++) {
    const t = Math.min(duration, f / fps);
    times[f] = t;
    for (const [o, p, q] of allNodes) { o.position.copy(p); o.quaternion.copy(q); }
    targetRoot.updateMatrixWorld(true);
    if (beforeFrame) beforeFrame(f, t);

    for (const pr of pairs) {
      const r = rest.get(pr.target);
      frameFn(f, t, pr, delta);
      wt.copy(delta).multiply(r.wq);
      worldQuat(pr.target.parent, pw);
      loc.copy(pw).invert().multiply(wt).normalize();
      const last = prev.get(pr.target);
      if (last && last.dot(loc) < 0) { loc.x = -loc.x; loc.y = -loc.y; loc.z = -loc.z; loc.w = -loc.w; }
      prev.set(pr.target, (last || new THREE.Quaternion()).copy(loc));
      pr.target.quaternion.copy(loc);
      pr.target.updateMatrixWorld(true);
      loc.toArray(qTracks.get(pr.target), f * 4);
    }

    if (hipsPair && hipsFn) {
      const r = rest.get(hipsPair.target);
      const dy = hipsFn(f, t);
      _p.set(r.wp.x, r.wp.y + dy, r.wp.z);
      hipsPair.target.parent.updateWorldMatrix(true, false);
      hipsPair.target.parent.worldToLocal(_p);
      _p.toArray(hipsPos, f * 3);
    }
  }

  // leave the target in its rest pose
  for (const [o, p, q] of allNodes) { o.position.copy(p); o.quaternion.copy(q); }
  targetRoot.updateMatrixWorld(true);

  const tracks = [];
  for (const pr of pairs) {
    tracks.push(new THREE.QuaternionKeyframeTrack(`${pr.target.name}.quaternion`, times, qTracks.get(pr.target)));
  }
  if (hipsPair && hipsFn) {
    tracks.push(new THREE.VectorKeyframeTrack(`${hipsPair.target.name}.position`, times, hipsPos));
  }
  return new THREE.AnimationClip(name, duration, tracks);
}

/**
 * Retarget a Mixamo clip (from FBXLoader) onto the character.
 * Root motion is removed (the game moves the character); only the vertical hips
 * offset is kept, scaled to the character's proportions.
 */
export function retargetMixamo({ targetRoot, sourceRoot, clip, name, fps = 30, keepHipsY = true, removeJumpLift = false, source }) {
  const pairs = buildPairs(targetRoot, sourceRoot, source);

  sourceRoot.updateMatrixWorld(true);
  const srcRestQ = new Map();
  for (const pr of pairs) srcRestQ.set(pr.source, worldQuat(pr.source, new THREE.Quaternion()));
  const hips = pairs.find((p) => p.key === 'Hips');
  const srcRestHipsY = new THREE.Vector3().setFromMatrixPosition(hips.source.matrixWorld).y;
  const srcRestHipsPos = new THREE.Vector3().setFromMatrixPosition(hips.source.matrixWorld);
  targetRoot.updateMatrixWorld(true);
  const tgtHipsY = new THREE.Vector3().setFromMatrixPosition(hips.target.matrixWorld).y;
  const scale = tgtHipsY / srcRestHipsY;

  // The two rigs don't rest in exactly the same pose (e.g. arm angles). For every bone, find the rotation that
  // turns the target's rest direction (towards its child bone) onto the source's, so motion transfers correctly.
  const byKey = new Map(pairs.map((p) => [p.key, p]));
  const dirTo = (a, b) => new THREE.Vector3().setFromMatrixPosition(b.matrixWorld).sub(new THREE.Vector3().setFromMatrixPosition(a.matrixWorld)).normalize();
  const restFix = new Map();
  const childOf = { ...CHILD, ...(source?.child || {}) };
  const dirMode = !!source?.directional;
  const childPair = new Map(), restDir = new Map();
  for (const pr of pairs) {
    const c = byKey.get(childOf[pr.key]);
    const q = new THREE.Quaternion();
    if (c) q.setFromUnitVectors(dirTo(pr.target, c.target), dirTo(pr.source, c.source));
    restFix.set(pr.target, q);
    // directional mode (rigs with a very different rest pose): match the world direction of each bone instead of its rotation
    if (c && pr.key !== 'Hips') { childPair.set(pr.target, c); restDir.set(pr.target, dirTo(pr.target, c.target)); }
  }
  const dSrc = new THREE.Vector3(), pS = new THREE.Vector3();

  const mixer = new THREE.AnimationMixer(sourceRoot);
  const action = mixer.clipAction(clip);
  action.play();

  const srcQ = new THREE.Quaternion();
  const inv = new THREE.Quaternion();
  const hipsNow = new THREE.Vector3();
  const stats = { hipsTravel: new THREE.Vector3(), srcRestHipsY, tgtHipsY, scale };
  let firstHips = null;

  const feet = ['LeftFoot', 'RightFoot'].map((k) => pairs.find((p) => p.key === k).target);
  const footY = () => Math.min(...feet.map((b) => _p.setFromMatrixPosition(b.matrixWorld).y));
  const rawDy = () => (hipsNow.y - srcRestHipsPos.y) * scale;

  let pass = 1;
  let footActual = [];
  let lift = [];
  const run = () => bake({
    targetRoot, pairs, name, duration: clip.duration, fps,
    beforeFrame: (f, t) => {
      mixer.setTime(t);
      sourceRoot.updateMatrixWorld(true);
      hipsNow.setFromMatrixPosition(hips.source.matrixWorld);
      if (!firstHips) firstHips = hipsNow.clone();
      stats.hipsTravel.copy(hipsNow).sub(firstHips);
    },
    frameFn: (f, t, pr, delta) => {
      const cp = dirMode && childPair.get(pr.target);
      if (cp) {
        dSrc.setFromMatrixPosition(cp.source.matrixWorld).sub(pS.setFromMatrixPosition(pr.source.matrixWorld)).normalize();
        delta.setFromUnitVectors(restDir.get(pr.target), dSrc);
        return;
      }
      worldQuat(pr.source, srcQ);
      inv.copy(srcRestQ.get(pr.source)).invert();
      delta.copy(srcQ).multiply(inv).multiply(restFix.get(pr.target));
    },
    hipsFn: !keepHipsY ? null : (f) => {
      const dy = rawDy();
      if (!removeJumpLift) return dy;
      if (pass === 1) { footActual[f] = footY() + dy; return dy; }
      return dy - lift[f];
    },
  });

  let out;
  if (removeJumpLift) {
    // Pass 1: find takeoff / landing from the lowest foot's height. Pass 2: remove the clip's own
    // vertical rise between them, because the game's physics provides the real jump height.
    run();
    pass = 2;
    const n = footActual.length;
    let peak = 0;
    for (let f = 1; f < n; f++) if (footActual[f] > footActual[peak]) peak = f;
    let take = 0, land = peak;
    for (let f = 0; f <= peak; f++) if (footActual[f] < footActual[take] || f === 0) take = f;
    for (let f = peak; f < n; f++) if (footActual[f] < footActual[land] || f === peak) land = f;
    for (let f = 0; f < n; f++) {
      const base = f <= take ? footActual[take]
        : f >= land ? footActual[land]
        : footActual[take] + (footActual[land] - footActual[take]) * ((f - take) / (land - take));
      lift[f] = Math.max(0, footActual[f] - base);
    }
    stats.takeoff = take / fps;
    stats.landing = land / fps;
    firstHips = null;
    out = run();
  } else {
    out = run();
  }
  // natural ground speed of the source motion (m/s); these clips are in-place so this is usually 0
  stats.naturalSpeed = Math.hypot(stats.hipsTravel.x, stats.hipsTravel.z) * scale / clip.duration;
  out.userData = stats;
  return out;
}

/**
 * Procedural "standing" pose, since only Running and Running Jump were provided.
 * Arms are lowered from the T-pose, with a gentle breathing motion.
 * Only the bones listed below are driven; everything else (hands, fingers) just follows its parent.
 */
export function makeIdleClip(targetRoot, { duration = 3, fps = 30 } = {}) {
  const DRIVEN = new Set(['Hips', 'LeftShoulder', 'RightShoulder', 'LeftArm', 'RightArm', 'LeftForeArm', 'RightForeArm', 'Spine2']);
  const all = buildPairs(targetRoot, null);
  const pairs = all.filter((p) => DRIVEN.has(p.key));
  const X = new THREE.Vector3(1, 0, 0);
  targetRoot.updateMatrixWorld(true);
  const pos = (key) => new THREE.Vector3().setFromMatrixPosition(all.find((p) => p.key === key).target.matrixWorld);

  // Work out, from the actual bone directions, how to swing each arm so it hangs down at the side.
  const arm = {};
  for (const [S, sign] of [['Left', 1], ['Right', -1]]) {
    const restUpper = pos(`${S}ForeArm`).sub(pos(`${S}Arm`)).normalize();
    const restFore = pos(`${S}Hand`).sub(pos(`${S}ForeArm`)).normalize();
    const hangUpper = new THREE.Vector3(sign * 0.12, -1, -0.02).normalize();      // slightly away from the body
    const qUpper = new THREE.Quaternion().setFromUnitVectors(restUpper, hangUpper);
    // forearm: follows the upper arm, then bends a little forward at the elbow
    const hangFore = new THREE.Vector3(sign * 0.08, -1, 0.3).normalize();
    const qFore = new THREE.Quaternion().setFromUnitVectors(restFore, hangFore);
    arm[`${S}Arm`] = qUpper;
    arm[`${S}ForeArm`] = qFore;
  }
  const qShL = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), -0.06);
  const qShR = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), 0.06);
  const w = (2 * Math.PI) / duration;

  return bake({
    targetRoot, pairs, name: 'idle', duration, fps,
    frameFn: (f, t, pr, delta) => {
      delta.identity();
      switch (pr.key) {
        case 'LeftShoulder': delta.copy(qShL); break;
        case 'RightShoulder': delta.copy(qShR); break;
        case 'LeftArm': case 'RightArm': case 'LeftForeArm': case 'RightForeArm': delta.copy(arm[pr.key]); break;
        case 'Spine2': delta.setFromAxisAngle(X, Math.sin(t * w) * 0.015); break;
        default: break;
      }
    },
    hipsFn: (f, t) => Math.sin(t * w) * 0.004,
  });
}
