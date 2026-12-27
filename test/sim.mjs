// Balance simulation: two AIs play full battles and campaigns with the game's own rules.
//   node test/sim.mjs [campaigns per row]
// The player side is an AI too, so treat the win rates as comparisons, not as predictions for people.
import { AI } from '../js/ai.js';
import { baseMods, ABILITIES, FULL_FLEET, shipType, areaCells, adjacentCells, barrageCells } from '../js/rules.js';
import * as B from '../js/battle.js';
import { newRun, battleSetup, finishBattle, chooseUpgrade, STAGES, UPGRADES, TRAITS, SECTORS } from '../js/campaign.js';
import { pathToFileURL } from 'node:url';
import { availableParallelism } from 'node:os';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';

export function makeBoard(fleet, mods, rocks = 0) {
  for (;;) {
    const b = B.newBoard();
    b.shield = mods.shield;
    B.addRocks(b, rocks);
    let ok = true;
    for (const id of fleet) {
      const type = shipType(id), p = B.randomSpot(b, type.len);
      if (!p) { ok = false; break; }
      const cells = B.lineOf(type.len, p.r, p.c, p.vertical);
      cells.forEach(({ r, c }) => (b.occ[B.at(r, c)] = b.ships.length));
      b.ships.push({ type, len: type.len, cells, hits: new Set() });
    }
    if (!ok) continue;
    B.addDecoys(b, mods.decoys);
    return b;
  }
}

export function playBattle({ mode = 'tactical', player = baseMods(), enemy = baseMods(), enemyFleet = FULL_FLEET, rocks = 0, playerLevel = 'admiral', enemyLevel = 'commander' }) {
  const sides = [
    { mods: player, board: makeBoard(FULL_FLEET, player, rocks), level: playerLevel },
    { mods: enemy, board: makeBoard(enemyFleet, enemy, rocks), level: enemyLevel },
  ];
  sides.forEach((s, i) => {
    const foe = sides[1 - i].board;
    s.energy = Math.min(s.mods.maxEnergy, s.mods.startEnergy);
    s.ai = new AI(s.level, s.mods, foe.ships.map((x) => x.len));
    foe.shots.forEach((v, k) => { if (v === B.SHOT.ROCK) s.ai.noteClear(Math.floor(k / 10), k % 10); });
    for (const p of B.emptyCells(foe, s.mods.probes)) s.ai.noteClear(p.r, p.c);
  });
  for (let turn = 1; turn <= 400; turn++) {
    for (let i = 0; i < 2; i++) {
      const me = sides[i], foe = sides[1 - i].board, ai = me.ai, m = me.mods;
      const gain = (n) => { me.energy = Math.min(m.maxEnergy, me.energy + n); };
      gain(m.turnEnergy);
      if (m.repairEvery && turn % m.repairEvery === 0) { const x = B.repairSection(me.board); if (x) sides[1 - i].ai.noteRepair(x.r, x.c); }
      const abilities = ABILITIES.filter((a) => B.aliveShips(me.board).some((s) => s.type.id === a.ship) && !(a.id === 'scan' && m.noScan)).map((a) => a.id);
      const shots = mode === 'salvo' ? B.aliveShips(me.board).length : turn === 1 ? m.openingShots : 1;
      let act = ai.plan({ mode, energy: me.energy, abilities, shots });
      if (act.type === 'scan') {
        me.energy -= m.costs.scan;
        const cells = areaCells(act.cell.r, act.cell.c);
        ai.noteScan(cells, cells.filter((p) => B.isContact(foe, p.r, p.c)).length);
        act = { type: 'shot', cells: ai.chooseMany(1) };
      } else if (m.costs[act.type]) me.energy -= m.costs[act.type];
      if (act.type === 'barrage') act.cells = barrageCells(act.cell.r, act.cell.c, m).filter(B.isOpen(foe));
      if (act.cells && (!act.cells.length || !act.cells.every(B.isOpen(foe)))) throw new Error(`AI picked a closed cell: ${JSON.stringify(act)}`);
      for (const x of B.resolveAttack(foe, act, m)) {
        const { res } = x;
        if (res.blocked) ai.noteContact(x.r, x.c);
        else ai.record(x.r, x.c, res.sunk ? 'sunk' : res.hit || res.decoy ? 'hit' : 'miss', res.sunk ? res.ship.cells : null, res.sunk ? res.ship.len : 0);
        if (res.hit) gain(m.hitEnergy);
        if (res.sunk) gain(m.sinkEnergy);
        if (act.type === 'torpedo' && res.hit) for (const p of adjacentCells(x.r, x.c, m.wideSensors)) {
          if (foe.shots[B.at(p.r, p.c)]) continue;
          if (B.isContact(foe, p.r, p.c)) ai.noteContact(p.r, p.c); else ai.noteClear(p.r, p.c);
        }
      }
      if (B.fleetDead(foe)) return { win: i === 0, turns: turn };
    }
  }
  throw new Error('battle did not finish');
}

export function playCampaign(difficulty, playerLevel, hard = () => false) {
  const run = newRun(difficulty), log = [];
  while (run.status === 'mission' || run.status === 'upgrade') {
    if (run.status === 'upgrade') { chooseUpgrade(run, run.offer[Math.floor(Math.random() * run.offer.length)]); continue; }
    run.mission = run.options.length > 1 && hard(run) ? 1 : 0;
    const s = battleSetup(run), stage = run.stage;
    const res = playBattle({ player: s.player, enemy: s.enemy, enemyFleet: s.mission.fleet, rocks: s.rocks, playerLevel, enemyLevel: s.mission.level });
    log.push({ stage, win: res.win, turns: res.turns });
    finishBattle(run, res.win, 0);
  }
  return { won: run.status === 'won', stage: run.stage, log };
}

const pct = (n, d) => `${Math.round((100 * n) / d)}%`;
function rate(n, opts) { let w = 0, t = 0; for (let i = 0; i < n; i++) { const r = playBattle(opts); w += r.win; t += r.turns; } return [w / n, t / n]; }

// Each table row is an independent job, spread over worker threads.
function jobs(n) {
  const list = [];
  for (const d of ['cadet', 'commander', 'admiral']) for (const lvl of ['commander', 'admiral']) for (const hard of [false, true]) list.push({ kind: 'campaign', d, lvl, hard, n });
  list.push({ kind: 'single', group: 'baseline', name: '' });
  for (const u of UPGRADES) for (let l = 1; l <= u.max; l++) if (u.id !== 'reserve') list.push({ kind: 'single', group: 'upgrade', id: u.id, l, name: `${u.name} ${l}` });
  for (const t of TRAITS) list.push({ kind: 'single', group: 'trait', id: t.id, name: t.name });
  for (const s of SECTORS) list.push({ kind: 'single', group: 'sector', id: s.id, name: s.name });
  for (const j of list) if (j.kind === 'single') j.n = n * 5;
  return list;
}
function runJob(j) {
  if (j.kind === 'campaign') {
    const st = Array.from({ length: STAGES }, () => [0, 0]);
    let won = 0, turns = 0, battles = 0;
    for (let i = 0; i < j.n; i++) {
      const r = playCampaign(j.d, j.lvl, () => j.hard);
      won += r.won;
      for (const x of r.log) { st[x.stage][0] += x.win; st[x.stage][1]++; turns += x.turns; battles++; }
    }
    return `${j.d.padEnd(10)} ${j.lvl.padEnd(10)} ${j.hard ? 'hard    ' : 'standard'} ${pct(won, j.n).padStart(9)}   ${st.map(([a, b]) => (b ? pct(a, b) : '-').padStart(4)).join(' ')} ${(turns / battles).toFixed(0).padStart(6)}`;
  }
  const a = baseMods(), b = baseMods();
  let enemyFleet = FULL_FLEET, rocks = 0;
  if (j.group === 'upgrade') UPGRADES.find((u) => u.id === j.id).apply(a, j.l);
  if (j.group === 'trait') { const t = TRAITS.find((x) => x.id === j.id); t.apply(b); enemyFleet = FULL_FLEET.concat(t.fleet || []); }
  if (j.group === 'sector') { const s = SECTORS.find((x) => x.id === j.id); s.apply(a); s.apply(b); rocks = s.rocks || 0; }
  const [w, t] = rate(j.n, { player: a, enemy: b, enemyFleet, rocks });
  return `${j.group.padEnd(9)} ${j.name.padEnd(22)} ${pct(w, 1).padStart(4)} ${t.toFixed(0).padStart(5)}`;
}

if (!isMainThread && workerData && workerData.sim) {
  parentPort.on('message', (m) => parentPort.postMessage({ i: m.i, line: runJob(m.job) }));
} else if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const list = jobs(+process.argv[2] || 100), out = [];
  let next = 0;
  await Promise.all(Array.from({ length: Math.max(1, Math.min(8, availableParallelism() - 2)) }, () => new Promise((done, fail) => {
    const w = new Worker(new URL(import.meta.url), { workerData: { sim: true } });
    const send = () => { if (next < list.length) { w.postMessage({ i: next, job: list[next] }); next++; } else w.terminate().then(done); };
    w.on('message', (m) => { out[m.i] = m.line; send(); });
    w.on('error', fail);
    send();
  })));
  const c = list.filter((j) => j.kind === 'campaign').length;
  console.log(`difficulty player AI  missions completed   win rate by stage             turns\n${out.slice(0, c).join('\n')}`);
  console.log(`\nfull fleets, admiral AI (player) against commander AI\nchange                            win turns\n${out.slice(c).join('\n')}`);
}
