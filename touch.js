// On-screen controls for phones/tablets: a movement stick (left) and a jump button (right).
// Looking around = drag a finger anywhere else on the game view (handled in player.js).
export function setupTouch(player) {
  const stick = document.getElementById('stick');
  const knob = document.getElementById('knob');
  const jumpBtn = document.getElementById('jumpbtn');
  const R = 52; // px the knob can travel

  let id = null, cx = 0, cy = 0;
  const setKnob = (dx, dy) => { knob.style.transform = `translate(${dx}px, ${dy}px)`; };
  const apply = (x, y) => {
    let dx = x - cx, dy = y - cy;
    const d = Math.hypot(dx, dy);
    if (d > R) { dx = (dx / d) * R; dy = (dy / d) * R; }
    setKnob(dx, dy);
    player.touchMove = { x: dx / R, z: -dy / R };
  };
  const release = () => { id = null; setKnob(0, 0); player.touchMove = null; };

  stick.addEventListener('pointerdown', (e) => {
    if (id !== null) return;
    id = e.pointerId;
    const r = stick.getBoundingClientRect();
    cx = r.left + r.width / 2; cy = r.top + r.height / 2;
    try { stick.setPointerCapture(e.pointerId); } catch { /* ignore */ }
    apply(e.clientX, e.clientY);
    e.preventDefault();
  });
  stick.addEventListener('pointermove', (e) => { if (e.pointerId === id) apply(e.clientX, e.clientY); });
  stick.addEventListener('pointerup', (e) => { if (e.pointerId === id) release(); });
  stick.addEventListener('pointercancel', (e) => { if (e.pointerId === id) release(); });

  jumpBtn.addEventListener('pointerdown', (e) => { player.touchJump = true; jumpBtn.classList.add('down'); e.preventDefault(); });
  const up = () => { player.touchJump = false; jumpBtn.classList.remove('down'); };
  jumpBtn.addEventListener('pointerup', up);
  jumpBtn.addEventListener('pointercancel', up);
  jumpBtn.addEventListener('pointerleave', up);
  for (const el of [stick, jumpBtn]) el.addEventListener('contextmenu', (e) => e.preventDefault());
}
