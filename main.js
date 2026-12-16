import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { FBXLoader } from 'three/addons/loaders/FBXLoader.js';
import { createWorld } from './world.js';
import { retargetMixamo, makeIdleClip, fixRigHierarchy, UE_SOURCE, BILLY_SOURCE } from './retarget.js';
import { Player, CONFIG } from './player.js';
import { GLTFSpecGlossPlugin } from './specGloss.js';
import { Net } from './net.js';
import { RemotePlayer } from './actors.js';
import { resolveServerUrl, isTouch } from './config.js';
import { setupTouch } from './touch.js';
import { cleanName, STATE, SPRAY, GAME, EMOTES, GIANT_SCALE, CHESS, squareAt } from './shared.js';
import { ChessSet } from './chess.js';
import { SprayFX } from './spray.js';

const $ = (id) => document.getElementById(id);
const CHARACTER_HEIGHT = 1.8; // metres; the player GLB is scaled to this

const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(devicePixelRatio, isTouch ? 1.5 : 2));
renderer.setSize(innerWidth, innerHeight);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
document.body.prepend(renderer.domElement);

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(60, innerWidth / innerHeight, 0.1, 1500);
const world = createWorld(renderer, scene);
if (isTouch) world.sun.shadow.mapSize.set(1024, 1024); // lighter on phones
document.body.classList.toggle('touch', isTouch);

addEventListener('resize', () => {
  renderer.setSize(innerWidth, innerHeight);
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
});

function setProgress(f, text) {
  $('bar').firstElementChild.style.width = `${Math.round(f * 100)}%`;
  if (text) $('msg').textContent = text;
}
const load = (loader, url, label) =>
  new Promise((res, rej) => loader.load(url, res, undefined, (e) => rej(new Error(`${label}: ${e?.message || e}`))));

function toast(text, ms = 4000) {
  const t = $('toast');
  t.textContent = text;
  t.classList.add('show');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => t.classList.remove('show'), ms);
}

async function init() {
  // ---------------- assets ----------------
  setProgress(0.05, 'Loading character…');
  const gltfLoader = new GLTFLoader();
  gltfLoader.register((parser) => new GLTFSpecGlossPlugin(parser));
  const gltf = await load(gltfLoader, './character.glb', 'character.glb');
  setProgress(0.4, 'Loading animations…');
  const fbx = new FBXLoader();
  const [runFbx, jumpFbx, danceGltf, billyGltf] = await Promise.all([
    load(fbx, './running.fbx', 'running.fbx'),
    load(fbx, './running_jump.fbx', 'running_jump.fbx'),
    load(new GLTFLoader(), './dance.glb', 'dance.glb'), // emote animations only
    load(new GLTFLoader(), './billy.glb', 'billy.glb'),
  ]);
  setProgress(0.8, 'Preparing characters…');
  await new Promise((r) => setTimeout(r, 30));

  // ---------------- local player ----------------
  const root = new THREE.Group();
  const model = gltf.scene;
  const SKIN = new Set(['MaleArms', 'MaleLegs', 'MaleFace', 'SkinShader', 'MaleGenitals']);
  model.traverse((o) => {
    if (!o.isMesh) return;
    if ([].concat(o.material).some((m) => m.name === 'MaleGenitals') || /genital/i.test(o.name)) { o.visible = false; return; } // kept off (family friendly)
    o.castShadow = true;
    o.frustumCulled = false;
    for (const m of [].concat(o.material)) {
      // The Blender skin shader didn't survive export, so the skin materials are plain white: give them a skin tone.
      if (m.name === 'MaleGenitals') m.visible = false; // that part of the body stays hidden
      if (SKIN.has(m.name) && !m.map) { m.color.set('#c58f78'); m.roughness = 0.62; }
      if (m.name === 'MaleWhiteHair' || m.name === 'Eyelashes') { m.alphaTest = 0.4; m.transparent = false; }
    }
  });
  fixRigHierarchy(model);
  scene.add(root);
  const holder = new THREE.Group();
  holder.add(model);
  root.add(holder);
  model.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(model, true);
  const size = box.getSize(new THREE.Vector3());
  const k = CHARACTER_HEIGHT / size.y;
  model.position.y = -box.min.y;
  holder.scale.setScalar(k);
  model.position.x = -(box.min.x + box.max.x) / 2;
  model.position.z = -(box.min.z + box.max.z) / 2;
  root.updateMatrixWorld(true);

  const run = retargetMixamo({ targetRoot: model, sourceRoot: runFbx, clip: runFbx.animations[0], name: 'run' });
  const jump = retargetMixamo({ targetRoot: model, sourceRoot: jumpFbx, clip: jumpFbx.animations[0], name: 'jump', removeJumpLift: true });
  const idle = makeIdleClip(model);
  // the dance emote comes from another rig (Unreal-style skeleton); only its animation is used
  const dance = retargetMixamo({ targetRoot: model, sourceRoot: danceGltf.scene, clip: danceGltf.animations[0], name: 'dance', source: UE_SOURCE });
  const billy = retargetMixamo({ targetRoot: model, sourceRoot: billyGltf.scene, clip: billyGltf.animations[0], name: 'billy', source: BILLY_SOURCE });
  // emote wheel slots (index = EMOTES order): two dances from the emote files + the run / jump clips played in place
  const jog = run.clone(); jog.name = 'jog';
  const flip = jump.clone(); flip.name = 'flip'; flip.userData = {};
  const clips = { idle, run, jump, emotes: [dance, billy, jog, flip] };
  const player = new Player({ root, model, clips, camera, dom: renderer.domElement });
  root.visible = false; // hidden until you press Play
  if (isTouch) { setupTouch(player); $('keys').textContent = 'Left stick move · drag the screen to look · JUMP + SPRAY'; }

  const fx = new SprayFX(scene);
  const chess = new ChessSet(scene);
  let chessSel = -1;

  // ---------------- networking ----------------
  const net = new Net(resolveServerUrl());
  const actors = new Map();   // 'p<id>' / 'b<id>' -> actor
  const labels = new Map();   // same keys -> DOM element
  let mode = 'menu';
  let ready = true;

  const makeLabel = (key, text, isBot) => {
    const d = document.createElement('div');
    d.className = 'tag' + (isBot ? ' bot' : '');
    d.textContent = text;
    $('tags').appendChild(d);
    labels.set(key, d);
  };
  // kill effect: a translucent ghost breakdances where somebody died for 2 s, with "fucked" above it
  const deathFx = [];
  const spawnDeath = (x, y, z, yaw, scale = 1) => {
    const g = new RemotePlayer({ model, scale: k, clips });
    g.body.traverse((o) => {
      if (!o.isMesh) return;
      const f = (m) => { const c = m.clone(); c.transparent = true; c.opacity = 0.55; c.depthWrite = false; if (c.emissive) { c.emissive.set(0x3377ff); c.emissiveIntensity = 0.6; } return c; };
      o.material = Array.isArray(o.material) ? o.material.map(f) : f(o.material);
    });
    g.setTarget(x, y, z, yaw, STATE.DANCE + 0);
    g.group.scale.setScalar(scale);
    g.height = 1.8;
    scene.add(g.group);
    const el = document.createElement('div');
    el.className = 'tag dead';
    el.textContent = 'fucked';
    $('tags').appendChild(el);
    deathFx.push({ g, el, t: 2, scale });
  };
  const removeActor = (key) => {
    actors.get(key)?.dispose();
    actors.delete(key);
    labels.get(key)?.remove();
    labels.delete(key);
  };

  // ---------------- round state (from the server / solo game) ----------------
  const me = { alive: true, hp: GAME.maxHp, heal: 0, used: false };
  let phase = 'wait', roundNo = 0, timerLeft = 0, winnerName = '', zoneR = GAME.zone.r0, aliveCount = 0, onlineCount = 0;
  let snapPlayers = [];
  let specId = null;
  let roundBannerT = 0;
  const spectating = () => mode === 'playing' && !me.alive;

  function flashHit() {
    const f = $('flash');
    f.classList.add('on');
    setTimeout(() => f.classList.remove('on'), 70);
  }

  function setSpectating(on) {
    document.body.classList.toggle('spectating', on);
    root.visible = !on && mode === 'playing';
    if (on) {
      player.keys.clear(); player.touchMove = null; player.touchJump = false; player.setEmote(-1);
      player.manageCamera = false;
      pickSpec(0);
    } else if (!transition) player.manageCamera = true;
    specSig = '';
  }

  /** choose who to watch: dir 0 = keep if still alive, +1 / -1 = next / previous */
  function pickSpec(dir) {
    const list = snapPlayers.filter((p) => p.alive && p.id !== net.selfId);
    if (!list.length) { specId = null; return; }
    let i = list.findIndex((p) => p.id === specId);
    if (dir === 0) { if (i < 0) i = 0; }
    else i = (i < 0 ? 0 : i + dir + list.length) % list.length;
    specId = list[i].id;
  }

  let specSig = '';
  function refreshSpec() {
    const list = snapPlayers.filter((p) => p.alive && p.id !== net.selfId);
    if (specId === null || !list.some((p) => p.id === specId)) pickSpec(0);
    const sig = phase + '|' + specId + '|' + list.map((p) => p.id + p.name).join(',');
    if (sig === specSig) return;
    specSig = sig;
    const cur = list.find((p) => p.id === specId);
    const box = $('spec');
    box.querySelector('.title').textContent = cur ? `Spectating ${cur.name}` : list.length ? 'Pick a player to watch' : 'Nobody to watch right now';
    const row = box.querySelector('.row');
    row.textContent = '';
    const mk = (text, cls, fn) => { const b = document.createElement('button'); b.textContent = text; b.className = cls; b.addEventListener('click', fn); row.appendChild(b); };
    if (list.length > 1) mk('◀', 'nav', () => { pickSpec(-1); specSig = ''; refreshSpec(); });
    for (const p of list) mk(p.name, p.id === specId ? 'sel' : '', () => { specId = p.id; specSig = ''; refreshSpec(); });
    if (list.length > 1) mk('▶', 'nav', () => { pickSpec(1); specSig = ''; refreshSpec(); });
    mk('Menu', 'leave', () => leaveToMenu());
  }

  function updateHud() {
    const hp = Math.max(0, Math.round(me.hp));
    const bar = $('hpbar').firstElementChild;
    bar.style.width = `${hp}%`;
    bar.style.background = hp > 50 ? '#4cd964' : hp > 25 ? '#ffcc00' : '#ff453a';
    $('hptext').textContent = `${hp} HP · ⚔ ${me.kills || 0} · 🔥 ${me.streak || 0} · 🏆 ${me.wins || 0}`;
    const hp0 = $('heal-prog');
    hp0.style.visibility = me.heal > 0 ? 'visible' : 'hidden';
    hp0.firstElementChild.style.width = `${Math.round((1 - me.heal / GAME.healTime) * 100)}%`;
    const hb = $('healbtn');
    const can = phase === 'play' && me.alive && !me.used && me.heal <= 0 && me.hp < GAME.maxHp;
    hb.classList.toggle('cool', !can);
    const label = me.used ? 'USED' : me.heal > 0 ? 'HEALING' : 'HEAL <small>(H)</small>';
    if (hb.dataset.l !== label) { hb.dataset.l = label; hb.innerHTML = label; }

    let info = '', title = '', sub = '';
    if (phase === 'wait') { info = `Lobby · ${onlineCount} player${onlineCount === 1 ? '' : 's'}`; title = 'Waiting for players…'; sub = net.online ? 'A round starts when 2 players are in' : ''; }
    else if (phase === 'count') { info = `Lobby · ${onlineCount} players`; title = `Round starts in ${Math.ceil(timerLeft)}`; }
    else if (phase === 'play') {
      info = `Round ${roundNo} · ${aliveCount} alive · zone ${Math.round(zoneR)} m`;
      if (roundBannerT > 0) title = `Round ${roundNo}`, sub = 'Last one standing wins!';
      else if (spectating()) title = '', sub = '';
    } else if (phase === 'end') {
      info = `Round ${roundNo} over`;
      title = winnerName ? `${winnerName} wins!` : 'Round over';
      sub = `Next round in ${Math.ceil(timerLeft)}`;
    }
    $('roundinfo').textContent = info;
    const bn = $('banner');
    bn.classList.toggle('on', !!title);
    if (title) bn.innerHTML = `${title}${sub ? `<small>${sub}</small>` : ''}`;
    if (spectating() && phase === 'play' && !title) { bn.classList.add('on'); bn.innerHTML = '<small>You are out — watching the rest of the round</small>'; }
    const out = mode === 'playing' && me.alive && phase === 'play' && Math.hypot(root.position.x, root.position.z) > zoneR;
    $('flash').classList.toggle('zone', out);
  }

  net.onSnap = (snap) => {
    if (!ready) return;
    const prevPhase = phase, prevRound = roundNo;
    phase = snap.phase; roundNo = snap.round; timerLeft = snap.timer; winnerName = snap.winner; zoneR = snap.zone; onlineCount = snap.count;
    world.setZone(zoneR);
    snapPlayers = snap.players;
    aliveCount = snap.players.filter((p) => p.alive).length;
    if (phase === 'play' && roundNo !== prevRound) roundBannerT = 2.5;

    const seen = new Set();
    for (const p of snap.players) {
      if (p.id === net.selfId) {
        if (mode === 'playing') {
          if (p.hp < me.hp - 0.5 && me.alive) flashHit();
          const was = me.alive;
          Object.assign(me, { hp: p.hp, heal: p.heal, used: p.used, alive: p.alive, kills: p.kills, streak: p.streak, wins: p.wins, giant: p.giant, range: p.range, admin: p.admin });
          applySelfFlags();
          if (was && !me.alive) spawnDeath(root.position.x, root.position.y, root.position.z, player.facing, p.giant ? GIANT_SCALE : 1);
          if (was !== me.alive) setSpectating(!me.alive);
        }
        continue;
      }
      const key = 'p' + p.id;
      seen.add(key);
      let a = actors.get(key);
      if (!a) {
        a = new RemotePlayer({ model, scale: k, clips });
        scene.add(a.group);
        actors.set(key, a);
        makeLabel(key, p.name, false);
      }
      if (a.alive === true && !p.alive && !a.first) spawnDeath(a.group.position.x, a.group.position.y, a.group.position.z, a.yaw, a.gscale || 1);
      a.alive = p.alive; a.hp = p.hp; a.pname = p.name; a.kills = p.kills; a.streak = p.streak;
      const gs = p.giant ? GIANT_SCALE : 1;
      a.group.scale.setScalar(gs); a.gscale = gs;
      a.group.visible = p.alive;
      a.setTarget(p.x, p.y, p.z, p.r, p.s);
    }
    for (const key of [...actors.keys()]) if (!seen.has(key)) removeActor(key);
    // the round winner celebrates
    if (mode === 'playing' && phase === 'end' && prevPhase !== 'end' && me.alive) player.setEmote(0);
    drawLeaderboard(snap.players);
    if (spectating()) refreshSpec();
    updateCount(snap.count);
    if (mode === 'playing') updateHud();
  };
  net.onEvent = (e) => {
    if (e.t === 'spawn' && mode === 'playing') { player.spawn(e.x, e.z); }
    else if (e.t === 'board') chess.setBoard(e.b);
  };

  // ---------------- own flags (admin panel), leaderboard ----------------
  function applySelfFlags() {
    document.body.classList.toggle('isadmin', !!me.admin);
    const g = me.giant ? GIANT_SCALE : 1;
    if (player.scaleMul !== g) player.setScale(g);
    if (me.admin) { $('adm-giant').checked = !!me.giant; $('adm-range').checked = !!me.range; }
  }
  $('adm-giant').addEventListener('change', (e) => net.sendAdmin({ giant: e.target.checked }));
  $('adm-range').addEventListener('change', (e) => net.sendAdmin({ range: e.target.checked }));
  $('adm-reset').addEventListener('click', () => net.sendAdmin({ resetBoard: true }));
  $('admin').firstElementChild.addEventListener('click', () => $('admin').classList.toggle('min'));

  let lbSig = '';
  function drawLeaderboard(list) {
    const rows = [...list].sort((a, b) => b.wins - a.wins || b.kills - a.kills || a.name.localeCompare(b.name));
    const top = rows.slice(0, 8);
    const mine = rows.find((p) => p.id === net.selfId);
    if (mine && !top.includes(mine)) top.push(mine);
    const sig = top.map((p) => `${p.id}|${p.name}|${p.wins}|${p.kills}`).join(';') + net.selfId;
    if (sig === lbSig) return;
    lbSig = sig;
    const box = $('leaderboard');
    box.textContent = '';
    const h = document.createElement('h4');
    h.innerHTML = '<span>LEADERBOARD</span><span>WINS</span>';
    box.appendChild(h);
    for (const p of top) {
      const r = document.createElement('div');
      r.className = 'row' + (p.id === net.selfId ? ' me' : '');
      const a = document.createElement('span'), b = document.createElement('span');
      a.textContent = `${rows.indexOf(p) + 1}. ${p.name}`;
      b.textContent = p.wins;
      r.append(a, b);
      box.appendChild(r);
    }
  }

  let status = 'connecting';
  let lastCount = 0;
  function updateCount(n) {
    if (n !== undefined) lastCount = n;
    const txt = net.online ? `Online · ${lastCount} player${lastCount === 1 ? '' : 's'}` : 'Solo mode (no server)';
    $('online').textContent = txt;
    const dot = net.online ? 'on' : status === 'connecting' ? 'wait' : 'off';
    $('status').className = dot;
    $('status').textContent =
      status === 'connecting' ? 'Connecting to server…'
      : net.online ? `Server online · ${lastCount} playing`
      : status === 'full' ? 'Server is full · playing solo'
      : 'No server reachable · you can still play solo with the bot';
  }
  net.onStatus = (s) => {
    status = s;
    if (s === 'lost') toast('Connection lost, continuing in solo mode');
    if (s === 'full') toast('Server is full, playing solo');
    if (s !== 'online') for (const key of [...actors.keys()]) if (key.startsWith('p')) removeActor(key);
    updateCount();
  };
  net.onFx = (m) => { const h = m.h || 1; fx.emit(m.x + m.dx * 0.4 * h, m.y + 1.25 * h, m.z + m.dz * 0.4 * h, m.dx, m.dz, m.rg || SPRAY.range, h); }; // other players' sprays
  net.connect().then(() => updateCount());
  updateCount();

  // ---------------- menu / play ----------------
  try { $('name').value = localStorage.getItem('runner-name') || ''; } catch { /* storage blocked */ }
  const menuPos = new THREE.Vector3(), menuTarget = new THREE.Vector3();
  const menuPose = (t) => {
    const a = t * 0.06;
    const cx = Math.sin(a) * 10, cz = Math.cos(a) * 10;
    menuPos.set(cx, 26, cz + 0.001);
    menuTarget.set(cx, 0, cz - 1.5); // looking (almost) straight down
  };
  let menuT = 0;
  let transition = null;

  async function onPlay() {
    if (mode !== 'menu') return;
    $('play').disabled = true;
    await Promise.race([net.connecting, new Promise((r) => setTimeout(r, 4000))]);
    const name = cleanName($('name').value) || `Player${Math.floor(100 + Math.random() * 900)}`;
    try { localStorage.setItem('runner-name', name); } catch { /* ignore */ }
    CONFIG.camDistance = 5.5;
    Object.assign(me, { alive: true, hp: GAME.maxHp, heal: 0, used: false });
    document.body.classList.remove('spectating');
    net.join(name);
    // spawn near the middle
    const bots = [];
    let sx = 0, sz = 0;
    for (let i = 0; i < 12; i++) {
      const a = Math.random() * Math.PI * 2, r = 4 + Math.random() * 6;
      sx = Math.sin(a) * r; sz = Math.cos(a) * r;
      if (bots.every((p) => Math.hypot(p.x - sx, p.z - sz) > 14)) break;
    }
    player.spawn(sx, sz);
    root.visible = true;
    mode = 'playing';
    transition = { t: 0, fromPos: camera.position.clone(), fromTarget: menuTarget.clone() };
    player.manageCamera = false;
    document.body.classList.add('playing');
    if (isTouch) goFullscreen();
    else renderer.domElement.requestPointerLock?.();
  }

  // ---------------- spray ----------------
  let sprayCool = 0;
  function trySpray() {
    if (mode !== 'playing' || !me.alive || sprayCool > 0 || transition) return;
    player.setEmote(-1);
    sprayCool = SPRAY.cooldown;
    // spray where the camera looks, and turn the character that way
    const dx = -Math.sin(player.yaw), dz = -Math.cos(player.yaw);
    player.facing = Math.atan2(dx, dz);
    root.rotation.y = player.facing;
    const p = root.position;
    const h = player.scaleMul;
    fx.emit(p.x + dx * 0.4 * h, p.y + 1.25 * h, p.z + dz * 0.4 * h, dx, dz, me.range ? 4000 : SPRAY.range, h); // from chest height
    net.sendSpray(dx, dz);
    $('spraybtn').classList.add('cool', 'hit');
    setTimeout(() => $('spraybtn').classList.remove('hit'), 120);
  }
  $('spraybtn').addEventListener('pointerdown', (e) => { e.preventDefault(); trySpray(); });
  function tryHeal() {
    if (mode !== 'playing' || !me.alive || me.used || me.heal > 0 || me.hp >= GAME.maxHp || phase !== 'play') return;
    net.sendHeal();
  }
  // ---- emote wheel ----
  const wheel = $('wheel');
  (() => {
    const ring = wheel.firstElementChild, n = EMOTES.length + 1, R = Math.min(150, Math.min(innerWidth, innerHeight) * 0.3);
    const slots = [...EMOTES.map((name, i) => ({ name, i })), { name: 'Stop', i: -1 }];
    slots.forEach((sl, j) => {
      const a = (j / n) * Math.PI * 2 - Math.PI / 2;
      const b = document.createElement('button');
      b.textContent = sl.name;
      if (sl.i < 0) b.className = 'stop';
      b.style.left = `${Math.cos(a) * R}px`; b.style.top = `${Math.sin(a) * R}px`;
      b.addEventListener('pointerdown', (e) => { e.preventDefault(); e.stopPropagation(); player.setEmote(sl.i); wheel.classList.remove('on'); });
      ring.appendChild(b);
    });
    wheel.addEventListener('pointerdown', (e) => { if (e.target === wheel) wheel.classList.remove('on'); });
  })();
  function tryDance() { // opens / closes the emote wheel
    if (mode !== 'playing' || !me.alive || transition) return;
    wheel.classList.toggle('on');
    if (wheel.classList.contains('on')) { document.exitPointerLock?.(); player.keys.clear(); }
  }

  // ---- chess: walk next to a piece, press E to pick it, walk onto a square, press E to put it there ----
  function tryChess() {
    if (mode !== 'playing' || !me.alive || transition) return;
    const p = root.position, here = squareAt(p.x, p.z), reach = CHESS.sq * 0.7 * player.scaleMul;
    if (here < 0) { toast('Walk onto the chess board first (it is in the middle of the arena)', 2500); return; }
    if (chessSel < 0) {
      const near = chess.nearest(p.x, p.z, reach);
      if (near < 0) { toast('No piece close enough. Walk up to one and press E', 2500); return; }
      chessSel = near; chess.select(near);
      toast('Piece picked. Walk onto a square and press E to move it', 3500);
    } else {
      if (here !== chessSel) net.sendMove(chessSel, here);
      chessSel = -1; chess.select(-1);
    }
  }
  $('chessbtn').addEventListener('pointerdown', (e) => { e.preventDefault(); tryChess(); });
  $('healbtn').addEventListener('pointerdown', (e) => { e.preventDefault(); tryHeal(); });
  $('dancebtn').addEventListener('pointerdown', (e) => { e.preventDefault(); tryDance(); });

  // ---- never stuck: teleport back to the arena ----
  function unstuck() {
    if (mode !== 'playing' || !me.alive) return;
    const a = Math.random() * Math.PI * 2;
    player.spawn(Math.sin(a) * 22, Math.cos(a) * 22);
    player.setScale(me.giant ? GIANT_SCALE : 1);
  }
  $('respawn').addEventListener('click', unstuck);

  // ---- real fullscreen (iPad / Android; iPhone Safari only allows it as a home screen app) ----
  const fsEl = document.documentElement;
  const canFs = !!(fsEl.requestFullscreen || fsEl.webkitRequestFullscreen);
  if (canFs) document.body.classList.add('canfs');
  async function goFullscreen() {
    try {
      if (!document.fullscreenElement && !document.webkitFullscreenElement) await (fsEl.requestFullscreen || fsEl.webkitRequestFullscreen).call(fsEl, { navigationUI: 'hide' });
      try { await screen.orientation?.lock?.('landscape'); } catch { /* not supported */ }
    } catch { /* refused */ }
  }
  $('fsbtn').addEventListener('click', goFullscreen);
  const fitScreen = () => {
    const w = window.visualViewport?.width || innerWidth, h = window.visualViewport?.height || innerHeight;
    renderer.setSize(w, h);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    window.scrollTo(0, 0);
  };
  window.visualViewport?.addEventListener('resize', fitScreen);
  addEventListener('orientationchange', () => setTimeout(fitScreen, 250));
  document.addEventListener('fullscreenchange', () => setTimeout(fitScreen, 100));
  document.addEventListener('visibilitychange', () => { if (document.hidden) { player.keys.clear(); player.touchMove = null; player.touchJump = false; } else fitScreen(); });
  addEventListener('scroll', () => window.scrollTo(0, 0));

  addEventListener('keydown', (e) => {
    if (e.repeat || e.target instanceof HTMLInputElement) return;
    if (e.code === 'KeyF') trySpray();
    else if (e.code === 'KeyH') tryHeal();
    else if (e.code === 'KeyG') tryDance();
    else if (e.code === 'KeyE') tryChess();
    else if (e.code === 'KeyR') unstuck();
    else if (e.code === 'Escape') wheel.classList.remove('on');
  });
  renderer.domElement.addEventListener('mousedown', (e) => { if (e.button === 0 && document.pointerLockElement === renderer.domElement) trySpray(); });

  /** back to the main menu (Menu button) */
  function leaveToMenu() {
    if (mode !== 'playing') return;
    mode = 'menu';
    net.leave();
    player.keys.clear();
    player.touchMove = null;
    player.touchJump = false;
    document.exitPointerLock?.();
    root.visible = false;
    document.body.classList.remove('playing', 'spectating', 'onboard');
    wheel.classList.remove('on');
    $('banner').classList.remove('on');
    $('flash').classList.remove('zone');
    player.cameraPose(tmpPos, tmpTarget, spectating() ? tmpTarget : undefined);
    transition = { t: 0, fromPos: camera.position.clone(), fromTarget: tmpTarget.clone() };
    $('play').disabled = false;
  }
  $('menubtn').addEventListener('click', leaveToMenu);
  $('play').addEventListener('click', onPlay);
  $('name').addEventListener('keydown', (e) => { if (e.key === 'Enter') onPlay(); });

  // ---------------- debug / test hook ----------------
  window.__game = { deathFx, spawnDeath, chess, tryChess, unstuck, THREE, scene, camera, renderer, root, model, player, clips, net, actors, world, onPlay, leaveToMenu, trySpray, me, fx,
    get mode() { return mode; } };

  setProgress(1, 'Ready');
  $('loading').classList.add('done');
  $('play').disabled = false;
  setTimeout(() => ($('loading').style.display = 'none'), 600);

  // ---------------- main loop ----------------
  const tmpPos = new THREE.Vector3(), tmpTarget = new THREE.Vector3(), look = new THREE.Vector3(), v = new THREE.Vector3();
  const ease = (x) => x * x * (3 - 2 * x);
  let frames = 0, acc = 0;
  const timer = new THREE.Timer();
  renderer.setAnimationLoop(() => {
    timer.update();
    const dt = timer.getDelta();

    if (mode === 'playing') {
      if (roundBannerT > 0) roundBannerT -= dt;
      if (sprayCool > 0) { sprayCool -= dt; if (sprayCool <= 0) $('spraybtn').classList.remove('cool'); }
      if (me.alive) player.update(dt);
      if (me.alive) net.sendState({ x: root.position.x, y: root.position.y, z: root.position.z, r: player.facing, s: player.netState });
    }
    net.tick(dt);
    for (const a of actors.values()) a.update(Math.min(dt, 0.1));
    for (let i = deathFx.length - 1; i >= 0; i--) {
      const d = deathFx[i];
      d.t -= dt;
      if (d.t <= 0 || mode !== 'playing') { d.g.dispose(); d.el.remove(); deathFx.splice(i, 1); continue; }
      d.g.update(Math.min(dt, 0.1));
      v.copy(d.g.group.position); v.y += (d.g.height + 0.25) * d.scale;
      const dist = v.distanceTo(camera.position);
      v.project(camera);
      if (v.z > 1 || dist > 90) { d.el.style.display = 'none'; continue; }
      d.el.style.display = 'block';
      d.el.style.transform = `translate(-50%, -100%) translate(${((v.x + 1) / 2) * innerWidth}px, ${((1 - v.y) / 2) * innerHeight}px)`;
    }
    fx.update(Math.min(dt, 0.1));
    chess.update(Math.min(dt, 0.1), root.position.x, root.position.z);
    if (mode === 'playing') document.body.classList.toggle('onboard', squareAt(root.position.x, root.position.z) >= 0);

    // camera
    if (mode === 'menu') {
      menuT += dt;
      menuPose(menuT);
      if (transition) { // glide back up to the menu view
        transition.t += dt / 1.2;
        const e = ease(Math.min(1, transition.t));
        camera.position.lerpVectors(transition.fromPos, menuPos, e);
        look.lerpVectors(transition.fromTarget, menuTarget, e);
        camera.lookAt(look);
        if (transition.t >= 1) transition = null;
      } else {
        camera.position.copy(menuPos);
        camera.lookAt(menuTarget);
      }
      world.follow(menuTarget);
    } else {
      if (transition) {
        transition.t += dt / 1.3;
        player.cameraPose(tmpPos, tmpTarget);
        const e = ease(Math.min(1, transition.t));
        camera.position.lerpVectors(transition.fromPos, tmpPos, e);
        look.lerpVectors(transition.fromTarget, tmpTarget, e);
        camera.lookAt(look);
        if (transition.t >= 1) { transition = null; player.manageCamera = true; }
      }
      if (spectating() && !transition) { // follow the player we are watching (or look over the arena)
        const t = actors.get('p' + specId);
        look.copy(t ? t.group.position : v.set(0, 0, 0));
        player.cameraPose(camera.position, tmpTarget, look);
        if (!t) camera.position.sub(tmpTarget).multiplyScalar(5).add(tmpTarget);
        camera.lookAt(tmpTarget);
      }
      world.follow(spectating() ? tmpTarget : root.position);
    }

    // name tags
    for (const [key, el] of labels) {
      const a = actors.get(key);
      if (!a || mode !== 'playing' || a.alive === false) { el.style.display = 'none'; continue; }
      if (key[0] === 'p') { const t = `${a.pname} · ${a.hp} HP${a.kills ? ` · ⚔ ${a.kills}` : ''}${a.streak ? ` · 🔥 ${a.streak}` : ''}`; if (el.textContent !== t) el.textContent = t; }
      if (key[0] === 'b') { const t = a.stunned ? 'Nawi · stunned' : 'Nawi'; if (el.textContent !== t) el.textContent = t; }
      v.copy(a.group.position); v.y += (a.height + 0.25) * (a.gscale || 1);
      const dist = v.distanceTo(camera.position);
      v.project(camera);
      if (v.z > 1 || dist > 70) { el.style.display = 'none'; continue; }
      el.style.display = 'block';
      el.style.transform = `translate(-50%, -100%) translate(${((v.x + 1) / 2) * innerWidth}px, ${((1 - v.y) / 2) * innerHeight}px)`;
    }

    renderer.render(scene, camera);
    acc += dt; frames++;
    if (acc > 0.5) { $('fps').textContent = `${Math.round(frames / acc)} fps`; acc = 0; frames = 0; }
  });
}

init().catch((e) => {
  console.error(e);
  $('msg').textContent = 'Failed to load';
  $('err').textContent = String(e.message || e);
});
