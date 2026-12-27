// Battle state and hit resolution. No rendering here, so the balance simulation can run the same rules.
import { N, inGrid } from './rules.js';

export const at = (r, c) => r * N + c;
export const SHOT = { OPEN: 0, MISS: 1, HIT: 2, CLEAR: 3, ROCK: 4 };

export function newBoard() {
  return { ships: [], occ: new Array(N * N).fill(-1), shots: new Array(N * N).fill(SHOT.OPEN), shield: 0, decoys: new Set() };
}

export const aliveShips = (b) => b.ships.filter((s) => s.hits.size < s.len);
export const fleetDead = (b) => b.ships.every((s) => s.hits.size === s.len);
export const isOpen = (b) => ({ r, c }) => b.shots[at(r, c)] === SHOT.OPEN;
export const freeCells = (b) => b.shots.reduce((n, v) => n + (v === SHOT.OPEN ? 1 : 0), 0);
// What sensors read as a ship section: a section that has not been hit, or a decoy.
export const isContact = (b, r, c) => b.decoys.has(at(r, c)) || (b.occ[at(r, c)] >= 0 && b.shots[at(r, c)] !== SHOT.HIT);

export function lineOf(len, r, c, vertical) {
  return Array.from({ length: len }, (_, i) => (vertical ? { r: r + i, c } : { r, c: c + i }));
}
export const fits = (b, cells) => cells.every(({ r, c }) => inGrid(r, c) && b.occ[at(r, c)] < 0 && b.shots[at(r, c)] !== SHOT.ROCK);

// Random legal position for a ship: { r, c, vertical }, or null when nothing fits.
export function randomSpot(b, len) {
  const opts = [];
  for (const vertical of [true, false]) for (let r = 0; r < N; r++) for (let c = 0; c < N; c++) if (fits(b, lineOf(len, r, c, vertical))) opts.push({ r, c, vertical });
  return opts.length ? opts[Math.floor(Math.random() * opts.length)] : null;
}

// n random cells that pass the filter.
export function pickCells(n, ok) {
  const opts = [];
  for (let r = 0; r < N; r++) for (let c = 0; c < N; c++) if (ok(r, c)) opts.push({ r, c });
  const out = [];
  while (out.length < n && opts.length) out.push(opts.splice(Math.floor(Math.random() * opts.length), 1)[0]);
  return out;
}

export function addRocks(b, n) {
  const cells = pickCells(n, (r, c) => b.occ[at(r, c)] < 0 && b.shots[at(r, c)] === SHOT.OPEN);
  for (const p of cells) b.shots[at(p.r, p.c)] = SHOT.ROCK;
  return cells;
}
export function addDecoys(b, n) {
  const cells = pickCells(n, (r, c) => b.occ[at(r, c)] < 0 && b.shots[at(r, c)] === SHOT.OPEN);
  for (const p of cells) b.decoys.add(at(p.r, p.c));
  return cells;
}
// Empty cells for Sensor Probes to reveal.
export const emptyCells = (b, n) => pickCells(n, (r, c) => b.occ[at(r, c)] < 0 && b.shots[at(r, c)] === SHOT.OPEN && !b.decoys.has(at(r, c)));

// Resolve one shot. Results: { hit, ship, seg, sunk } | { blocked } (shield, the cell stays open) | { decoy } | miss.
export function resolve(b, r, c) {
  const k = at(r, c), si = b.occ[k];
  if (si < 0) {
    b.shots[k] = SHOT.MISS;
    return { hit: false, decoy: b.decoys.delete(k) };
  }
  if (b.shield > 0) { b.shield--; return { hit: false, blocked: true, ship: b.ships[si] }; }
  b.shots[k] = SHOT.HIT;
  const ship = b.ships[si];
  const seg = ship.cells.findIndex((x) => x.r === r && x.c === c);
  ship.hits.add(seg);
  return { hit: true, ship, seg, sunk: ship.hits.size === ship.len };
}

// Resolve every cell of an attack. A lance stops at the ship section that uses up its last penetration.
export function resolveAttack(b, act, mods) {
  const out = [];
  if (act.type === 'lance') {
    let left = mods.lanceSections;
    for (const p of act.line) {
      if (b.shots[at(p.r, p.c)] !== SHOT.OPEN) continue;
      const res = resolve(b, p.r, p.c);
      out.push({ ...p, res });
      if ((res.hit || res.blocked || res.decoy) && --left <= 0) break;
    }
  } else for (const p of act.cells) out.push({ ...p, res: resolve(b, p.r, p.c) });
  return out;
}

// Repair Drones: restore one random hit section on a ship that is not destroyed. Returns { ship, seg, r, c } or null.
export function repairSection(b) {
  const opts = [];
  for (const ship of aliveShips(b)) for (const seg of ship.hits) opts.push({ ship, seg, ...ship.cells[seg] });
  if (!opts.length) return null;
  const x = opts[Math.floor(Math.random() * opts.length)];
  x.ship.hits.delete(x.seg);
  b.shots[at(x.r, x.c)] = SHOT.OPEN;
  return x;
}
