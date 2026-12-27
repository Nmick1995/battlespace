// Campaign: six missions with a choice of mission before each one and upgrades after each win.
// Holds only plain data, so a campaign in progress can be saved as JSON.
import { baseMods, FULL_FLEET } from './rules.js';

export const STAGES = 6;
export const START_RESERVES = 2;
export const COMPLETE_BONUS = 2000; // score for finishing, plus RESERVE_BONUS per reserve fleet left
export const RESERVE_BONUS = 1000;

// ------------------------------------------------------------------ upgrades
// desc is text, or a function of the level for upgrades that can be taken twice.
// apply(mods, level) edits the player's modifiers. `ship` marks an upgrade to that ship's ability.
export const UPGRADES = [
  { id: 'reactor', name: 'Reactor Boost', max: 2, desc: (l) => `Start each battle with +${2 * l} Energy.`, apply: (m, l) => { m.startEnergy += 2 * l; } },
  { id: 'recycler', name: 'Shot Recycler', max: 1, desc: 'Each hit gives 1 extra Energy.', apply: (m) => { m.hitEnergy += 1; } },
  { id: 'salvage', name: 'Salvage Crew', max: 1, desc: '+3 Energy when you destroy a ship.', apply: (m) => { m.sinkEnergy += 3; } },
  { id: 'shield', name: 'Deflector Shield', max: 2, desc: (l) => `The first ${2 * l} enemy hits in each battle are blocked.`, apply: (m, l) => { m.shield += 2 * l; } },
  { id: 'decoy', name: 'Decoy Buoys', max: 1, desc: '2 decoys are placed on empty cells of your grid. The enemy reads them as ship sections.', apply: (m) => { m.decoys = 2; } },
  { id: 'probe', name: 'Sensor Probes', max: 2, desc: (l) => `${8 * l} empty cells on the enemy grid are revealed at the start of each battle.`, apply: (m, l) => { m.probes += 8 * l; } },
  { id: 'opening', name: 'Opening Salvo', max: 1, desc: 'Fire 4 shots instead of 1 on your first turn.', apply: (m) => { m.openingShots = 4; } },
  { id: 'repair', name: 'Repair Drones', max: 1, desc: 'Every 5 turns, 1 hit section is repaired on a ship that is not destroyed.', apply: (m) => { m.repairEvery = 5; } },
  { id: 'scan2', name: 'Recon Sweep II', max: 1, ship: 'carrier', desc: 'Recon Sweep costs 2 Energy instead of 3 and does not count toward your 1 ability per turn.', apply: (m) => { m.costs.scan -= 1; m.freeScan = true; } },
  { id: 'barrage2', name: 'Plasma Barrage II', max: 1, ship: 'battleship', desc: 'Plasma Barrage hits a 3×3 area (9 cells) instead of 5 cells.', apply: (m) => { m.bigBarrage = true; } },
  { id: 'lance2', name: 'Railgun Lance II', max: 1, ship: 'cruiser', desc: 'Railgun Lance costs 4 Energy instead of 5. The slug stops at the second ship section instead of the first.', apply: (m) => { m.costs.lance -= 1; m.lanceSections = 2; } },
  { id: 'torpedo2', name: 'Void Torpedo II', max: 1, ship: 'frigate', desc: 'Void Torpedo costs 2 Energy instead of 3. On a hit, all 8 surrounding cells are revealed instead of 4.', apply: (m) => { m.costs.torpedo -= 1; m.wideSensors = true; } },
  { id: 'rapid2', name: 'Rapid Fire II', max: 1, ship: 'destroyer', desc: 'Rapid Fire hits 3 cells instead of 2.', apply: (m) => { m.rapidCells = 3; } },
  { id: 'reserve', name: 'Reserve Fleet', max: 1, desc: '+1 reserve fleet.', apply: () => {} },
];
export const UPGRADE = Object.fromEntries(UPGRADES.map((u) => [u.id, u]));
export const upgradeText = (id, level) => (typeof UPGRADE[id].desc === 'function' ? UPGRADE[id].desc(level) : UPGRADE[id].desc);

// ------------------------------------------------------------------ enemy traits
export const TRAITS = [
  { id: 'shielded', name: 'Shielded', desc: 'Your first 2 hits on this fleet are blocked.', apply: (m) => { m.shield += 2; } },
  { id: 'recyclers', name: 'Shot Recyclers', desc: 'The enemy gets 1 extra Energy from each hit.', apply: (m) => { m.hitEnergy += 1; } },
  { id: 'gunners', name: 'Veteran Gunners', desc: 'Enemy Rapid Fire hits 3 cells instead of 2.', apply: (m) => { m.rapidCells = 3; } },
  { id: 'siege', name: 'Siege Batteries', desc: 'Enemy Plasma Barrage hits a 3×3 area (9 cells) instead of 5 cells.', needs: 'battleship', apply: (m) => { m.bigBarrage = true; } },
  { id: 'scouts', name: 'Forward Scouts', desc: 'The enemy starts with 10 empty cells on your grid already revealed.', apply: (m) => { m.probes += 10; } },
  { id: 'escort', name: 'Escort', desc: 'The enemy has 1 extra Destroyer.', fleet: ['destroyer'], apply: () => {} },
];
export const TRAIT = Object.fromEntries(TRAITS.map((t) => [t.id, t]));

// ------------------------------------------------------------------ sector conditions (apply to both fleets)
export const SECTORS = [
  { id: 'clear', name: 'Open Space', desc: 'No special conditions.', apply: () => {} },
  { id: 'asteroids', name: 'Asteroid Field', desc: '10 cells on each grid hold asteroids. Ships cannot be placed there and shots cannot target them.', rocks: 10, apply: () => {} },
  { id: 'nebula', name: 'Nebula', desc: 'Recon Sweep is disabled for both fleets.', apply: (m) => { m.noScan = true; } },
  { id: 'storm', name: 'Ion Storm', desc: 'Neither fleet gains Energy at the start of a turn. Hits give 1 extra Energy.', apply: (m) => { m.turnEnergy = 0; m.hitEnergy += 1; } },
  { id: 'flare', name: 'Solar Flare', desc: 'Both fleets start with 4 more Energy.', apply: (m) => { m.startEnergy += 4; } },
];
export const SECTOR = Object.fromEntries(SECTORS.map((x) => [x.id, x]));

// ------------------------------------------------------------------ missions
const SMALL = ['cruiser', 'frigate', 'destroyer'], MEDIUM = ['battleship', ...SMALL];
const STAGE = [
  { fleet: SMALL, traits: 0 }, { fleet: MEDIUM, traits: 0 }, { fleet: FULL_FLEET, traits: 0 },
  { fleet: FULL_FLEET, traits: 1 }, { fleet: FULL_FLEET, traits: 1 }, { fleet: FULL_FLEET, boss: ['shielded', 'escort'] },
];
const LEVELS = {
  cadet: ['cadet', 'cadet', 'cadet', 'cadet', 'commander', 'commander'],
  commander: ['cadet', 'cadet', 'commander', 'commander', 'commander', 'admiral'],
  admiral: ['commander', 'commander', 'commander', 'admiral', 'admiral', 'admiral'],
};
const COMMANDERS = [
  ['Captain Vosk', 'Captain Irix', 'Captain Dray'], ['Captain Kesh', 'Captain Orr', 'Captain Sael'],
  ['Commodore Thane', 'Commodore Ruul', 'Commodore Vey'], ['Commodore Maro', 'Commodore Iskar', 'Commodore Zeth'],
  ['Vice Admiral Korr', 'Vice Admiral Nyx', 'Vice Admiral Hald'], ['Grand Admiral Xel'],
];

const shuffle = (list) => { const a = list.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };

// Two missions for a stage: a standard one, and a hard one with a better enemy AI, an extra enemy trait
// (two when the AI is already at the top level) and an extra upgrade.
// The last stage has a single mission.
export function missionOptions(stage, difficulty) {
  const st = STAGE[stage], base = LEVELS[difficulty][stage];
  const names = shuffle(COMMANDERS[stage]);
  if (st.boss) return [{ name: names[0], level: base, traits: st.boss.slice(), sector: 'clear', fleet: st.fleet.concat('destroyer'), hard: false, picks: 0 }];
  const sectors = shuffle(SECTORS.map((x) => x.id).filter((id) => stage > 0 || id !== 'storm'));
  return [false, true].map((hard, i) => {
    const pool = shuffle(TRAITS.filter((t) => !t.needs || st.fleet.includes(t.needs)));
    const level = hard ? { cadet: 'commander', commander: 'admiral', admiral: 'admiral' }[base] : base;
    const traits = pool.slice(0, st.traits + (hard ? (level === base ? 2 : 1) : 0)).map((t) => t.id);
    return { name: names[i], level, traits, sector: sectors[i], fleet: st.fleet.concat(...traits.map((t) => TRAIT[t].fleet || [])), hard, picks: hard ? 2 : 1 };
  });
}

// ------------------------------------------------------------------ campaign run
export function newRun(difficulty) {
  return { v: 1, difficulty, stage: 0, reserves: START_RESERVES, upgrades: {}, options: missionOptions(0, difficulty), mission: 0, picks: 0, offer: [], score: 0, wins: 0, losses: 0, status: 'mission' };
}
// status: 'mission' (choosing a mission) | 'upgrade' (choosing upgrades) | 'won' | 'lost'

export function battleSetup(run) {
  const m = run.options[run.mission], sector = SECTOR[m.sector];
  const player = baseMods(), enemy = baseMods();
  sector.apply(player); sector.apply(enemy);
  for (const [id, level] of Object.entries(run.upgrades)) UPGRADE[id].apply(player, level);
  for (const id of m.traits) TRAIT[id].apply(enemy);
  return { mission: m, sector, player, enemy, rocks: sector.rocks || 0 };
}

export function upgradeOffer(run) {
  return shuffle(UPGRADES.filter((u) => (run.upgrades[u.id] || 0) < u.max)).slice(0, 3).map((u) => u.id);
}
export function chooseUpgrade(run, id) {
  run.upgrades[id] = (run.upgrades[id] || 0) + 1;
  if (id === 'reserve') run.reserves++;
  run.picks--;
  run.offer = run.picks > 0 ? upgradeOffer(run) : [];
  if (!run.offer.length) { run.picks = 0; run.status = 'mission'; }
}

// Apply a finished battle to the campaign.
export function finishBattle(run, win, score) {
  run.score += score;
  if (!win) {
    run.losses++;
    if (run.reserves > 0) { run.reserves--; run.options = missionOptions(run.stage, run.difficulty); run.mission = 0; run.status = 'mission'; } else run.status = 'lost';
    return;
  }
  run.wins++;
  const picks = run.options[run.mission].picks;
  if (++run.stage >= STAGES) { run.score += COMPLETE_BONUS + RESERVE_BONUS * run.reserves; run.status = 'won'; return; }
  run.options = missionOptions(run.stage, run.difficulty);
  run.mission = 0;
  run.picks = picks;
  run.offer = upgradeOffer(run);
  run.status = run.offer.length ? 'upgrade' : 'mission';
}
