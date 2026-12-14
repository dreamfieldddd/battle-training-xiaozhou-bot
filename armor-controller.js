// xiaozhou controller for battle.training Armor, Season 3 (s3.0.1)
// Squad: MBT + APC + engineer + scout (12 pts). Focus fire on the weakest seen
// enemy, APC (2x capture) runs objectives, engineer mines/smokes objectives,
// MBT halts to fire (zero dispersion), everyone dodges artillery warnings.
const FP = 65536;
const FULL = 4096;

let rules, map, side, hill;
const mem = {}; // per-unit ability cooldowns

function dist(ax, ay, bx, by) { return Math.hypot(bx - ax, by - ay); }
function angleTo(ax, ay, bx, by) { return Math.round((Math.atan2(by - ay, bx - ax) / (2 * Math.PI)) * FULL) & (FULL - 1); }
function angDiff(a, b) { let d = (b - a) & (FULL - 1); return d > FULL / 2 ? d - FULL : d; }
function passable(x, y) {
  const tx = Math.floor(x / FP), ty = Math.floor(y / FP);
  if (tx < 0 || ty < 0 || tx >= map.width || ty >= map.height) return false;
  return (rules.terrainSpeed[map.terrain[ty * map.width + tx]] ?? 0) > 0;
}
function steerTo(u, spec, gx, gy, order, speedFrac) {
  let want = angleTo(u.x, u.y, gx, gy);
  const offsets = [0, 341, -341, 683, -683, 1024, -1024, 1536, -1536];
  for (const off of offsets) {
    const a = (want + off) & (FULL - 1);
    const rad = (a / FULL) * 2 * Math.PI;
    if (passable(u.x + Math.cos(rad) * FP * 1.5, u.y + Math.sin(rad) * FP * 1.5)) { want = a; break; }
  }
  const d = angDiff(u.heading, want);
  order.steer = Math.max(-FP, Math.min(FP, Math.round((d / spec.turnRate) * FP)));
  order.throttle = Math.abs(d) > 512 ? Math.round(FP * 0.2) : Math.round(FP * (speedFrac ?? 1));
  if (u.blocked) { order.throttle = -FP; order.steer = FP; }
}
function pickObjective(objectives, x, y, tick) {
  let best = null, score = -1;
  // the centre objective is the max-weight one; before it opens (tick 500) discount it
  let maxW = 0; for (const o of objectives || []) maxW = Math.max(maxW, o.weight);
  for (const o of objectives || []) {
    if (o.owner === side && o.state === "held") continue;
    let w = o.weight;
    if (tick < (rules.centreOpensAt ?? 500) && o.weight === maxW && maxW >= 3) w *= 0.25;
    const s = w / (1 + dist(x, y, o.x, o.y) / FP);
    if (s > score) { score = s; best = o; }
  }
  return best;
}

globalThis.controller = {
  draft(h) {
    const d = h.draft;
    if (!d) return undefined;
    const want = ["mbt", "mbt", "scout", "scout"];
    const cost = want.reduce((c, k) => c + (d.costs[k] ?? 99), 0);
    if (cost <= d.budget && want.every(k => d.roster.includes(k))) return want;
    const pick = ["mbt", "mbt", "scout", "scout"];
    const c2 = pick.reduce((c, k) => c + (d.costs[k] ?? 99), 0);
    return c2 <= d.budget && pick.every(k => d.roster.includes(k)) ? pick : undefined;
  },

  hello(h) {
    rules = h.rules; map = h.map; side = h.side;
    hill = [Math.floor(map.width / 2) * FP + FP / 2, Math.floor(map.height / 2) * FP + FP / 2];
  },

  tick(o) {
    const units = [];
    const alive = o.units.filter(u => u.alive);
    // squad focus target: weakest visible enemy, tie-break nearest to centroid
    let cx = 0, cy = 0; for (const u of alive) { cx += u.x; cy += u.y; }
    if (alive.length) { cx /= alive.length; cy /= alive.length; }
    let focus = null, fScore = Infinity;
    for (const c of o.contacts) {
      const s = (c.hpFrac ?? FP) * 4 + dist(cx, cy, c.x, c.y) / FP;
      if (s < fScore) { fScore = s; focus = c; }
    }
    const myObj = pickObjective(o.objectives, cx, cy, o.tick);

    for (const u of o.units) {
      if (!u.alive) continue;
      const spec = rules.units[u.kind];
      const order = { id: u.id };
      const m = (mem[u.id] ??= { mine: -999, smoke: -999 });

      // nearest contact for this unit
      let near = null, nd = Infinity;
      for (const c of o.contacts) { const d = dist(u.x, u.y, c.x, c.y); if (d < nd) { nd = d; near = c; } }
      const target = (focus && dist(u.x, u.y, focus.x, focus.y) <= spec.gun.maxRange * 1.15) ? focus : near;

      // artillery dodge: a shell landing close overrides everything
      let dodge = null;
      for (const s of o.incoming || []) {
        if (dist(u.x, u.y, s.x, s.y) < FP * 2.5) { dodge = [u.x * 2 - s.x, u.y * 2 - s.y]; break; }
      }

      // choose a goal by role
      let goal = null, speedFrac = 1;
      const obj = pickObjective(o.objectives, u.x, u.y, o.tick) || (myObj ? { x: myObj.x, y: myObj.y } : null);
      if (dodge) goal = dodge;
      else if (u.kind === "apc" || u.kind === "engineer") {
        goal = obj ? [obj.x, obj.y] : hill;
        // engineer trails the APC's objective slightly; both stop on the point
        if (obj && dist(u.x, u.y, obj.x, obj.y) < (obj.radius ?? FP * 2)) goal = null;
      } else if (u.kind === "scout") {
        if (near && nd < FP * 9) goal = [u.x * 2 - near.x, u.y * 2 - near.y]; // kite away, keep eyes on
        else goal = obj ? [obj.x, obj.y] : hill;
      } else { // mbt
        if (target && dist(u.x, u.y, target.x, target.y) < spec.gun.maxRange * 0.85) goal = null; // hold and shoot
        else goal = obj ? [obj.x, obj.y] : hill;
      }

      // separation: do not stack on a friendly
      if (goal) {
        for (const f of alive) {
          if (f.id === u.id) continue;
          const d = dist(u.x, u.y, f.x, f.y);
          if (d > 0 && d < FP * 1.1) { goal = [goal[0] + (u.x - f.x), goal[1] + (u.y - f.y)]; break; }
        }
      }

      if (goal && o.canMove) steerTo(u, spec, goal[0], goal[1], order, speedFrac);
      // MBT halt-to-fire: parked = zero dispersion
      if (u.kind === "mbt" && target && u.reload === 0 && dist(u.x, u.y, target.x, target.y) <= spec.gun.maxRange) {
        order.throttle = 0;
      }

      // engineer abilities
      if (u.kind === "engineer") {
        const charges = u.charges ?? u.abilityCharges ?? 99;
        if (obj && dist(u.x, u.y, obj.x, obj.y) < (obj.radius ?? FP * 2) + FP && o.tick - m.mine > 240 && charges > 0) {
          const mined = (o.mines || []).some(mn => dist(u.x, u.y, mn.x, mn.y) < FP * 3);
          if (!mined) { order.ability = "mine"; m.mine = o.tick; }
        }
        if (!order.ability && near && nd < FP * 5 && o.tick - m.smoke > 400 && charges > 0) {
          order.ability = "smoke"; m.smoke = o.tick;
        }
      }

      // weapons
      if (target) {
        const td = dist(u.x, u.y, target.x, target.y);
        if (spec.gun.mode === "none") {
          if (spec.secondary && u.reload2 === 0 && td <= spec.secondary.maxRange) order.fire = true;
        } else if (spec.gun.mode === "direct") {
          order.aimAt = [target.x, target.y];
          const aimed = Math.abs(angDiff(u.turret, angleTo(u.x, u.y, target.x, target.y))) <= spec.gun.aimTolerance;
          if (u.reload === 0 && aimed && td <= spec.gun.maxRange) order.fire = true;
        } else if (u.reload === 0 && td >= spec.gun.minRange && td <= spec.gun.maxRange) {
          order.fire = [target.x, target.y];
        }
      }
      units.push(order);
    }
    return { units };
  },
};
