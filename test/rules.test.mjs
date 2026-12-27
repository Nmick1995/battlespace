// Rules tests: node --test test/rules.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { baseMods, barrageCells, adjacentCells, lineCells, shipType, FULL_FLEET } from '../js/rules.js';
import { SHOT, at, newBoard, lineOf, fits, resolve, resolveAttack, repairSection, isContact, addRocks, addDecoys, emptyCells, randomSpot, fleetDead } from '../js/battle.js';
import { AI } from '../js/ai.js';
import { STAGES, UPGRADES, UPGRADE, TRAITS, TRAIT, SECTORS, START_RESERVES, upgradeText, newRun, missionOptions, battleSetup, finishBattle, chooseUpgrade } from '../js/campaign.js';
import { makeBoard, playBattle, playCampaign } from './sim.mjs';

// Board with ships at fixed positions: [id, row, col, vertical]
function board(...ships) {
  const b = newBoard();
  for (const [id, r, c, v] of ships) {
    const type = shipType(id), cells = lineOf(type.len, r, c, v);
    assert.ok(fits(b, cells));
    for (const p of cells) b.occ[at(p.r, p.c)] = b.ships.length;
    b.ships.push({ type, len: type.len, cells, hits: new Set() });
  }
  return b;
}

test('hits, misses and sinking', () => {
  const b = board(['destroyer', 0, 0, false]);
  assert.equal(resolve(b, 5, 5).hit, false);
  assert.equal(b.shots[at(5, 5)], SHOT.MISS);
  assert.equal(resolve(b, 0, 0).sunk, false);
  assert.equal(resolve(b, 0, 1).sunk, true);
  assert.ok(fleetDead(b));
});

test('a shield blocks hits, leaves the cell open and ignores misses', () => {
  const b = board(['destroyer', 0, 0, false]);
  b.shield = 1;
  assert.equal(resolve(b, 9, 9).blocked, undefined);
  assert.equal(b.shield, 1);
  assert.equal(resolve(b, 0, 0).blocked, true);
  assert.equal(b.shots[at(0, 0)], SHOT.OPEN);
  assert.equal(resolve(b, 0, 0).hit, true);
});

test('a decoy reads as a contact and is used up by a shot', () => {
  const b = board(['destroyer', 0, 0, false]);
  const [d] = addDecoys(b, 1);
  assert.ok(isContact(b, d.r, d.c));
  assert.ok(!emptyCells(b, 100).some((p) => p.r === d.r && p.c === d.c));
  assert.deepEqual(resolve(b, d.r, d.c), { hit: false, decoy: true });
  assert.ok(!isContact(b, d.r, d.c));
});

test('the lance stops at the first section, or the second with the upgrade', () => {
  const act = { type: 'lance', line: lineCells(0, 3, 2) };
  const ships = [['destroyer', 2, 3, false], ['cruiser', 5, 3, false]];
  const one = resolveAttack(board(...ships), act, baseMods());
  assert.deepEqual(one.map((x) => x.res.hit), [false, false, true]);
  const two = resolveAttack(board(...ships), act, { ...baseMods(), lanceSections: 2 });
  assert.equal(two.length, 6);
  assert.equal(two.filter((x) => x.res.hit).length, 2);
});

test('ability patterns are clipped to the grid', () => {
  const big = { ...baseMods(), bigBarrage: true };
  assert.equal(barrageCells(5, 5, baseMods()).length, 5);
  assert.equal(barrageCells(5, 5, big).length, 9);
  assert.equal(barrageCells(0, 0, big).length, 4);
  assert.equal(adjacentCells(5, 5).length, 4);
  assert.equal(adjacentCells(5, 5, true).length, 8);
});

test('repair reopens one hit cell on a ship that is not destroyed', () => {
  const b = board(['destroyer', 0, 0, false], ['cruiser', 4, 4, false]);
  assert.equal(repairSection(b), null);
  resolve(b, 0, 0); resolve(b, 0, 1); resolve(b, 4, 5);
  const x = repairSection(b);
  assert.deepEqual([x.r, x.c, b.shots[at(4, 5)], b.ships[1].hits.size, b.ships[0].hits.size], [4, 5, SHOT.OPEN, 0, 2]);
  assert.equal(repairSection(b), null);
});

test('asteroids block ship placement', () => {
  const b = newBoard();
  const [p] = addRocks(b, 1);
  assert.equal(fits(b, [p]), false);
  addRocks(b, 99);
  assert.equal(randomSpot(b, 2), null);
});

test('the AI keeps firing at a repaired section', () => {
  const ai = new AI('commander');
  ai.record(3, 3, 'hit');
  ai.noteRepair(3, 3);
  assert.deepEqual(ai.choose(), { r: 3, c: 3 });
});

test('every AI level finishes battles with every upgrade, trait and sector', () => {
  const all = baseMods();
  for (const u of UPGRADES) u.apply(all, u.max);
  for (const s of SECTORS) for (const level of ['cadet', 'commander', 'admiral']) {
    const player = { ...all, costs: { ...all.costs } }, enemy = baseMods();
    s.apply(player); s.apply(enemy);
    for (const t of TRAITS) t.apply(enemy);
    for (let i = 0; i < 6; i++) assert.ok(playBattle({ player, enemy, enemyFleet: [...FULL_FLEET, 'destroyer'], rocks: s.rocks || 0, playerLevel: level, enemyLevel: level }).turns > 0);
  }
  for (const mode of ['salvo', 'classic']) for (let i = 0; i < 6; i++) assert.ok(playBattle({ mode }).turns > 0);
});

test('mission options are valid at every stage', () => {
  for (const d of ['cadet', 'commander', 'admiral']) for (let stage = 0; stage < STAGES; stage++) for (let i = 0; i < 40; i++) {
    const opts = missionOptions(stage, d);
    assert.equal(opts.length, stage === STAGES - 1 ? 1 : 2);
    for (const m of opts) {
      assert.equal(new Set(m.traits).size, m.traits.length);
      for (const t of m.traits) if (TRAIT[t].needs) assert.ok(m.fleet.includes(TRAIT[t].needs));
      if (m.hard) assert.ok(m.traits.length > opts[0].traits.length && m.picks === 2);
    }
    if (opts[1]) assert.notEqual(opts[0].sector, opts[1].sector);
  }
});

test('campaign flow: win, choose upgrades, lose reserves, finish', () => {
  let run = newRun('commander');
  run.mission = 1;
  finishBattle(run, true, 500);
  assert.deepEqual([run.stage, run.status, run.picks, run.offer.length, run.score], [1, 'upgrade', 2, 3, 500]);
  chooseUpgrade(run, run.offer[0]);
  assert.equal(run.status, 'upgrade');
  run = JSON.parse(JSON.stringify(run)); // a saved campaign must survive JSON
  chooseUpgrade(run, run.offer[0]);
  assert.equal(run.status, 'mission');
  assert.ok(battleSetup(run).mission);
  const reserves = run.reserves;
  for (let i = 0; i < reserves; i++) { finishBattle(run, false, 0); assert.equal(run.status, 'mission'); }
  finishBattle(run, false, 0);
  assert.deepEqual([run.status, run.stage], ['lost', 1]);

  run = newRun('cadet');
  run.stage = STAGES - 1; run.options = missionOptions(run.stage, 'cadet');
  finishBattle(run, true, 0);
  assert.equal(run.status, 'won');
  assert.equal(run.score, 2000 + 1000 * START_RESERVES);
});

test('sector rules still hold with upgrades and traits applied', () => {
  const run = newRun('commander');
  run.options = [{ traits: ['recyclers'], sector: 'storm', fleet: FULL_FLEET, level: 'cadet', picks: 1 }];
  run.upgrades = { recycler: 1, scan2: 1 };
  const s = battleSetup(run);
  assert.deepEqual([s.player.turnEnergy, s.enemy.turnEnergy, s.player.hitEnergy, s.enemy.hitEnergy], [0, 0, 3, 3]);
  assert.equal(s.player.costs.scan, 2);
  assert.equal(baseMods().costs.scan, 3, 'upgrades must not leak into the defaults');
});

test('every upgrade has text for each level', () => {
  for (const u of UPGRADES) for (let l = 1; l <= u.max; l++) assert.match(upgradeText(u.id, l), /\.$/);
  assert.notEqual(upgradeText('shield', 1), upgradeText('shield', 2));
  assert.ok(UPGRADE.reserve);
});

test('campaigns end', () => {
  for (const d of ['cadet', 'commander', 'admiral']) assert.ok(playCampaign(d, 'commander', () => Math.random() < 0.5).log.length >= 3);
  assert.equal(makeBoard(FULL_FLEET, baseMods(), 10).shots.filter((v) => v === SHOT.ROCK).length, 10);
});
