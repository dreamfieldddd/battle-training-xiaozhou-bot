// xiaozhou-air-1: battle.training Air theater controller (rules air-s1.0.0-proto.6)
// Squad: two Wardens + one Kestrel (the "ace" mix): heavy fighters with radar +
// heat missiles, a few bombs, plenty of flares, and a fast turning wingman.
// Tactics: shared focus target, missile discipline (heat from behind, radar at
// range, hold locks), guns on the intercept point, strain-aware g caps, flare +
// beam evasion, opportunistic dive-bombing with a ballistic release check, and
// terrain/bounds/collision avoidance. All figures are read from h.rules.
const FP = 65536, M = 10 / FP; // Q16.16 decametres -> metres

let rules, heights, cells, cell, heightUnit, specs = {};
const mem = {}; // per-unit state:
const contactHist = {}; // contact id -> {dir:[x,y,z], tick} for the straight-flight check { wind:[x,y], lastPos, lastTick, lockTarget, lockFails, radarSupportUntil, radarTarget, dropped, lastFlare, mode }

const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const mul = (a, k) => [a[0] * k, a[1] * k, a[2] * k];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = a => Math.hypot(a[0], a[1], a[2]);
const norm = a => { const l = len(a); return l > 1e-9 ? mul(a, 1 / l) : [1, 0, 0]; };
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const dist3 = (a, b) => len(sub(a, b));

function ground(x, y) {
  const i = clamp(Math.round(x / M / cell), 0, cells - 1), j = clamp(Math.round(y / M / cell), 0, cells - 1);
  return heights[j * cells + i] * heightUnit * M;
}

// roll and pull that turn the flight path towards `dir` (starter's geometry)
function steer(u, dir, maxG) {
  const f = mul(u.fwd, 1 / FP), up = mul(u.up, 1 / FP), d = norm(dir);
  const c = clamp(dot(d, f), -1, 1), e = sub(d, mul(f, c));
  const level = sub([0, 0, 1], mul(f, f[2]));
  const L = len(e) > 1e-6 ? add(mul(norm(e), Math.min(maxG, Math.acos(c) * 14)), level) : level;
  const right = cross(up, f), want = norm(L);
  const phi = Math.atan2(dot(want, right), dot(want, up));
  return { roll: Math.round(clamp(phi * 2.5, -1, 1) * FP), pull: Math.round((Math.abs(phi) < 1.1 ? len(L) * Math.cos(phi) : 0.3) * FP) };
}

// predicted bomb impact if released now (ignores bomb drag, corrects for wind)
function bombImpact(p, v, wind, targetAlt) {
  let pos = [p[0], p[1], p[2]], vel = [v[0] + wind[0], v[1] + wind[1], v[2]];
  const dt = 0.5;
  for (let t = 0; t < 40; t += dt) {
    vel = [vel[0], vel[1], vel[2] - 9.81 * dt];
    pos = [pos[0] + vel[0] * dt, pos[1] + vel[1] * dt, pos[2] + vel[2] * dt];
    if (pos[2] <= targetAlt) return pos;
  }
  return pos;
}

globalThis.controller = {
  draft(h) {
    const d = h.draft;
    if (!d) return undefined;
    const want = ["warden", "warden", "kestrel"];
    const cost = want.reduce((c, k) => c + (d.costs[k] ?? 99), 0);
    if (cost <= d.budget && want.every(k => d.roster.includes(k))) return want;
    return undefined; // fall back to the default squad
  },

  hello(h) {
    rules = h.rules; heights = h.map.heights; cells = h.map.cells; cell = rules.cell; heightUnit = rules.heightUnit;
    specs = rules.craft || {};
    for (const u of h.units || []) mem[u.id] = { kind: u.kind, wind: [0, 0], dropped: 0, lockFails: 0, lastFlare: -999, radarSupportUntil: -1, radarTarget: null };
  },

  tick(o) {
    const units = [];
    const alive = o.units.filter(u => u.alive);
    // squad centroid for focus selection
    let cen = [0, 0, 0];
    for (const u of alive) { cen = [cen[0] + u.x * M / alive.length, cen[1] + u.y * M / alive.length, cen[2] + u.alt * M / alive.length]; }
    let focus = null, fBest = Infinity;
    for (const c of o.contacts) {
      const cp = [c.x * M, c.y * M, c.alt * M];
      const d = dist3(cen, cp);
      if (d < fBest) { fBest = d; focus = c; }
    }
    const enemyTargets = (o.targets || []).filter(t => t.side !== o.side && t.hp > 0);
    const sizeM = rules.size * M; // arena edge in metres
    const flakCeil = rules.flak.ceiling * M / 10 * 10; // ceiling is Q16.16 decametres -> metres below
    const flakCeilM = (rules.flak.ceiling / FP) * 10;

    for (const u of o.units) {
      if (!u.alive) continue;
      const m = (mem[u.id] ??= { kind: u.kind, wind: [0, 0], dropped: 0, lockFails: 0, lastFlare: -999, radarSupportUntil: -1, radarTarget: null });
      const kind = u.kind || m.kind;
      const spec = specs[kind] || {};
      const p = [u.x * M, u.y * M, u.alt * M];
      const v = mul(u.vel, 1 / FP);                    // air velocity, m/s
      const nose = mul(u.nose, 1 / FP);
      const speed = len(v);
      const order = { id: u.id };

      // wind estimate: ground velocity minus air velocity
      if (m.lastPos && o.tick > m.lastTick) {
        const dt = (o.tick - m.lastTick) / rules.tickHz;
        if (dt > 0 && dt < 2) {
          const gv = [(p[0] - m.lastPos[0]) / dt, (p[1] - m.lastPos[1]) / dt];
          m.wind = [clamp(gv[0] - v[0], -40, 40), clamp(gv[1] - v[1], -40, 40)];
        }
      }
      m.lastPos = p; m.lastTick = o.tick;

      // --- threat state ---
      const myWarnings = (o.warnings || []).filter(w => w.unit === u.id);
      const missileWarn = myWarnings.some(w => w.level === "missile");
      const lockWarn = myWarnings.some(w => w.level === "lock");
      let threat = null, threatD = Infinity;
      for (const t of o.threats || []) {
        const tp = [t.x * M, t.y * M, t.alt * M];
        const d = dist3(p, tp);
        if (d < threatD) { threatD = d; threat = tp; }
      }
      const evading = missileWarn || threatD < 2200;

      // --- pick my air target ---
      let tgt = null;
      if (u.lock && u.lock.target != null) tgt = o.contacts.find(c => c.id === u.lock.target) || null;
      if (!tgt && m.radarSupportUntil > o.tick && m.radarTarget != null) tgt = o.contacts.find(c => c.id === m.radarTarget) || null;
      if (!tgt) {
        // focus if reasonably close to me, else my nearest contact
        let nd = Infinity;
        for (const c of o.contacts) { const d = dist3(p, [c.x * M, c.y * M, c.alt * M]); if (d < nd) { nd = d; tgt = c; } }
        if (focus && dist3(p, [focus.x * M, focus.y * M, focus.alt * M]) < 16000) tgt = focus;
      }

      // --- strain-aware g cap ---
      const strain = (u.strain ?? 0) / FP;
      if (m.easeOff === undefined) m.easeOff = false;
      if (strain > 0.55) m.easeOff = true; else if (strain < 0.3) m.easeOff = false;
      let maxG = m.easeOff ? 3.2 : 5.2;
      if (evading) maxG = 6.2;

      // --- decide a desired direction + throttle ---
      let dir = null, throttle = FP, boost = false;
      const cruiseAlt = 5000 + (u.id % 3) * 350;
      let aimPoint = null;

      if (evading && threat) {
        // beam the missile: fly perpendicular to it and dive for speed
        const away = sub(p, threat);
        const perp = norm([-away[1], away[0], 0]);
        dir = add(mul(perp, 1), [0, 0, -0.35]);
        throttle = FP; boost = speed < 300;
        if (threatD < 1600 && (u.flares ?? 0) > 0 && o.tick - m.lastFlare > 30) { order.flare = true; m.lastFlare = o.tick; }
      } else if (tgt) {
        const tp = [tgt.x * M, tgt.y * M, tgt.alt * M];
        const tv = tgt.vel ? mul(tgt.vel, 1 / FP) : [0, 0, 0];
        const d = dist3(p, tp);
        const toT = sub(tp, p);
        const tgo = clamp(d / Math.max(60, speed + 120), 0, 12);
        aimPoint = add(tp, mul(tv, tgo * 0.85));
        const floorHere = ground(aimPoint[0], aimPoint[1]) + 750;
        if (aimPoint[2] < floorHere) aimPoint[2] = floorHere;
        aimPoint[2] += ((alive.indexOf(u) - 1) * 180);
        dir = sub(aimPoint, p);
        // energy: boost when slow in a fight or climbing hard after a diving target
        if (speed < 175 || (dir[2] > 400 && speed < 240)) boost = (u.fuel ?? 1) > (spec.fuel ?? 1) * 0.35;
        if (d < 500) { // overshoot guard: extend away briefly
          dir = sub(p, tp); dir[2] = clamp(dir[2], -0.2, 0.4);
        }
        // (round-3 merge break and climb bias removed: they cost more aircraft than they saved)
      } else if ((spec.bombs ?? 0) - m.dropped > 0 && enemyTargets.length) {
        // bombing run on the nearest live enemy ground target
        let bt = null, bd = Infinity;
        for (const t of enemyTargets) { const d = dist3(p, [t.x * M, t.y * M, t.alt * M]); if (d < bd) { bd = d; bt = t; } }
        const tp = [bt.x * M, bt.y * M, bt.alt * M];
        const hAbove = p[2] - tp[2];
        const hDist = Math.hypot(tp[0] - p[0], tp[1] - p[1]);
        if (hDist < 9000) {
          // final: aim at the target, hold a shallow dive, release on the ballistic check
          dir = sub(tp, p);
          dir[2] = clamp(dir[2], -hDist * 0.35, hDist * 0.1);
          const impact = bombImpact(p, v, m.wind, tp[2]);
          const miss = Math.hypot(impact[0] - tp[0], impact[1] - tp[1]);
          if (miss < (rules.bomb.blast / FP) * 10 * 0.8 && hAbove > 1100 && hAbove < 3800 && speed > 170) {
            order.drop = true; m.dropped++;
          }
        } else {
          dir = [tp[0] - p[0], tp[1] - p[1], clamp(3300 - p[2], -hDist * 0.2, hDist * 0.2)];
        }
        throttle = FP;
      } else {
        // patrol toward the nearest enemy ground target at cruise altitude
        let wp = [sizeM / 2, sizeM / 2, cruiseAlt];
        let bd = Infinity;
        for (const t of enemyTargets) { const d = dist3(p, [t.x * M, t.y * M, t.alt * M]); if (d < bd) { bd = d; wp = [t.x * M, t.y * M, cruiseAlt]; } }
        const to = sub(wp, p), flat = Math.hypot(to[0], to[1]);
        dir = flat > 2500 ? [to[0], to[1], clamp(to[2], -flat * 0.22, flat * 0.22)]
                          : [-to[1], to[0], clamp(to[2] / 2000, -0.2, 0.2) * flat];
        throttle = Math.round(0.8 * FP);
        if ((u.fuel ?? 1) < (spec.fuel ?? 1) * 0.18) throttle = Math.round(0.55 * FP);
      }

      // --- bounds: stay inside the arena ---
      const margin = 1300;
      if (p[0] < margin || p[0] > sizeM - margin || p[1] < margin || p[1] > sizeM - margin) {
        dir = [sizeM / 2 - p[0], sizeM / 2 - p[1], clamp(cruiseAlt - p[2], -800, 800)];
      }

      // --- separation from wingmen ---
      if (dir) {
        for (const f of alive) {
          if (f.id === u.id) continue;
          const fp2 = [f.x * M, f.y * M, f.alt * M];
          const d = dist3(p, fp2);
          if (d > 0 && d < 500) { dir = add(dir, mul(norm(sub(p, fp2)), 2.2)); dir[2] += (u.id % 2 ? 0.7 : -0.7); }
        }
      }

      // --- terrain clearance: look ahead, and never sit low over high ground ---
      {
        let clear = Infinity;
        for (let t = 0; t <= 10; t += 2) clear = Math.min(clear, p[2] + Math.min(0, v[2]) * t - ground(p[0] + v[0] * t, p[1] + v[1] * t));
        const here = p[2] - ground(p[0], p[1]);
        if (clear < 1100 || here < 850) { dir = [v[0], v[1], Math.max(len(v), 90)]; throttle = FP; if (speed < 200) boost = true; }
      }

      const s = steer(u, dir || [v[0], v[1], 0], maxG);
      order.roll = s.roll;
      order.pull = clamp(s.pull, Math.round(-2 * FP), Math.round(maxG * FP));
      order.throttle = throttle;
      order.boost = !!boost;

      // --- weapons ---
      if (tgt && !evading) {
        const tp = [tgt.x * M, tgt.y * M, tgt.alt * M];
        const tv = tgt.vel ? mul(tgt.vel, 1 / FP) : [0, 0, 0];
        const d = dist3(p, tp);
        const toT = sub(tp, p);
        const noseCos = dot(nose, norm(toT));
        const theirVelDir = len(tv) > 20 ? norm(tv) : null;
        const rearAspect = theirVelDir ? dot(theirVelDir, norm(sub(p, tp))) > 0.4 : false;
        // (round-3 straight-flight gate removed with the rest of that round)

        if (u.lock) {
          // hold the lock: keep issuing the same launch order
          order.launch = { weapon: u.lock.weapon, target: u.lock.target };
          m.heatTryStart = null;
        } else if ((u.heat ?? 0) > 0 && d > 800 && d < 3300 && noseCos > 0.9 && rearAspect && o.tick > (m.heatBanUntil ?? -1)) {
          if (m.heatTryStart == null) m.heatTryStart = o.tick;
          if (o.tick - m.heatTryStart > 30) { m.heatBanUntil = o.tick + 240; m.heatTryStart = null; }
          else order.launch = { weapon: "heat", target: tgt.id };
        } else if ((u.radar ?? 0) > 0 && d > 1800 && d < 17500 && noseCos > 0.55 && tgt.vel) {
          order.launch = { weapon: "radar", target: tgt.id };
          m.heatTryStart = null;
        } else m.heatTryStart = null;
        // track launches for radar support: a fresh missile of mine in o.missiles
        // gun: shells along the nose, ~1.3 km reach; aim at the intercept point
        if ((u.ammo ?? 0) > 0 && d < 1250 && aimPoint) {
          const gCos = dot(nose, norm(sub(aimPoint, p)));
          if (gCos > 0.9982) order.fire = true;
        }
      }
      // remember radar launches: if I had a lock last tick and now a missile is out, support it
      if (u.lock && u.lock.weapon === "radar") { m.radarTarget = u.lock.target; m.radarSupportUntil = o.tick + 160; }
      if (!u.lock && m.prevLock) { m.lockFails++; }
      m.prevLock = !!u.lock;

      units.push(order);
    }
    return { tick: o.tick, units };
  },
};
