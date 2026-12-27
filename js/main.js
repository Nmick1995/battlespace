// BattleSpace — game flow, cinematics, input and UI.
import * as THREE from 'three';
import { World, Grid, GRID } from './world.js';
import { FX } from './fx.js';
import { Ship, SHIP_TYPES, CELL, HOVER } from './ships.js';
import { AI } from './ai.js';
import { AudioEngine } from './audio.js';
import { clock, tween, wait, updateTasks, ease, lerp, rand, pick } from './core.js';
import { MODES, ENERGY, ABILITIES, ABILITY, DIRS, FULL_FLEET, shipType, baseMods, barrageCells, adjacentCells, areaOrigin, areaCells, lineCells, battleScore } from './rules.js';
import { SHOT, at, newBoard, aliveShips, fleetDead, isOpen, freeCells, isContact, fits, randomSpot, addRocks, addDecoys, emptyCells, pickCells, resolveAttack, repairSection } from './battle.js';
import { STAGES, UPGRADE, TRAIT, SECTOR, newRun, battleSetup, finishBattle, chooseUpgrade, upgradeText } from './campaign.js';
import { save, persist, recordBattle, recordCampaign, currentRank, rankPoints, totals, resetRecord } from './store.js';

const $ = (id) => document.getElementById(id);
const V = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);
const UP = V(0, 1, 0);
const ROWS = 'ABCDEFGHIJ';
const coord = (r, c) => ROWS[r] + (c + 1);
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : w === w.toUpperCase() ? 'S' : 's'}`;

// ------------------------------------------------------------------ setup
const world = new World($('c'));
const { scene, rig } = world;
const fx = new FX(scene);
const audio = new AudioEngine();
const SET = save.settings;
if (typeof SET.music === 'number') audio.musicVol = SET.music;
if (typeof SET.sfx === 'number') audio.sfxVol = SET.sfx;
function saveSettings() {
  Object.assign(SET, { music: audio.musicVol, sfx: audio.sfxVol, muted: audio.muted, cinematics: S.cinematics, graphics: S.graphics, difficulty: S.difficulty, mode: S.mode });
  persist();
}
world.onResize = (h) => fx.setScale(h);
fx.setScale(innerHeight * world.renderer.getPixelRatio());

const playerGrid = new Grid(scene, V(0, 0, 30), 0x3fc8ff, 'HOME FLEET');
const enemyGrid = new Grid(scene, V(0, 0, -30), 0xff4a5a, 'HOSTILE SECTOR');
playerGrid.group.visible = enemyGrid.group.visible = false;

// targeting reticle
const reticle = new THREE.Group();
{
  const m = new THREE.MeshBasicMaterial({ color: new THREE.Color(4, 2.4, 0.6), toneMapped: false, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending });
  for (const [sx, sz] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
    const a = new THREE.Mesh(new THREE.BoxGeometry(1.2, 0.08, 0.14), m); a.position.set(sx * 1.55, 0, sz * 1.9); reticle.add(a);
    const b = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.08, 1.2), m); b.position.set(sx * 1.9, 0, sz * 1.55); reticle.add(b);
  }
  const ring = new THREE.Mesh(new THREE.RingGeometry(1.0, 1.12, 48, 1, 0, Math.PI * 1.5), m);
  ring.rotation.x = -Math.PI / 2; reticle.add(ring); reticle.userData.ring = ring;
  const dot = new THREE.Mesh(new THREE.CircleGeometry(0.15, 12), m); dot.rotation.x = -Math.PI / 2; reticle.add(dot);
  const beam = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 8, 6, 1, true), new THREE.MeshBasicMaterial({ color: new THREE.Color(3, 1.6, 0.4), transparent: true, opacity: 0.5, blending: THREE.AdditiveBlending, depthWrite: false }));
  beam.position.y = 4; reticle.add(beam);
  reticle.visible = false;
  scene.add(reticle);
}

// ------------------------------------------------------------------ state
const S = {
  state: 'splash', // splash | menu | placing | player | busy | over
  difficulty: 'commander',
  mode: 'tactical', // tactical | salvo | classic
  cinematics: 'key', // all | key (first use of each attack, destroyed ships) | off
  graphics: 'standard', // low | standard | high
  seen: new Set(), // attacks already shown as a full cinematic this battle
  run: save.run && save.run.v === 1 ? save.run : null, // campaign in progress
  setup: null, // campaign mission being fought (null in a quick battle)
  mods: { player: baseMods(), enemy: baseMods() },
  battle: false, // true from ENGAGE until the battle ends
  energy: { player: 0, enemy: 0 },
  sel: { ability: null, dir: 0, queue: [] }, // current targeting choice
  abilityUsed: false, // one ability per turn
  scans: [], // Recon Sweep results still shown on the hostile grid
  helpAb: null,
  view: 'fleet',
  cine: false,
  skip: false,
  slowmo: 1,
  player: null, enemy: null, ai: null,
  place: { idx: 0, vertical: false, ghost: null, hover: null },
  stats: { shots: 0, hits: 0, turns: 0, enemyShots: 0, enemyHits: 0 },
  parade: [],
};
const DIFFS = ['cadet', 'commander', 'admiral'];
if (DIFFS.includes(SET.difficulty)) S.difficulty = SET.difficulty;
if (MODES.some((m) => m.id === SET.mode)) S.mode = SET.mode;
if (['all', 'key', 'off'].includes(SET.cinematics)) S.cinematics = SET.cinematics;
if (['low', 'standard', 'high'].includes(SET.graphics)) S.graphics = SET.graphics;
if (S.graphics !== 'standard') world.setQuality(S.graphics);
if (SET.muted) audio.toggleMute();
// Rules in force for this battle: campaign missions always use Tactical rules.
const mode = () => (S.setup ? 'tactical' : S.mode);
const modeName = () => (S.setup ? 'CAMPAIGN' : MODES.find((m) => m.id === S.mode).name);
const threat = () => (S.setup ? S.setup.mission.level : S.difficulty);
const fast = () => S.cinematics !== 'all';

// ------------------------------------------------------------------ menu fleet (background of the main menu)
function buildParade() {
  const layout = [['carrier', 0, 0, 0], ['battleship', -9, 3, 7], ['cruiser', 10, -2, 9], ['frigate', -8, -4, -11], ['destroyer', 8, 4, -13]];
  for (const [id, x, y, z] of layout) {
    const s = new Ship(SHIP_TYPES.find((t) => t.id === id), 'player', fx);
    s.root.position.set(x, y + 20, z + 400);
    s.root.rotation.y = Math.PI / 2;
    scene.add(s.root);
    S.parade.push(s);
  }
  const e = new Ship(SHIP_TYPES[1], 'enemy', fx);
  e.root.position.set(-60, 5, 200); e.root.rotation.y = -Math.PI / 2 + 0.3; e.root.scale.setScalar(1.3);
  scene.add(e.root); S.parade.push(e);
}
function setParade(v) { for (const s of S.parade) s.root.visible = v; }

const fade = document.createElement('div');
Object.assign(fade.style, { position: 'fixed', inset: 0, background: '#000', opacity: 0, pointerEvents: 'none', zIndex: 9, transition: 'opacity 0.35s' });
document.body.appendChild(fade);

let menuShot = -1;
function menuCamera(t) {
  const P = V(0, 20, 400);
  const T = 10, n = Math.floor(t / T) % 4, k = (t % T) / T;
  if (n !== menuShot) { menuShot = n; }
  if (k > 0.965) fade.style.opacity = 1; else if (k > 0.02) fade.style.opacity = 0;
  rig.sway = 0.4;
  switch (n) {
    case 0: // low pass along the carrier hull
      rig.set(P.clone().add(V(lerp(7, 3.5, k), lerp(-1.5, 0.8, k), lerp(16, -12, k))), P.clone().add(V(0, 0.5, lerp(0, -18, k))), 38);
      break;
    case 1: { // wide orbit of the formation
      const a = 0.9 + k * 0.7;
      rig.set(P.clone().add(V(Math.cos(a) * 46, 14 - k * 6, Math.sin(a) * 46)), P.clone().add(V(0, 0, -2)), 45);
      break;
    }
    case 2: // battleship turrets close-up
      rig.set(P.clone().add(V(lerp(-4, -5.5, k), lerp(6.5, 4.5, k), lerp(12, 2, k))), P.clone().add(V(-9, 3.4, lerp(4, -2, k))), 34);
      break;
    case 3: // from ahead, fleet with the gas giant behind — no: fleet heading toward planet, view from behind-high
      rig.set(P.clone().add(V(lerp(18, 8, k), lerp(9, 6, k), lerp(46, 34, k))), P.clone().add(V(-4, 0, -30)), 42);
      break;
  }
}

function menuDust() {
  // space dust streaming past the moving fleet
  const P = V(0, 20, 400);
  for (let i = 0; i < 3; i++) {
    const p = P.clone().add(V(rand(-40, 40), rand(-20, 20), rand(-70, -40)));
    fx.add.spawn(p, V(0, 0, rand(50, 80)), 1.6, rand(0.1, 0.25), 0.1, new THREE.Color(0.5, 0.7, 1), new THREE.Color(0.2, 0.3, 0.5), 0.6, 0);
  }
}

// ------------------------------------------------------------------ views
// Phones held sideways show the ability bar as a column on the right (same query in style.css).
const SIDE_BAR = matchMedia('(max-height: 480px) and (min-width: 560px)');
// Smallest zoom-out that keeps the grid and its labels between the side panels.
function fit() {
  const side = SIDE_BAR.matches;
  const width = (el) => (el.offsetParent !== null && (side || innerWidth > 900) ? el.offsetWidth + 18 : 0);
  const left = width($('fleetPanel')), right = Math.max(width($(side ? 'tactical' : 'enemyPanel')), width($('placement')));
  const avail = Math.max(240, innerWidth - 2 * Math.max(left, right));
  return Math.max(1, (46 * innerHeight / (0.9326 * avail) + 13.2) / 55);
}
function viewFor(which) {
  const g = which === 'fleet' ? playerGrid : enemyGrid;
  // with the tactical bar on screen, pull back and aim lower so the bar does not cover the bottom rows
  // (on narrow windows the bar sits higher, above the log, so it needs more room)
  const bar = S.battle && mode() !== 'classic' && !SIDE_BAR.matches ? (innerWidth <= 1520 ? 2 : 1) : 0, k = fit() * [1, 1.1, 1.2][bar];
  return { pos: g.center.clone().add(V(0, 44 * k, 33 * k)), look: g.center.clone().add(V(0, 0, SIDE_BAR.matches ? 1.5 : [-1.5, 5, 9][bar])), fov: 50 };
}
// Every camera move takes ownership of the rig; older moves still running become no-ops.
rig.token = 0;
function camTween(dur, fn, e = ease.inOut) {
  const id = ++rig.token;
  rig.follow = null;
  return tween(dur, (k, p) => { if (rig.token === id) fn(k, p); }, e);
}
function camFollow(f) { ++rig.token; rig.follow = f; }
function goView(which, dur = 1.4) {
  S.view = which;
  drawMap();
  const v = viewFor(which);
  const p0 = rig.pos.clone(), l0 = rig.look.clone(), f0 = rig.fov;
  return camTween(dur, (k) => { rig.pos.lerpVectors(p0, v.pos, k); rig.look.lerpVectors(l0, v.look, k); rig.fov = lerp(f0, v.fov, k); });
}

// ------------------------------------------------------------------ UI helpers
function setCine(on) {
  S.cine = on;
  document.body.classList.toggle('cine', on);
  const a0 = world.cine.uniforms.amount.value;
  tween(0.8, (k) => { world.cine.uniforms.amount.value = lerp(a0, on ? 1 : 0, k); });
  if (!on) { $('caption').classList.remove('show'); rig.sway = 1; }
  else rig.sway = 0.25;
}
function caption(small, big, enemy = false) {
  const c = $('caption');
  c.classList.toggle('enemy', enemy);
  $('capSmall').textContent = small; $('capBig').textContent = big;
  c.classList.remove('show'); void c.offsetWidth; c.classList.add('show');
}
function announce(text, cls) {
  const a = $('annText');
  $('announce').classList.toggle('small', !S.cine); // outside cinematics, keep clear of the grid
  a.className = 'ann-text'; a.textContent = text; void a.offsetWidth;
  a.classList.add(cls, 'go');
}
function flashScreen(v = 1, dur = 0.6) { tween(dur, (k) => { world.cine.uniforms.flash.value = v * (1 - k); }, ease.out); }
function log(msg, cls = '') { const d = document.createElement('div'); d.textContent = msg; d.className = cls; $('log').prepend(d); while ($('log').children.length > 12) $('log').lastChild.remove(); }
function banner(text, sub, enemy = false) { $('turnBanner').textContent = text; $('turnSub').textContent = sub; $('turnBanner').classList.toggle('enemy', enemy); }

function renderPanels() {
  if (!S.player) return;
  const row = (s, known) => {
    const sunk = s.hits.size === s.len;
    const pips = Array.from({ length: s.len }, (_, i) => `<span class="${known ? (s.hits.has(i) ? 'hit' : '') : sunk ? 'hit' : 'unk'}"></span>`).join('');
    return `<div class="ship-row ${sunk ? 'sunk' : ''}"><div><span class="nm">${s.type.name}</span>${known || sunk ? `<span class="cls">${s.name}</span>` : ''}</div><div class="pips">${pips}</div></div>`;
  };
  $('fleetList').innerHTML = S.player.ships.map((s) => row(s, true)).join('');
  $('enemyList').innerHTML = S.enemy.ships.map((s) => row(s, false)).join('');
  const st = S.stats, m = S.mods.enemy;
  const energy = mode() === 'tactical' ? `<span>ENEMY ENERGY</span><b>${S.energy.enemy}/${m.maxEnergy}</b>` : '';
  const shield = (b) => (b.shield ? `<b title="Hits that will still be blocked">SHIELD ${b.shield}</b>` : '');
  $('fleetHead').innerHTML = `YOUR FLEET${S.battle ? shield(S.player) : ''}`;
  $('enemyHead').innerHTML = `HOSTILE FLEET${S.battle ? shield(S.enemy) : ''}`;
  const where = S.setup ? `<span>MISSION</span><b>${S.run.stage + 1}/${STAGES}</b>` : `<span>MODE</span><b>${modeName()}</b>`;
  $('stats').innerHTML = `<span>TURN</span><b>${st.turns}</b><span>HITS</span><b>${st.hits}/${st.shots}</b><span>ACCURACY</span><b>${st.shots ? Math.round((st.hits / st.shots) * 100) : 0}%</b>${energy}${where}<span>THREAT</span><b>${threat().toUpperCase()}</b>`;
  const effects = S.setup ? [S.setup.sector, ...S.setup.mission.traits.map((t) => TRAIT[t])].filter((x) => x.id !== 'clear') : [];
  $('effects').innerHTML = effects.map((x) => `<div title="${x.desc}"><b>${x.name.toUpperCase()}</b><span>${x.desc}</span></div>`).join('');
  drawMap();
  renderTactical();
}

// Small 2D map of the grid that is not on screen: yours while you aim, the hostile one while the enemy fires.
const MAP_COL = { line: 'rgba(120,220,255,0.18)', ship: '#45d6ff', hit: '#ff4a5a', wreck: '#7a2a32', miss: 'rgba(150,200,225,0.55)', rock: '#6d6157', decoy: '#4fe0b0', contact: '#ffb347' };
function drawMap() {
  const box = $('mapBox'), show = S.battle && !!S.player && !!S.enemy;
  box.classList.toggle('hidden', !show);
  if (!show) return;
  const own = S.view === 'target', b = own ? S.player : S.enemy, cv = $('map'), g = cv.getContext('2d'), u = cv.width / 10;
  $('mapHead').textContent = own ? 'YOUR GRID' : 'HOSTILE GRID';
  box.classList.toggle('red', !own);
  g.clearRect(0, 0, cv.width, cv.height);
  g.strokeStyle = MAP_COL.line; g.lineWidth = 1; g.beginPath();
  for (let i = 0; i <= 10; i++) { const p = Math.min(cv.width - 0.5, Math.round(i * u) + 0.5); g.moveTo(p, 0); g.lineTo(p, cv.height); g.moveTo(0, p); g.lineTo(cv.width, p); }
  g.stroke();
  const fill = (r, c, col, pad) => { g.fillStyle = col; g.fillRect(c * u + pad, r * u + pad, u - 2 * pad, u - 2 * pad); };
  const dot = (r, c, col, rad) => { g.fillStyle = col; g.beginPath(); g.arc((c + 0.5) * u, (r + 0.5) * u, u * rad, 0, 7); g.fill(); };
  for (let r = 0; r < 10; r++) for (let c = 0; c < 10; c++) {
    const k = at(r, c), v = b.shots[k], ship = b.occ[k] >= 0 ? b.ships[b.occ[k]] : null;
    if (v === SHOT.ROCK) dot(r, c, MAP_COL.rock, 0.36);
    else if (v === SHOT.HIT) fill(r, c, ship.hits.size === ship.len ? MAP_COL.wreck : MAP_COL.hit, u * 0.12);
    else if (own && ship) fill(r, c, MAP_COL.ship, u * 0.12);
    else if (own && b.decoys.has(k)) dot(r, c, MAP_COL.decoy, 0.28);
    else if (v === SHOT.MISS || v === SHOT.CLEAR) dot(r, c, MAP_COL.miss, 0.13);
    else if (!own && enemyGrid.markerAt(r, c, 'contact')) dot(r, c, MAP_COL.contact, 0.28);
  }
}

// ------------------------------------------------------------------ dialogs
function closeModal() { $('modal').classList.remove('show'); $('modalBody').innerHTML = ''; }
function openSettings() { renderPanel($('modalBody'), 'settings'); $('modalButtons').innerHTML = '<button class="hbtn" data-m="0">CLOSE</button>'; $('modal').classList.add('show'); S.modalDone = null; }
// Yes/no question in the game's own dialog.
function ask(text, yes) {
  return new Promise((done) => {
    $('modalBody').innerHTML = `<div class="box"><p>${text}</p></div>`;
    $('modalButtons').innerHTML = `<button class="hbtn" data-m="0">CANCEL</button><button class="hbtn fire" data-m="1">${yes}</button>`;
    $('modal').classList.add('show');
    S.modalDone = done;
  });
}
function answerModal(v) { const f = S.modalDone; S.modalDone = null; closeModal(); if (f) f(v); }
$('modal').addEventListener('click', (e) => {
  const b = e.target.closest('[data-m]');
  if (b) { audio.sfx('click'); answerModal(b.dataset.m === '1'); } else if (e.target === $('modal')) answerModal(false);
});

// ------------------------------------------------------------------ menu
const option = (key, cur, list) => `<span class="opt">${list.map(([v, l]) => `<button data-set="${key}" data-v="${v}" class="${v === cur ? 'on' : ''}">${l}</button>`).join('')}</span>`;
const CINE_HELP = { all: 'Every shot is shown as a full cinematic.', key: 'Full cinematics for destroyed ships and the first use of each attack in a battle. Other shots are quick.', off: 'All shots are quick. No cinematics.' };
const GFX_HELP = { low: '75% resolution, no shadows.', standard: 'Standard resolution with shadows.', high: 'Full display resolution with shadows.' };
const PANELS = {
  settings: () => `<div class="box"><h3>SETTINGS</h3>
    <label>MUSIC <input type="range" min="0" max="1" step="0.05" value="${audio.musicVol}" id="volMusic"></label>
    <label>EFFECTS <input type="range" min="0" max="1" step="0.05" value="${audio.sfxVol}" id="volSfx"></label>
    <label>SOUND ${option('muted', audio.muted ? 'off' : 'on', [['on', 'ON'], ['off', 'OFF']])}</label>
    <label>CINEMATICS ${option('cinematics', S.cinematics, [['all', 'ALL'], ['key', 'KEY MOMENTS'], ['off', 'OFF']])}</label>
    <p class="fine">${CINE_HELP[S.cinematics]} Hold Space to fast-forward.</p>
    <label>GRAPHICS ${option('graphics', S.graphics, [['low', 'LOW'], ['standard', 'STANDARD'], ['high', 'HIGH']])}</label>
    <p class="fine">${GFX_HELP[S.graphics]}</p></div>`,
  briefing: () => `<div class="box"><h3>BRIEFING</h3>
    <p>Each side places 5 ships on a 10×10 grid, horizontally or vertically. Ships cannot overlap. Enemy ships stay hidden until they are destroyed.</p>
    <ul><li><b>Carrier</b> · 5 sections</li><li><b>Battleship</b> · 4 sections</li><li><b>Cruiser</b> · 3 sections</li><li><b>Stealth Frigate</b> · 3 sections</li><li><b>Destroyer</b> · 2 sections</li></ul>
    <p style="margin-top:8px">Players take turns firing at cells on the other grid. Each shot is reported as a hit or a miss. A ship is destroyed when every section is hit. Destroy all 5 enemy ships to win.</p>
    <p><b class="amber">Campaign</b>: 6 battles in a row against stronger fleets. Choose an upgrade after each win. A lost battle uses a reserve fleet. With none left, the campaign ends.</p>
    <p><b class="amber">Quick battle</b>: a single battle. Battle mode sets how many shots you get per turn and whether ship abilities are available.</p></div>`,
  mode: () => `<div class="box"><h3>BATTLE MODE</h3><ul>
    ${MODES.map((m) => `<li class="${m.id === S.mode ? 'sel' : ''}"><b>${m.name}</b> · ${m.desc}</li>`).join('')}</ul>
    <h3 style="margin-top:14px">TACTICAL ABILITIES</h3>
    <p>You start with ${ENERGY.start} Energy. +${ENERGY.perTurn} at the start of each of your turns, +${ENERGY.perHit} for each hit. Maximum ${ENERGY.max}. 1 ability per turn. An ability is lost when its ship is destroyed. The enemy has the same abilities.</p>
    <ul class="abl">${ABILITIES.map((a) => `<li><b>${a.name}</b> · ${shipType(a.ship).name} · ${a.cost} Energy<br>${a.desc}</li>`).join('')}</ul></div>`,
  record: () => {
    const rank = currentRank(), pts = rankPoints(), t = totals();
    const rows = [];
    for (const m of [{ id: 'campaign', name: 'CAMPAIGN' }, ...MODES]) for (const d of DIFFS) {
      const e = save.record[`${m.id}:${d}`];
      if (e && e.played) rows.push(`<tr><td>${m.name} · ${d.toUpperCase()}</td><td>${e.wins}/${e.played}</td><td>${e.bestScore.toLocaleString()}</td><td>${e.bestStreak}</td><td>${e.fewestShots || '–'}</td></tr>`);
    }
    return `<div class="box"><h3>SERVICE RECORD</h3>
    <p>Rank: <b class="amber">${rank.name.toUpperCase()}</b> · ${plural(pts, 'rank point')}${rank.next ? ` · ${rank.next.at - pts} more for ${rank.next.name}` : ''}</p>
    <p>Battles: ${t.played} · Wins: ${t.wins} · Campaigns completed: ${t.campaigns}${t.campaignBest ? ` · Best campaign score: ${t.campaignBest.toLocaleString()}` : ''}</p>
    ${rows.length ? `<table class="rec"><tr><th>MODE · THREAT</th><th>WINS</th><th>BEST SCORE</th><th>BEST STREAK</th><th>FEWEST SHOTS</th></tr>${rows.join('')}</table>` : '<p>No battles finished yet.</p>'}
    <p class="fine">Rank points per win: Cadet 1, Commander 2, Admiral 3. Completing a campaign gives 3 times as many.<br>Win score: 100 per intact section you keep + 20 per accuracy point + 25 per turn under 60. Loss score: 30 per enemy section hit. Commander ×1.5, Admiral ×2.</p>
    ${t.played ? '<span class="opt"><button id="btnResetRecord">RESET RECORD</button></span>' : ''}</div>`;
  },
  difficulty: () => `<div class="box"><h3>THREAT LEVEL</h3><ul>
    <li><b>CADET</b> — undisciplined fire, follows up on hits.</li>
    <li><b>COMMANDER</b> — methodical hunt &amp; target doctrine.</li>
    <li><b>ADMIRAL</b> — probabilistic fleet analysis. Merciless.</li></ul>
    <p class="fine">In a campaign, the threat level is set when the campaign starts and decides the enemy AI in each mission.</p></div>`,
};
function renderPanel(el, name) {
  el.innerHTML = PANELS[name]();
  if (name === 'settings') {
    $('volMusic').oninput = (e) => audio.setMusicVolume(+e.target.value);
    $('volMusic').onchange = saveSettings;
    $('volSfx').oninput = (e) => { audio.setSfxVolume(+e.target.value); };
    $('volSfx').onchange = () => { audio.sfx('laser'); saveSettings(); };
    el.querySelectorAll('[data-set]').forEach((b) => (b.onclick = () => {
      const { set: key, v } = b.dataset;
      if (key === 'muted') { if (audio.muted !== (v === 'off')) audio.toggleMute(); }
      else S[key] = v;
      if (key === 'graphics') world.setQuality(v);
      saveSettings(); renderPanel(el, 'settings'); audio.sfx('click');
    }));
  }
  if (name === 'record' && $('btnResetRecord')) {
    $('btnResetRecord').onclick = async () => {
      audio.sfx('click');
      if (!(await ask('Delete your service record? This resets your rank and all best scores.', 'DELETE RECORD'))) return;
      resetRecord(); showPanel('record'); renderRank();
    };
  }
}
const showPanel = (name) => renderPanel($('menuPanel'), name);
function renderRank() {
  const t = totals();
  $('rankLine').textContent = `RANK: ${currentRank().name.toUpperCase()} · ${plural(t.wins, 'WIN')}`;
}

document.querySelectorAll('.mbtn').forEach((b) => b.addEventListener('mouseenter', () => audio.sfx('hover')));
$('menu').addEventListener('click', (e) => {
  const b = e.target.closest('[data-act]');
  if (!b) return;
  audio.sfx('click');
  const act = b.dataset.act;
  if (act === 'campaign') openCampaign();
  if (act === 'play') startGame();
  if (act === 'difficulty') {
    S.difficulty = DIFFS[(DIFFS.indexOf(S.difficulty) + 1) % 3];
    $('diffLabel').textContent = S.difficulty.toUpperCase();
    saveSettings();
    showPanel('difficulty');
  }
  if (act === 'mode') {
    S.mode = MODES[(MODES.findIndex((m) => m.id === S.mode) + 1) % MODES.length].id;
    $('modeLabel').textContent = modeName();
    saveSettings();
    showPanel('mode');
  }
  if (act === 'record') showPanel('record');
  if (act === 'settings') showPanel('settings');
  if (act === 'briefing') showPanel('briefing');
});

// The parade of ships behind the menus.
function showBackdrop() {
  $('hud').classList.add('hidden');
  $('gameover').classList.remove('show');
  playerGrid.group.visible = enemyGrid.group.visible = false;
  reticle.visible = false;
  world.setSector('clear');
  setParade(true);
}
function showMenu() {
  S.state = 'menu';
  showBackdrop();
  $('campaign').classList.remove('show');
  $('campaignLabel').innerHTML = S.run ? `CONTINUE CAMPAIGN: <b>${Math.min(S.run.stage + 1, STAGES)}/${STAGES}</b>` : 'CAMPAIGN';
  $('diffLabel').textContent = S.difficulty.toUpperCase();
  $('modeLabel').textContent = modeName();
  renderRank();
  if ($('menuPanel').querySelector('.rec, .fine')) showPanel('record');
  $('menu').classList.add('show');
  requestAnimationFrame(() => $('menu').classList.add('visible'));
  audio.playMusic('menu');
}

// ------------------------------------------------------------------ campaign screens
const AI_TEXT = { cadet: 'Cadet', commander: 'Commander', admiral: 'Admiral' };
const fleetText = (ids) => { const n = {}; for (const id of ids) n[id] = (n[id] || 0) + 1; return SHIP_TYPES.filter((t) => n[t.id]).map((t) => (n[t.id] > 1 ? `${n[t.id]} ${t.name}s` : t.name)).join(', '); };
function saveRun() { save.run = S.run; persist(); }

function openCampaign() {
  if (!S.run) { S.run = newRun(S.difficulty); saveRun(); }
  S.state = 'menu';
  $('menu').classList.remove('show', 'visible');
  showBackdrop();
  audio.playMusic('menu');
  renderCampaign();
  $('campaign').classList.add('show');
}
function renderCampaign() {
  const run = S.run, over = run.status === 'won' || run.status === 'lost';
  $('campHead').textContent = over ? (run.status === 'won' ? 'CAMPAIGN COMPLETE' : 'CAMPAIGN LOST') : run.status === 'upgrade' ? 'CHOOSE AN UPGRADE' : `MISSION ${run.stage + 1} OF ${STAGES}`;
  $('campSub').textContent = run.status === 'upgrade' ? (run.picks > 1 ? `${run.picks} upgrades left to choose. They last for the rest of the campaign.` : 'It lasts for the rest of the campaign.')
    : run.status === 'won' ? 'You won all 6 missions.' : run.status === 'lost' ? `You lost mission ${run.stage + 1} with no reserve fleets left.`
      : run.stage === STAGES - 1 ? 'Final mission.' : 'Choose a mission. Hard missions have a stronger enemy and give 2 upgrades.';
  $('campTrack').innerHTML = Array.from({ length: STAGES }, (_, i) => `<span class="${i < run.stage ? 'done' : i === run.stage && !over ? 'cur' : ''}">${i + 1}</span>`).join('');
  const owned = Object.entries(run.upgrades);
  $('campInfo').innerHTML = `<div class="camp-stats"><div>THREAT LEVEL<b>${run.difficulty.toUpperCase()}</b></div><div>RESERVE FLEETS<b>${run.reserves}</b></div><div>SCORE<b>${run.score.toLocaleString()}</b></div></div>
    <h3>UPGRADES</h3>${owned.length ? `<ul>${owned.map(([id, l]) => `<li><b>${UPGRADE[id].name}${UPGRADE[id].max > 1 ? ` ${l}/${UPGRADE[id].max}` : ''}</b><br>${upgradeText(id, l)}</li>`).join('')}</ul>` : '<p>None yet. Win a mission to choose one.</p>'}`;
  let cards = '';
  if (run.status === 'mission') cards = run.options.map((m, i) => {
    const sec = SECTOR[m.sector], tag = run.options.length === 1 ? 'FINAL' : m.hard ? 'HARD' : 'STANDARD';
    return `<button class="card${m.hard ? ' hard' : ''}" data-mission="${i}"><span class="tag">${tag}</span><h4>${m.name}</h4>
      <dl><dt>ENEMY AI</dt><dd>${AI_TEXT[m.level]}</dd><dt>ENEMY FLEET</dt><dd>${m.fleet.length} ships: ${fleetText(m.fleet)}</dd>
      <dt>SECTOR</dt><dd><b>${sec.name}</b>${sec.id === 'clear' ? '' : `<br>${sec.desc}`}</dd>
      ${m.traits.length ? `<dt>ENEMY TRAITS</dt><dd>${m.traits.map((t) => `<b>${TRAIT[t].name}</b><br>${TRAIT[t].desc}`).join('<br>')}</dd>` : ''}
      <dt>REWARD</dt><dd class="amber">${m.picks ? plural(m.picks, 'upgrade') : 'Campaign complete'}</dd></dl><span class="go">START MISSION</span></button>`;
  }).join('');
  if (run.status === 'upgrade') cards = run.offer.map((id) => {
    const u = UPGRADE[id], l = run.upgrades[id] || 0;
    return `<button class="card upgrade" data-upgrade="${id}"><span class="tag">${u.ship ? shipType(u.ship).name.toUpperCase() : 'FLEET'}</span><h4>${u.name}${u.max > 1 ? ` ${l + 1}/${u.max}` : ''}</h4><p>${upgradeText(id, l + 1)}${l ? ` (Now: level ${l}.)` : ''}</p><span class="go">CHOOSE</span></button>`;
  }).join('');
  if (over) cards = `<div class="card result"><dl><dt>MISSIONS WON</dt><dd>${run.wins} of ${STAGES}</dd><dt>BATTLES LOST</dt><dd>${run.losses}</dd><dt>UPGRADES CHOSEN</dt><dd>${owned.reduce((a, [, l]) => a + l, 0)}</dd><dt>FINAL SCORE</dt><dd class="amber">${run.score.toLocaleString()}${run.newBest ? ' · New best campaign score' : ''}</dd></dl></div>`;
  $('campCards').innerHTML = cards;
  $('campCards').querySelectorAll('.card').forEach((b) => b.addEventListener('mouseenter', () => audio.sfx('hover')));
  $('btnAbandon').textContent = over ? 'NEW CAMPAIGN' : 'ABANDON CAMPAIGN';
}
$('campCards').addEventListener('click', (e) => {
  const b = e.target.closest('button.card');
  if (!b || S.state !== 'menu') return;
  if (b.dataset.upgrade) { chooseUpgrade(S.run, b.dataset.upgrade); saveRun(); audio.sfx('upgrade'); renderCampaign(); return; }
  audio.sfx('click');
  S.run.mission = +b.dataset.mission;
  saveRun();
  startGame(battleSetup(S.run));
});
$('btnAbandon').onclick = async () => {
  audio.sfx('click');
  const over = S.run.status === 'won' || S.run.status === 'lost';
  if (over) { S.run = null; openCampaign(); return; }
  if (!(await ask('Abandon this campaign? Your upgrades and campaign score will be lost.', 'ABANDON CAMPAIGN'))) return;
  S.run = null; saveRun(); showMenu();
};
$('btnCampMenu').onclick = () => {
  audio.sfx('click');
  if (S.run.status === 'won' || S.run.status === 'lost') { S.run = null; saveRun(); }
  showMenu();
};

// ------------------------------------------------------------------ game setup
function cleanupGame() {
  for (const side of [S.player, S.enemy]) if (side) for (const s of side.ships) s.dispose();
  if (S.place.ghost) { S.place.ghost.dispose(); S.place.ghost = null; }
  S.player = S.enemy = null;
  playerGrid.clearMarkers(); enemyGrid.clearMarkers();
  playerGrid.setHover(null); enemyGrid.setHover(null);
  fx.clear();
  $('log').innerHTML = '';
  // reset leftover UI from the previous engagement
  $('fleetList').innerHTML = ''; $('enemyList').innerHTML = ''; $('stats').innerHTML = '';
  $('annText').className = 'ann-text';
  $('caption').classList.remove('show');
  S.armed = -1;
  S.battle = false;
  S.setup = null;
  S.mods = { player: baseMods(), enemy: baseMods() };
  S.seen.clear();
  $('mapBox').classList.add('hidden'); $('effects').innerHTML = '';
  $('fleetHead').textContent = 'YOUR FLEET'; $('enemyHead').textContent = 'HOSTILE FLEET';
  S.scans = [];
  S.sel = { ability: null, dir: 0, queue: [] };
  S.abilityUsed = false;
  playerGrid.setTiles('scan', null);
  renderTactical();
}

// setup: a campaign mission from battleSetup(), or null for a quick battle.
async function startGame(setup = null) {
  if (S.state !== 'menu' && S.state !== 'over') return;
  S.state = 'busy';
  cleanupGame();
  if (setup) { S.setup = setup; S.mods = { player: setup.player, enemy: setup.enemy }; }
  $('menu').classList.remove('visible');
  fade.style.opacity = 1;
  await wait(0.5);
  $('menu').classList.remove('show');
  $('campaign').classList.remove('show');
  setParade(false);
  S.player = newBoard(); S.enemy = newBoard();
  if (setup) {
    world.setSector(setup.mission.picks ? setup.sector.id : 'boss');
    for (const [b, grid] of [[S.player, playerGrid], [S.enemy, enemyGrid]]) for (const p of addRocks(b, setup.rocks)) { const m = pick(world.asteroidMeshes); grid.addRock(p.r, p.c, m.geometry, m.material); }
  }
  S.ai = new AI(threat(), S.mods.enemy);
  S.stats = { shots: 0, hits: 0, turns: 0, enemyShots: 0, enemyHits: 0 };
  S.energy = { player: 0, enemy: 0 };
  for (const side of ['player', 'enemy']) gainEnergy(side, S.mods[side].startEnergy);
  // hostile fleet: placed at random, cloaked
  randomFleet(S.enemy, 'enemy', setup ? setup.mission.fleet : FULL_FLEET);
  for (const s of S.enemy.ships) { s.root.visible = false; scene.add(s.root); }
  playerGrid.group.visible = enemyGrid.group.visible = true;
  audio.playMusic('battle');
  // establishing shot: sweep in from high above
  rig.set(V(-70, 110, 120), V(0, 0, 0), 50);
  fade.style.opacity = 0;
  $('hud').classList.remove('hidden');
  $('placement').classList.remove('hidden');
  $('enemyPanel').classList.add('hidden');
  banner('DEPLOY YOUR FLEET', setup ? `Mission ${S.run.stage + 1} of ${STAGES} · ${setup.mission.name}` : 'Place all 5 ships on your grid');
  S.state = 'busy';
  audio.sfx('whoosh');
  await goView('fleet', 2.6);
  beginPlacement();
}

function cellsFor(type, r, c, vertical, faction, flip = false) {
  const cells = [];
  for (let i = 0; i < type.len; i++) {
    if (vertical) cells.push(faction === 'player' ? { r: r + type.len - 1 - i, c } : { r: r + i, c });
    else cells.push(flip ? { r, c: c + type.len - 1 - i } : { r, c: c + i });
  }
  return cells;
}
function addShip(board, ship, cells, grid) {
  ship.place(cells, (r, c) => grid.cellToWorld(r, c));
  const idx = board.ships.length;
  board.ships.push(ship);
  for (const { r, c } of cells) board.occ[r * 10 + c] = idx;
}
// Place the given ships at random. The board must hold no ships yet.
function randomFleet(board, faction, ids) {
  const grid = faction === 'player' ? playerGrid : enemyGrid;
  let plan = null;
  while (!plan) { // asteroids can leave no room for the last ship: start over
    const trial = { occ: board.occ.slice(), shots: board.shots };
    plan = [];
    for (const id of ids) {
      const type = shipType(id), p = randomSpot(trial, type.len);
      if (!p) { plan = null; break; }
      const cells = cellsFor(type, p.r, p.c, p.vertical, faction, faction === 'enemy' && Math.random() < 0.5);
      for (const { r, c } of cells) trial.occ[at(r, c)] = 0;
      plan.push([type, cells]);
    }
  }
  for (const [type, cells] of plan) {
    const s = new Ship(type, faction, fx);
    if (board.ships.some((o) => o.type === type)) s.name = 'Cinderfang';
    addShip(board, s, cells, grid);
    scene.add(s.root);
  }
}
// Remove the player's ships but keep the asteroids.
function clearFleet() {
  for (const s of S.player.ships) s.dispose();
  S.player.ships.length = 0;
  S.player.occ.fill(-1);
}

// ------------------------------------------------------------------ placement
function beginPlacement() {
  S.state = 'placing';
  S.place.vertical = true;
  nextPlacement();
}
function nextPlacement() {
  const P = S.place;
  if (P.ghost) { P.ghost.dispose(); P.ghost = null; }
  P.idx = SHIP_TYPES.findIndex((t) => !S.player.ships.some((s) => s.type === t));
  renderPlaceList();
  renderPanels();
  $('btnEngage').disabled = P.idx >= 0;
  if (P.idx < 0) { playerGrid.setHover(null); return; }
  P.ghost = new Ship(SHIP_TYPES[P.idx], 'player', fx);
  P.ghost.setOpacity(0.45);
  P.ghost.root.visible = false;
  scene.add(P.ghost.root);
  updateGhost();
}
function renderPlaceList() {
  $('placeHelp').innerHTML = S.place.idx < 0 ? '<b>CLICK</b> a ship on the grid to move it' : '<b>CLICK</b> place · <b>R</b> / <b>RIGHT-CLICK</b> rotate';
  $('placeList').innerHTML = SHIP_TYPES.map((t, i) => {
    const done = S.player.ships.some((s) => s.type === t);
    return `<div class="place-item ${i === S.place.idx ? 'cur' : ''} ${done ? 'done' : ''}" data-i="${i}"><span>${t.name.toUpperCase()}</span><small>${'■'.repeat(t.len)}</small></div>`;
  }).join('');
  $('placeList').querySelectorAll('.place-item').forEach((el) => (el.onclick = () => {
    const t = SHIP_TYPES[+el.dataset.i];
    removePlayerShip(t);
    audio.sfx('click');
    nextPlacementFor(+el.dataset.i);
  }));
}
function nextPlacementFor(i) {
  const P = S.place;
  if (P.ghost) { P.ghost.dispose(); P.ghost = null; }
  P.idx = i; renderPlaceList(); renderPanels();
  $('btnEngage').disabled = true;
  P.ghost = new Ship(SHIP_TYPES[i], 'player', fx); P.ghost.setOpacity(0.45); P.ghost.root.visible = false; scene.add(P.ghost.root);
  updateGhost();
}
function removePlayerShip(type) {
  const B = S.player, i = B.ships.findIndex((s) => s.type === type);
  if (i < 0) return;
  B.ships[i].dispose(); B.ships.splice(i, 1);
  B.occ.fill(-1);
  B.ships.forEach((s, k) => s.cells.forEach(({ r, c }) => (B.occ[r * 10 + c] = k)));
}
function ghostCells() {
  const P = S.place; if (!P.hover || P.idx < 0) return null;
  const t = SHIP_TYPES[P.idx];
  let { r, c } = P.hover;
  if (P.vertical) r = Math.min(r, GRID - t.len); else c = Math.min(c, GRID - t.len);
  return { cells: cellsFor(t, r, c, P.vertical, 'player'), r, c };
}
function updateGhost() {
  const P = S.place, g = ghostCells();
  if (!P.ghost) return;
  if (!g) { P.ghost.root.visible = false; playerGrid.setHover(null); return; }
  const ok = fits(S.player, g.cells);
  P.ghost.place(g.cells, (r, c) => playerGrid.cellToWorld(r, c));
  P.ghost.root.visible = true;
  const t = SHIP_TYPES[P.idx];
  playerGrid.setHover({ r: g.r, c: g.c }, P.vertical ? 1 : t.len, P.vertical ? t.len : 1, ok ? new THREE.Color(0.15, 1.1, 0.45) : new THREE.Color(1.6, 0.12, 0.08));
}
function placeCurrent() {
  const P = S.place, g = ghostCells();
  if (!g) return;
  if (!fits(S.player, g.cells)) { audio.sfx('error'); return; }
  const s = new Ship(SHIP_TYPES[P.idx], 'player', fx);
  addShip(S.player, s, g.cells, playerGrid);
  scene.add(s.root);
  materialize(s);
  audio.sfx('place');
  nextPlacement();
}
function materialize(s) {
  s.setOpacity(0);
  const p = s.root.getWorldPosition(V());
  fx.ring(p.clone().setY(0.2), new THREE.Color(0.6, 2.5, 4), s.len * CELL * 0.7, 0.8, { thick: 0.05 });
  fx.sparks(p, 30, 8, new THREE.Color(1, 3, 5), 0.6, 0.2);
  tween(0.6, (k) => s.setOpacity(k)).then(() => s.setOpacity(1));
}
function rotatePlacement() { S.place.vertical = !S.place.vertical; audio.sfx('rotate'); updateGhost(); }

$('btnRandom').onclick = () => {
  if (S.state !== 'placing') return;
  audio.sfx('click');
  clearFleet();
  randomFleet(S.player, 'player', FULL_FLEET);
  S.player.ships.forEach(materialize);
  audio.sfx('place');
  nextPlacement();
};
$('btnRotate').onclick = () => { if (S.state === 'placing') rotatePlacement(); };
$('btnClear').onclick = () => { if (S.state !== 'placing') return; audio.sfx('click'); clearFleet(); nextPlacement(); };
$('btnEngage').onclick = () => { if (S.state === 'placing' && S.place.idx < 0) { audio.sfx('click'); engage(); } };

async function engage() {
  S.state = 'busy';
  $('placement').classList.add('hidden');
  $('enemyPanel').classList.remove('hidden');
  playerGrid.setHover(null);
  renderPanels();
  S.battle = true;
  startEffects();
  renderPanels();
  log(S.setup ? `Mission ${S.run.stage + 1} of ${STAGES}. Sector: ${S.setup.sector.name}.` : `All 5 ships placed. Battle mode: ${modeName()}.`, 'you');
  announce('ENGAGE', 'sunk');
  audio.sfx('alarm');
  await wait(1.2);
  playerTurn();
}

// Campaign effects that apply once, when the battle starts.
function startEffects() {
  const { player, enemy } = S.mods;
  S.player.shield = player.shield; S.enemy.shield = enemy.shield;
  S.player.shots.forEach((v, k) => { if (v === SHOT.ROCK) S.ai.noteClear(Math.floor(k / 10), k % 10); });
  for (const p of addDecoys(S.player, player.decoys)) {
    playerGrid.addDecoy(p.r, p.c);
    log(`Decoy placed at ${coord(p.r, p.c)}.`, 'you');
  }
  for (const p of emptyCells(S.player, enemy.probes)) S.ai.noteClear(p.r, p.c);
  const seen = emptyCells(S.enemy, player.probes);
  for (const p of seen) clearCell(p.r, p.c);
  if (seen.length) log(`Sensor Probes: ${plural(seen.length, 'empty cell')} revealed on the hostile grid.`, 'you');
  if (enemy.probes) log(`Forward Scouts: the enemy knows ${enemy.probes} empty cells on your grid.`);
}

// ------------------------------------------------------------------ turns
const shipById = (b, id) => b.ships.find((s) => s.type.id === id && s.hits.size < s.len) || b.ships.find((s) => s.type.id === id);
const hasAbility = (b, a) => b.ships.some((s) => s.type.id === a.ship && s.hits.size < s.len);
const lineLabel = (line) => (line[0].r === line[1].r ? `row ${ROWS[line[0].r]}` : `column ${line[0].c + 1}`);
const lineName = (line) => lineLabel(line).toUpperCase();
const cost = (id) => S.mods.player.costs[id];
function gainEnergy(side, n) { if (mode() === 'tactical') S.energy[side] = Math.min(S.mods[side].maxEnergy, S.energy[side] + n); }

// Ability text with campaign upgrades applied.
function abilityDesc(a) {
  const m = S.battle ? S.mods.player : baseMods();
  switch (a.id) {
    case 'scan': return a.desc + (m.freeScan ? ' Does not count toward your 1 ability per turn.' : '');
    case 'barrage': return m.bigBarrage ? 'Fire at a 3×3 area (9 cells).' : a.desc;
    case 'lance': return m.lanceSections > 1 ? 'Fire down a full row or column. The slug stops at the second intact ship section. Every empty cell it passes is marked as a miss.' : a.desc;
    case 'torpedo': return m.wideSensors ? 'Fire at 1 cell. On a hit, the 8 surrounding cells are revealed as ship or empty.' : a.desc;
    case 'rapid': return `Fire at ${m.rapidCells} cells of your choice.`;
  }
  return a.desc;
}

// How many cells the player picks before firing. 1 means a click fires at once.
function queueSize() {
  if (!S.player || !S.enemy) return 1;
  const ab = S.sel.ability, m = S.mods.player;
  const want = ab === 'rapid' ? m.rapidCells : ab ? 1 : mode() === 'salvo' ? aliveShips(S.player).length : S.stats.turns === 1 ? m.openingShots : 1;
  return Math.max(1, Math.min(want, freeCells(S.enemy)));
}
function turnHint() {
  const n = queueSize();
  if (n > 1) return `Select ${plural(n, 'cell')} on the hostile grid, then press FIRE`;
  if (mode() === 'tactical') return 'Select a cell on the hostile grid to fire, or choose an ability';
  return 'Select a cell on the hostile grid to fire';
}

// Repair Drones: swap the damaged model for a fresh one and re-apply the damage that is left.
async function repairTurn() {
  const x = repairSection(S.player);
  if (!x) return;
  const old = x.ship, s = new Ship(old.type, 'player', fx);
  s.name = old.name; s.hits = old.hits; s.phase = old.phase;
  s.place(old.cells, (r, c) => playerGrid.cellToWorld(r, c));
  for (const i of s.hits) s.damage(i, { silent: true });
  S.player.ships[S.player.ships.indexOf(old)] = s;
  old.dispose();
  scene.add(s.root);
  const m = playerGrid.markerAt(x.r, x.c, 'hit');
  if (m) playerGrid.disposeMarker(m);
  S.ai.noteRepair(x.r, x.c);
  playerGrid.addContact(x.r, x.c); // the enemy still knows this position
  const p = playerGrid.cellToWorld(x.r, x.c, HOVER);
  fx.ring(p, new THREE.Color(0.5, 3.6, 1.6), 3.4, 1, { thick: 0.07 });
  fx.sparks(p, 24, 6, new THREE.Color(1, 4, 2), 0.7, 0.2);
  audio.sfx('repair');
  announce(`SECTION REPAIRED AT ${coord(x.r, x.c)}`, 'miss');
  log(`Repair Drones: section ${coord(x.r, x.c)} of ${s.name} repaired.`, 'you');
  renderPanels();
  await wait(0.9);
}

async function playerTurn() {
  if (S.state === 'over') return;
  const m = S.mods.player;
  S.stats.turns++;
  gainEnergy('player', m.turnEnergy);
  S.sel.ability = null; S.sel.queue = [];
  S.abilityUsed = false;
  banner('YOUR TURN', turnHint());
  renderPanels();
  if (m.repairEvery && S.stats.turns % m.repairEvery === 0) await repairTurn();
  await goView('target', fast() ? 0.7 : 1.5);
  if (S.state === 'over') return;
  S.state = 'player';
  renderTactical();
}

// Put the hit or miss marker for a resolved cell on the grid. Safe to call twice.
function markCell(grid, { r, c, res }) {
  const contact = grid.markerAt(r, c, 'contact');
  if (res.blocked) { if (!contact) grid.addContact(r, c); return; }
  if (contact) grid.disposeMarker(contact);
  const decoy = grid.markerAt(r, c, 'decoy');
  if (decoy) grid.disposeMarker(decoy);
  if (grid.markerAt(r, c, res.hit ? 'hit' : 'miss')) return;
  if (res.hit) { const m = grid.addHit(r, c); if (grid === playerGrid) m.userData.fill.material.opacity = 0.25; }
  else grid.addMiss(r, c);
}
// Sensors showed this hostile cell is empty: mark it so it cannot be targeted.
function clearCell(r, c) {
  const k = at(r, c);
  if (S.enemy.shots[k]) return;
  S.enemy.shots[k] = SHOT.CLEAR;
  enemyGrid.addMiss(r, c, true);
}
// Make sure every resolved cell shows its marker and damage even if a cinematic was cut short.
function settle(results, onPlayer) {
  const grid = onPlayer ? playerGrid : enemyGrid;
  for (const x of results) {
    markCell(grid, x);
    if (x.res.hit && !x.res.ship.sunk) x.res.ship.damage(x.res.seg, { silent: !onPlayer });
  }
}

function attackLog(who, act, results) {
  const ab = ABILITY[act.type], n = (k) => results.filter((x) => x.res[k]).length;
  const hits = n('hit'), blocked = n('blocked'), decoys = n('decoy'), misses = results.length - hits - blocked - decoys;
  const verb = who === 'You' ? 'fire' : 'fires';
  if (act.type === 'lance') {
    const met = results.filter((x) => x.res.hit || x.res.blocked || x.res.decoy).map((x) => `${x.res.hit ? 'HIT' : x.res.blocked ? 'BLOCKED' : 'decoy hit'} at ${coord(x.r, x.c)}`);
    return `${who} ${verb} ${ab.name} down ${lineLabel(act.line)}: ${met.join(', ') || 'no hit'}`;
  }
  if (results.length === 1) {
    const x = results[0];
    const target = x.res.hit ? (who === 'You' ? 'HIT' : `HIT on ${x.res.ship.name}`) : x.res.blocked ? (who === 'You' ? 'BLOCKED. A ship section is there.' : `BLOCKED by ${x.res.ship.name}`) : x.res.decoy ? 'decoy hit' : 'miss';
    return `${who} ${verb} ${ab ? ab.name + ' ' : ''}at ${coord(x.r, x.c)}: ${target}`;
  }
  const parts = [plural(hits, 'hit')];
  if (blocked) parts.push(`${blocked} blocked`);
  if (decoys) parts.push(plural(decoys, 'decoy'));
  parts.push(`${misses} ${misses === 1 ? 'miss' : 'misses'}`);
  return `${who} ${verb} ${ab ? ab.name : `a salvo of ${results.length}`}: ${parts.join(', ')}`;
}

// Void Torpedo hit: show whether each surrounding untargeted cell holds a ship section.
function sensorReveal(r, c, byPlayer) {
  const board = byPlayer ? S.enemy : S.player, grid = byPlayer ? enemyGrid : playerGrid;
  const wide = S.mods[byPlayer ? 'player' : 'enemy'].wideSensors;
  let found = 0;
  for (const p of adjacentCells(r, c, wide)) {
    if (board.shots[at(p.r, p.c)]) continue;
    const ship = isContact(board, p.r, p.c);
    if (ship) found++;
    fx.ring(grid.cellToWorld(p.r, p.c, 0.3), ship ? new THREE.Color(3.5, 2, 0.4) : new THREE.Color(0.6, 2.2, 3.2), 2.6, 0.9, { thick: 0.09 });
    if (byPlayer) {
      if (!ship) clearCell(p.r, p.c);
      else if (!grid.markerAt(p.r, p.c, 'contact')) grid.addContact(p.r, p.c);
    } else if (ship) S.ai.noteContact(p.r, p.c);
    else S.ai.noteClear(p.r, p.c);
  }
  audio.sfx('ping');
  log(byPlayer ? `Torpedo sensors: ${plural(found, 'intact ship section')} next to ${coord(r, c)}.` : `Enemy torpedo sensors: ${plural(found, 'contact')} on your grid next to ${coord(r, c)}.`, byPlayer ? 'you' : '');
}

function scanFx(grid, o, hostile) {
  const p = grid.cellToWorld(o.r + 1, o.c + 1, 0.4);
  const col = hostile ? new THREE.Color(4, 0.7, 0.5) : new THREE.Color(3.2, 2, 0.5);
  fx.ring(p, col, CELL * 2.8, 1.2, { thick: 0.05 });
  fx.ring(p, col, CELL * 1.7, 0.8, { thick: 0.1, opacity: 0.6 });
  fx.sprite(p, col, CELL * 3.2, 0.8, 1.3, 0.3);
}

// Recon Sweep: count intact sections in a 3×3 area. Does not end the turn.
function playerScan(r, c) {
  S.energy.player -= cost('scan');
  if (!S.mods.player.freeScan) S.abilityUsed = true;
  S.sel.ability = null; S.sel.queue = [];
  const o = areaOrigin(r, c), cells = areaCells(r, c);
  const count = cells.filter((p) => isContact(S.enemy, p.r, p.c)).length;
  scanFx(enemyGrid, o, false);
  audio.sfx('scan');
  if (count) S.scans.push({ cells, left: count, marker: enemyGrid.addScan(o.r, o.c, count) });
  else for (const p of cells) clearCell(p.r, p.c);
  announce(count ? `${plural(count, 'SECTION')} DETECTED` : 'AREA CLEAR', 'miss');
  log(`Recon Sweep ${coord(o.r, o.c)}–${coord(o.r + 2, o.c + 2)}: ${plural(count, 'intact ship section')} detected.`, 'you');
  banner('YOUR TURN', turnHint());
  renderPanels();
}
// Keep scan frames current: the count drops as you hit sections inside, and an area with 0 left is cleared.
function updateScans() {
  S.scans = S.scans.filter((s) => {
    const left = s.cells.filter((p) => isContact(S.enemy, p.r, p.c)).length;
    if (left === 0) for (const p of s.cells) clearCell(p.r, p.c);
    if (left === 0 || !s.cells.some(isOpen(S.enemy))) { enemyGrid.disposeMarker(s.marker); return false; }
    if (left !== s.left) { s.left = left; enemyGrid.setScanCount(s.marker, left); }
    return true;
  });
}
async function enemyScan(cell) {
  S.energy.enemy -= S.mods.enemy.costs.scan;
  const o = areaOrigin(cell.r, cell.c), cells = areaCells(cell.r, cell.c);
  const count = cells.filter((p) => isContact(S.player, p.r, p.c)).length;
  S.ai.noteScan(cells, count);
  scanFx(playerGrid, o, true);
  audio.sfx('scan');
  playerGrid.setTiles('scan', cells, new THREE.Color(2.4, 0.3, 0.25));
  announce('ENEMY RECON SWEEP', 'lost');
  log(`Enemy Recon Sweep ${coord(o.r, o.c)}–${coord(o.r + 2, o.c + 2)}: ${plural(count, 'contact')} on your grid.`);
  renderPanels();
  await wait(fast() ? 1.1 : 1.8);
  playerGrid.setTiles('scan', null);
}

function hideTargeting() {
  reticle.visible = false;
  enemyGrid.setHover(null); enemyGrid.setTiles('pattern', null); enemyGrid.setTiles('queue', null);
  $('cursorTag').style.display = 'none';
}

// A click on a hostile cell during the player's turn.
function targetClick({ r, c }) {
  const ab = S.sel.ability, k = at(r, c), open = isOpen(S.enemy);
  if (ab === 'scan') { playerScan(r, c); return; }
  if (ab === 'barrage') {
    const cells = barrageCells(r, c, S.mods.player).filter(open);
    if (!cells.length) { audio.sfx('error'); return; }
    playerAttack({ type: 'barrage', cells, cell: { r, c } }); return;
  }
  if (ab === 'lance') {
    const line = lineCells(r, c, S.sel.dir);
    if (!line.some(open)) { audio.sfx('error'); return; }
    playerAttack({ type: 'lance', line }); return;
  }
  const need = queueSize();
  if (need > 1) {
    const q = S.sel.queue, i = q.findIndex((p) => p.r === r && p.c === c);
    if (i >= 0) { q.splice(i, 1); audio.sfx('rotate'); }
    else if (S.enemy.shots[k] || q.length >= need) { audio.sfx('error'); return; }
    else { q.push({ r, c }); audio.sfx('lock'); }
    renderTactical();
    return;
  }
  if (S.enemy.shots[k]) { audio.sfx('error'); return; }
  playerAttack({ type: ab === 'torpedo' ? 'torpedo' : 'shot', cells: [{ r, c }] });
}
function fireQueue() {
  if (S.state !== 'player' || S.cine) return;
  const need = queueSize();
  if (need < 2 || S.sel.queue.length !== need) { if (need > 1) audio.sfx('error'); return; }
  audio.sfx('click');
  playerAttack({ type: S.sel.ability === 'rapid' ? 'rapid' : 'salvo', cells: S.sel.queue.slice() });
}
function selectAbility(id) {
  if (S.state !== 'player' || mode() !== 'tactical' || S.cine) return;
  const a = ABILITY[id];
  if (S.sel.ability === id) { S.sel.ability = null; audio.sfx('click'); }
  else if (abilityBlock(a)) { audio.sfx('error'); S.helpAb = id; renderTactical(); return; }
  else { S.sel.ability = id; audio.sfx('select'); if (S.view !== 'target') goView('target', 1); }
  S.sel.queue = [];
  renderTactical();
}
function cancelAbility() {
  if (S.state !== 'player' || (!S.sel.ability && !S.sel.queue.length)) return;
  S.sel.ability = null; S.sel.queue = [];
  audio.sfx('click');
  renderTactical();
}
function rotateLance() { S.sel.dir = (S.sel.dir + 1) % DIRS.length; audio.sfx('rotate'); }

// Why an ability cannot be used right now ('' when it can).
function abilityBlock(a) {
  if (!hasAbility(S.player, a)) return `${shipType(a.ship).name} destroyed.`;
  if (a.id === 'scan' && S.mods.player.noScan) return 'Disabled in this sector.';
  if (S.abilityUsed) return 'You already used an ability this turn.';
  if (S.energy.player < cost(a.id)) return `Needs ${cost(a.id)} Energy. You have ${S.energy.player}.`;
  return '';
}
function renderTactical() {
  const el = $('tactical');
  const show = S.battle && mode() !== 'classic' && !!S.player && S.state !== 'over';
  el.classList.toggle('hidden', !show);
  if (!show) return;
  const mine = S.state === 'player', tac = mode() === 'tactical';
  const need = queueSize(), q = S.sel.queue.length;
  $('energy').classList.toggle('hidden', !tac);
  $('abilities').classList.toggle('hidden', !tac);
  if (tac) {
    const e = S.energy.player, max = S.mods.player.maxEnergy;
    $('energy').innerHTML = `<span>ENERGY</span><div class="epips">${Array.from({ length: max }, (_, i) => `<i class="${i < e ? 'on' : ''}"></i>`).join('')}</div><b>${e}/${max}</b>`;
    $('abilities').innerHTML = ABILITIES.map((a, i) => {
      const lost = !hasAbility(S.player, a), off = !mine || !!abilityBlock(a);
      const up = S.setup && Object.keys(S.run.upgrades).some((u) => UPGRADE[u].ship === a.ship);
      return `<button class="abtn${S.sel.ability === a.id ? ' on' : ''}${off ? ' off' : ''}${lost ? ' lost' : ''}" data-ab="${a.id}"><i>${i + 1}</i><span class="an">${a.name.toUpperCase()}${up ? ' II' : ''}</span><span class="as">${shipType(a.ship).name.toUpperCase()}${lost ? ' DESTROYED' : ''}</span><b>${cost(a.id)}</b></button>`;
    }).join('');
  }
  const fire = $('btnFire');
  fire.classList.toggle('hidden', !(mine && need > 1));
  fire.disabled = q !== need;
  fire.textContent = `FIRE ${q}/${need}`;
  $('btnLanceRotate').classList.toggle('hidden', !(mine && S.sel.ability === 'lance'));
  renderTacHelp();
}
// One line of help: the hovered or selected ability, else the rule for this mode.
function renderTacHelp() {
  const mine = S.state === 'player', tac = mode() === 'tactical', need = queueSize(), m = S.mods.player;
  const a = ABILITY[S.helpAb] || ABILITY[S.sel.ability];
  let help;
  if (a) {
    const block = S.sel.ability === a.id ? '' : mine ? abilityBlock(a) : '';
    help = `<b>${a.name.toUpperCase()}</b> · ${cost(a.id)} Energy · ${abilityDesc(a)}${a.id === 'rapid' ? ' Press FIRE or Enter when all are selected.' : ''}${a.id === 'lance' ? ' Press R to change direction.' : ''}${block ? ` <em>${block}</em>` : ''}`;
  } else if (!mine) help = 'Enemy turn.';
  else if (need > 1) help = `Select ${plural(need, 'cell')}, then press FIRE or Enter. Click a selected cell to remove it.${tac ? ' Or choose an ability instead.' : ''}`;
  else if (tac) help = `${m.turnEnergy ? `+${m.turnEnergy} Energy at the start of your turn, +` : 'No Energy at the start of a turn. +'}${m.hitEnergy} for each hit. 1 ability per turn. Keys 1–5 select an ability, Esc cancels.`;
  $('tacHelp').innerHTML = help;
}

// Full cinematic or the quick version seen from the current view?
function wantCine(side, type) {
  if (S.cinematics !== 'key') return S.cinematics === 'all';
  const k = `${side}:${type}`;
  if (S.seen.has(k)) return false;
  S.seen.add(k);
  return true;
}

async function finishSinks(results, enemyShips) {
  for (const x of results) {
    if (!x.res.sunk) continue;
    const ship = x.res.ship;
    await (S.cinematics === 'off' ? quickSink : sinkCinematic)(ship, enemyShips).catch(cineFailed);
    if (enemyShips) {
      for (const cell of ship.cells) { const m = enemyGrid.markerAt(cell.r, cell.c, 'hit'); if (m) m.userData.fill.material.color.setRGB(1.2, 0.4, 0.05); }
      log(`Enemy ${ship.type.name} "${ship.name}" destroyed.`, 'sunk');
    } else {
      const ab = mode() === 'tactical' ? ABILITIES.find((a) => a.ship === ship.type.id) : null;
      log(`${ship.name} destroyed.${ab ? ` ${ab.name} is no longer available.` : ''}`, 'sunk');
    }
    renderPanels();
  }
}

async function playerAttack(act) {
  if (S.state !== 'player') return;
  S.state = 'busy';
  hideTargeting();
  const ab = ABILITY[act.type], m = S.mods.player;
  if (ab) { S.energy.player -= cost(ab.id); S.abilityUsed = true; }
  S.sel.ability = null; S.sel.queue = []; S.helpAb = null;
  renderTactical();
  const results = resolveAttack(S.enemy, act, m);
  const hits = results.filter((x) => x.res.hit).length;
  // a lance is one slug: it counts as one shot however many cells it crosses
  S.stats.shots += act.type === 'lance' ? 1 : results.length;
  S.stats.hits += act.type === 'lance' ? Math.min(1, hits) : hits;
  gainEnergy('player', hits * m.hitEnergy + results.filter((x) => x.res.sunk).length * m.sinkEnergy);
  if (!wantCine('player', act.type)) await quickAttack(act, results, true).catch(cineFailed);
  else if (results.length === 1 && act.type !== 'lance') await firingCinematic(results[0], ab ? { shooter: shipById(S.player, ab.ship), label: ab.name.toUpperCase() } : {}).catch(cineFailed);
  else await volleyCinematic(act, results).catch(cineFailed);
  settle(results, false);
  log(attackLog('You', act, results), hits ? 'hit' : 'you');
  if (act.type === 'torpedo' && results[0].res.hit) sensorReveal(results[0].r, results[0].c, true);
  updateScans();
  renderPanels();
  await finishSinks(results, true);
  if (fleetDead(S.enemy)) return gameOver(true);
  enemyTurn();
}

async function enemyTurn() {
  if (S.state === 'over') return;
  const m = S.mods.enemy, open = isOpen(S.player);
  banner('ENEMY TURN', 'The enemy is firing on your grid', true);
  gainEnergy('enemy', m.turnEnergy);
  renderPanels();
  await goView('fleet', fast() ? 0.7 : 1.3);
  audio.sfx('alarm');
  await wait(fast() ? 0.2 : 0.5 + rand(0, 0.5));
  if (S.state === 'over') return;
  const abilities = ABILITIES.filter((a) => hasAbility(S.enemy, a) && !(a.id === 'scan' && m.noScan)).map((a) => a.id);
  let act = S.ai.plan({ mode: mode(), energy: S.energy.enemy, abilities, shots: mode() === 'salvo' ? aliveShips(S.enemy).length : 1 });
  if (act.type === 'scan') { await enemyScan(act.cell); act = { type: 'shot', cells: S.ai.chooseMany(1) }; }
  if (act.type === 'barrage') act.cells = barrageCells(act.cell.r, act.cell.c, m);
  if (act.type !== 'lance') {
    // never fire at a closed cell, whatever the AI believes
    act.cells = act.cells.filter(open);
    if (!act.cells.length) act = { type: 'shot', cells: pickCells(1, (r, c) => open({ r, c })) };
  }
  const ab = ABILITY[act.type];
  if (ab) S.energy.enemy -= m.costs[ab.id];
  const results = resolveAttack(S.player, act, m);
  for (const { r, c, res } of results) {
    if (res.blocked) S.ai.noteContact(r, c);
    else S.ai.record(r, c, res.sunk ? 'sunk' : res.hit || res.decoy ? 'hit' : 'miss', res.sunk ? res.ship.cells : null, res.sunk ? res.ship.len : 0);
  }
  const hits = results.filter((x) => x.res.hit).length;
  S.stats.enemyShots += act.type === 'lance' ? 1 : results.length;
  S.stats.enemyHits += act.type === 'lance' ? Math.min(1, hits) : hits;
  gainEnergy('enemy', hits * m.hitEnergy + results.filter((x) => x.res.sunk).length * m.sinkEnergy);
  if (!wantCine('enemy', act.type)) await quickAttack(act, results, false).catch(cineFailed);
  else if (results.length === 1 && act.type !== 'lance') await incomingCinematic(results[0], ab ? ab.name.toUpperCase() : '').catch(cineFailed);
  else await incomingVolley(act, results).catch(cineFailed);
  settle(results, true);
  log(attackLog('Enemy', act, results), hits ? 'hit' : '');
  if (act.type === 'torpedo' && results[0].res.hit) sensorReveal(results[0].r, results[0].c, false);
  renderPanels();
  await finishSinks(results, false);
  if (fleetDead(S.player)) return gameOver(false);
  playerTurn();
}

// ------------------------------------------------------------------ cinematics
// A cinematic must never soft-lock the game: log, restore the camera/HUD, and carry on with the turn.
function cineFailed(err) {
  console.error('Cinematic failed:', err);
  S.slowmo = 1;
  camFollow(null);
  setCine(false);
}

const WEAPON = {
  laser: { n: 6, gap: 0.09, dur: 1.05, s: 0.8, color: 0x55ff77 },
  plasma: { n: 6, gap: 0.13, dur: 1.35, s: 1.1, color: 0xff8a2a },
  railgun: { n: 1, gap: 0, dur: 0.42, s: 1.5, color: 0x88bbff, charge: 1.0 },
  torpedo: { n: 2, gap: 0.4, dur: 1.9, s: 1.2, color: 0xd050ff },
  missile: { n: 8, gap: 0.08, dur: 2.1, s: 0.6, color: 0xffaa55 },
  hostile: { n: 4, gap: 0.16, dur: 1.5, s: 1, color: 0xff3322 },
};

const QUICK_FLIGHT = 0.7;
// quick: no charge-up and a short flight, for shots shown from the tactical view.
function salvo(kind, muzzles, target, { onImpact, onFirst, n, ctrl: path, quick = false }) {
  const W = quick ? { ...WEAPON[kind], charge: 0, gap: 0.07, dur: QUICK_FLIGHT } : WEAPON[kind], count = n || W.n;
  let arrived = 0, resolveAll;
  const all = new Promise((r) => (resolveAll = r));
  (async () => {
    if (W.charge) {
      const m = muzzles[0];
      audio.sfx('railcharge');
      const glow = fx.sprite(m.obj.getWorldPosition(V()), new THREE.Color(1, 2, 4.5), 0.5, W.charge, 5, 1);
      await tween(W.charge, () => {
        const p = m.obj.getWorldPosition(V());
        glow.position.copy(p);
        const off = V().randomDirection().multiplyScalar(rand(1.5, 3));
        fx.add.spawn(p.clone().add(off), off.multiplyScalar(-2.5), 0.4, 0.25, 0.05, new THREE.Color(1.5, 3, 8), new THREE.Color(0.5, 1, 4), 1, 0);
      }, ease.linear);
    }
    for (let i = 0; i < count; i++) {
      const m = muzzles[i % muzzles.length];
      const from = m.obj ? m.obj.getWorldPosition(V()) : m.pos.clone();
      const dir = m.obj ? V(1, 0, 0).transformDirection(m.obj.matrixWorld) : m.dir.clone();
      if (kind === 'missile') dir.set(rand(-0.2, 0.2), 1, rand(-0.2, 0.2)).normalize();
      fx.muzzle(from, dir, W.color, W.s);
      audio.sfx(kind === 'hostile' ? 'plasma' : kind);
      rig.shake(0.18 * W.s);
      if (kind === 'railgun') { fx.ring(from, new THREE.Color(0.7, 1.4, 3), 3, 0.5, { normal: dir, thick: 0.06 }); fx.ring(from.clone().addScaledVector(dir, 2), new THREE.Color(0.4, 0.9, 2), 2.2, 0.6, { normal: dir, thick: 0.05 }); fx.streak(from, new THREE.Color(0.8, 1.4, 3), 30, 0.5, 0.8); rig.shake(1.2); }
      const end = target.clone().add(i === 0 ? V() : V(rand(-0.9, 0.9), rand(-0.3, 0.5), rand(-0.9, 0.9)));
      const dist = from.distanceTo(end);
      const ctrl = path ? path.clone() : from.clone().addScaledVector(dir, dist * (kind === 'missile' ? 0.45 : kind === 'hostile' ? 0.2 : 0.3)).lerp(end, kind === 'railgun' ? 0.5 : 0.05);
      if (kind === 'torpedo') ctrl.add(V(rand(-6, 6), rand(0, 3), 0));
      if (kind === 'missile') ctrl.add(V(rand(-5, 5), 0, rand(-5, 5)));
      const p = fx.fire(kind, from, end, W.dur * rand(0.94, 1.06), {
        ctrl,
        onArrive: (pt) => { onImpact(pt, i); if (++arrived === count) resolveAll(); },
      });
      if (i === 0 && onFirst) onFirst(p);
      if (W.gap) await wait(W.gap);
    }
  })();
  return { all, W };
}

function chooseShooter() {
  const alive = S.player.ships.filter((s) => s.hits.size < s.len);
  const armed = alive.filter((s) => s.guns.some((g) => !g.disabled));
  return pick(armed.length ? armed : alive);
}

// Opening shot of a firing cinematic: swing from a side profile of the ship to a view down its barrels.
function shooterDolly(shooter, toT, side) {
  const center = shooter.root.getWorldPosition(V()), len = shooter.len * CELL;
  const p0 = center.clone().addScaledVector(side, len * 0.5 + 5).addScaledVector(UP, 1.0).addScaledVector(toT, len * 0.25);
  const p1 = center.clone().addScaledVector(toT, -(len * 0.45 + 5)).addScaledVector(side, len * 0.3 + 2.5).addScaledVector(UP, 2.4);
  const l0 = center.clone(), l1 = center.clone().addScaledVector(toT, 13).addScaledVector(UP, 0.5);
  camTween(2.4, (k) => {
    const a = V().lerpVectors(p0, p1, k);
    a.addScaledVector(side, Math.sin(k * Math.PI) * len * 0.25);
    rig.pos.copy(a); rig.look.lerpVectors(l0, l1, k); rig.fov = lerp(42, 38, k);
  }, ease.inOutSine);
}

async function firingCinematic(x, { shooter = chooseShooter(), label = '' } = {}) {
  const { r, c, res } = x;
  setCine(true);
  const target = enemyGrid.cellToWorld(r, c, HOVER);
  shooter.aimAt(target);
  const kind = shooter.type.weapon;
  const center = shooter.root.getWorldPosition(V());
  const toT = target.clone().sub(center).setY(0).normalize();
  const side = V().crossVectors(toT, UP).normalize().multiplyScalar(Math.random() < 0.5 ? 1 : -1);
  caption(`${shooter.type.cls} · ${label || shooter.type.weaponName}`, `${shooter.name.toUpperCase()} — FIRING ON ${coord(r, c)}`);
  audio.sfx('whoosh');

  // Shot 1 — low dramatic dolly alongside the firing ship
  await wait(0.05);
  const muzzles = shooter.muzzles();
  shooterDolly(shooter, toT, side);
  await wait(1.45);

  // Fire!
  let lead = null, cut = false, firstImpact = true;
  const impactCam = target.clone().addScaledVector(toT, -17).addScaledVector(side, 10).addScaledVector(UP, 5);
  const doCut = () => {
    if (cut) return; cut = true;
    const lk = target.clone().addScaledVector(UP, 0.5);
    const end = target.clone().addScaledVector(toT, -13).addScaledVector(side, 7.5).addScaledVector(UP, 3.8);
    rig.set(impactCam, lk, 42);
    camTween(3, (k) => { rig.pos.lerpVectors(impactCam, end, k); rig.look.copy(lk); rig.fov = 42; }, ease.out);
  };
  const { all, W } = salvo(kind, muzzles, target, {
    onFirst: (p) => { lead = p; },
    onImpact: (pt) => {
      doCut();
      impactFx(x, pt, firstImpact, false);
      if (firstImpact) announceResults([x], false);
      firstImpact = false;
    },
  });

  // Shot 2 — chase camera riding behind the lead projectile
  if (W.dur > 0.9) {
    await wait((W.charge || 0) + 0.3);
    if (lead && lead.alive) {
      const smooth = rig.pos.clone();
      camFollow((dt) => {
        if (!lead.alive || cut) return;
        const d = lead.pos.clone().sub(lead.prev); if (d.lengthSq() < 1e-6) return;
        d.normalize();
        const want = lead.pos.clone().addScaledVector(d, -9).addScaledVector(UP, 2.4).addScaledVector(side, 2.4);
        smooth.lerp(want, 1 - Math.exp(-dt * 10));
        rig.pos.copy(smooth); rig.look.copy(lead.pos).addScaledVector(d, 6); rig.fov = 55;
      });
      audio.sfx('whoosh');
      await new Promise((res2) => { const chk = () => (!lead.alive || lead.t > 0.62 ? res2() : setTimeout(chk, 16)); chk(); });
      doCut();
    }
  }
  await all;
  await wait(res.hit ? 1.6 : 1.1);
  shooter.resetAim();
  if (!res.sunk) { setCine(false); }
}

async function incomingCinematic(x, label = '') {
  const { r, c, res } = x;
  setCine(true);
  const target = playerGrid.cellToWorld(r, c, HOVER);
  caption(`WARNING · HOSTILE ${label || 'ORDNANCE'} INBOUND`, `IMPACT PROJECTED AT ${coord(r, c)}`, true);
  audio.sfx('incoming');
  // Camera near the target, looking back toward the incoming fire
  const side = Math.random() < 0.5 ? 1 : -1;
  const cam0 = target.clone().add(V(side * 13, 6, 12)), cam1 = target.clone().add(V(side * 9, 3.8, 8.5));
  const look = target.clone().add(V(-side * 2, 1.5, -8));
  rig.set(cam0, look, 48);
  camTween(3.5, (k) => { rig.pos.lerpVectors(cam0, cam1, k); rig.look.lerpVectors(look, target, Math.min(1, k * 1.3)); }, ease.inOutSine);
  await wait(0.4);
  const origin = { pos: V(rand(-25, 25), rand(18, 30), -95), dir: V(0, -0.1, 1).normalize() };
  let first = true;
  const { all } = salvo('hostile', [origin], target, {
    onImpact: (pt) => {
      impactFx(x, pt, first, true);
      if (first) announceResults([x], true);
      first = false;
    },
  });
  await all;
  await wait(res.hit ? 1.5 : 1.1);
  if (!res.sunk) setCine(false);
}

// ---- multi-cell attacks (Salvo mode and Tactical abilities)
const VOLLEY_N = { laser: 3, plasma: 2, railgun: 1, torpedo: 1, missile: 3 };
const centroid = (pts) => pts.reduce((a, p) => a.add(p), V()).multiplyScalar(1 / pts.length);

// Effects for one resolved cell. `lead` is the first round to land on it; later rounds are lighter.
function impactFx(x, pt, lead, onPlayer) {
  const res = x.res, grid = onPlayer ? playerGrid : enemyGrid;
  if (res.hit) {
    fx.explosion(pt, lead ? 1.2 : 0.5, { noDebris: !lead });
    audio.sfx('explosion', { size: lead ? 1.1 : 0.5 });
    rig.shake(lead ? 1.6 : 0.5);
    if (!lead) return;
    flashScreen(0.15, 0.4);
    if (onPlayer) { fx.shield(res.ship, pt); res.ship.damage(res.seg); }
    else res.ship.damage(res.seg, { silent: true });
    markCell(grid, x);
  } else if (res.blocked) {
    const c = new THREE.Color(0.7, 2.2, 4);
    fx.ring(pt, c, lead ? 3 : 1.4, 0.7, { thick: 0.12, normal: V(0, 0.35, onPlayer ? -1 : 1).normalize() });
    fx.sprite(pt, c, lead ? 5 : 2.5, 0.5, 1.5, 0.8);
    fx.sparks(pt, lead ? 26 : 8, 9, new THREE.Color(1, 2.6, 5), 0.6, 0.2);
    if (!lead) return;
    audio.sfx('shieldhit');
    rig.shake(0.5);
    if (onPlayer) fx.shield(res.ship, pt); else markCell(grid, x);
  } else if (res.decoy) {
    fx.explosion(pt, lead ? 0.7 : 0.35, { noDebris: !lead });
    if (lead) { audio.sfx('explosion', { size: 0.6 }); rig.shake(0.6); markCell(grid, x); }
  } else {
    fx.ripple(pt, lead ? 1 : 0.45);
    if (lead) { audio.sfx('ripple'); markCell(grid, x); }
  }
}

// Railgun Lance: the cells the slug crossed resolve one after another along the line.
async function lanceWake(results, grid, onPlayer) {
  for (const x of results) {
    const pt = grid.cellToWorld(x.r, x.c, HOVER);
    if (x.res.hit || x.res.blocked || x.res.decoy) impactFx(x, pt, true, onPlayer);
    else { fx.ripple(pt, 0.6); audio.sfx('lock'); markCell(grid, x); }
    await wait(0.07);
  }
}

// Headline for an attack. Returns the number of hits.
function announceResults(results, onPlayer) {
  const n = (k) => results.filter((x) => x.res[k]).length;
  const hits = n('hit'), blocked = n('blocked'), decoys = n('decoy'), one = results.length === 1;
  if (hits) announce(onPlayer ? (hits === 1 ? 'HULL BREACH' : `${hits} HULL BREACHES`) : one ? 'DIRECT HIT' : plural(hits, 'HIT'), onPlayer ? 'lost' : 'hit');
  else if (blocked) announce(blocked === 1 ? 'SHOT BLOCKED' : `${blocked} SHOTS BLOCKED`, 'miss');
  else if (decoys) announce('DECOY HIT', 'miss');
  else announce(onPlayer ? 'ENEMY MISSED' : one ? 'MISS' : 'NO HITS', 'miss');
  return hits;
}

// Where a lance slug ends its flight: the last section it met, or past the far edge of the grid.
function lanceEnd(grid, act, results) {
  const last = results[results.length - 1], end = last.res.hit || last.res.blocked || last.res.decoy ? last : act.line[9];
  return grid.cellToWorld(end.r, end.c, HOVER);
}

// Short version of any attack, seen from the tactical view: shots fly in from off screen, no letterbox.
async function quickAttack(act, results, byPlayer) {
  const grid = byPlayer ? enemyGrid : playerGrid;
  const pts = results.map((x) => grid.cellToWorld(x.r, x.c, HOVER));
  const ab = ABILITY[act.type], fleet = aliveShips(S.player);
  const one = byPlayer && ab ? shipById(S.player, ab.ship) : null;
  const origin = { pos: V(rand(-25, 25), rand(18, 30), -95), dir: V(0, -0.1, 1).normalize() };
  if (ab) banner(byPlayer ? ab.name.toUpperCase() : `ENEMY ${ab.name.toUpperCase()}`, byPlayer ? `${one.name} is firing` : 'The enemy is firing on your grid', !byPlayer);
  if (act.type === 'lance') {
    const a = grid.cellToWorld(act.line[0].r, act.line[0].c, HOVER), dir = grid.cellToWorld(act.line[1].r, act.line[1].c, HOVER).sub(a).normalize();
    let wake = null;
    await salvo(byPlayer ? 'railgun' : 'hostile', byPlayer ? one.muzzles() : [origin], lanceEnd(grid, act, results), {
      n: 1, quick: true, ctrl: a.clone().addScaledVector(dir, -14).setY(HOVER + 2.5), onImpact: () => { wake = lanceWake(results, grid, !byPlayer); },
    }).all;
    await wake;
  } else {
    const first = byPlayer && !one ? Math.floor(Math.random() * fleet.length) : 0;
    await Promise.all(results.map((x, j) => (async () => {
      if (j) await wait(j * 0.13);
      const s = one || fleet[(first + j) % fleet.length], kind = byPlayer ? s.type.weapon : 'hostile';
      let lead = true;
      await salvo(kind, byPlayer ? s.muzzles() : [origin], pts[j], {
        n: kind === 'laser' ? 3 : kind === 'railgun' || kind === 'torpedo' ? 1 : 2, quick: true,
        onImpact: (pt) => { impactFx(x, pt, lead, !byPlayer); lead = false; },
      }).all;
    })()));
  }
  const hits = announceResults(results, !byPlayer);
  if (hits) punchIn(centroid(pts.filter((_, j) => results[j].res.hit)));
  await wait(hits ? 0.85 : results.some((x) => x.res.blocked) ? 0.7 : 0.4);
}
// Short push toward a hit and back.
function punchIn(target) {
  const p0 = rig.pos.clone(), l0 = rig.look.clone();
  camTween(0.7, (_, p) => {
    const k = Math.sin(Math.min(1, p * 1.15) * Math.PI) * 0.16;
    rig.pos.lerpVectors(p0, target, k); rig.look.lerpVectors(l0, target, k);
  }, ease.linear);
}

// Ship destruction without a cinematic (Cinematics: Off).
async function quickSink(ship, isEnemy) {
  const center = ship.root.getWorldPosition(V());
  if (isEnemy) {
    ship.root.visible = true;
    audio.sfx('decloak');
    await tween(0.4, (k) => ship.setOpacity(k));
    ship.setOpacity(1);
  }
  for (let i = 0; i < ship.len; i++) fx.explosion(ship.segWorld(i), 0.6, { noSmoke: true, noDebris: true });
  fx.explosion(center, 0.9 + ship.len * 0.12);
  fx.ring(center, new THREE.Color(4, 3, 2), ship.len * 2.5, 1.6, { thick: 0.03 });
  audio.sfx('sink');
  rig.shake(2);
  ship.breakApart();
  announce(`${ship.type.name.toUpperCase()} ${isEnemy ? 'DESTROYED' : 'LOST'}`, isEnemy ? 'sunk' : 'lost');
  await wait(1.5);
}

async function volleyCinematic(act, results) {
  setCine(true);
  const ab = ABILITY[act.type];
  const pts = results.map((x) => enemyGrid.cellToWorld(x.r, x.c, HOVER));
  const C = centroid(pts), R = Math.max(...pts.map((p) => p.distanceTo(C)));
  const fleet = aliveShips(S.player);
  const one = ab ? shipById(S.player, ab.ship) : null; // abilities are fired by one ship, a salvo by the whole fleet
  const shooters = results.map((_, j) => one || fleet[j % fleet.length]);
  shooters.forEach((s, j) => s.aimAt(one ? C : pts[j]));
  const base = one ? one.root.getWorldPosition(V()) : playerGrid.center.clone();
  const toT = C.clone().sub(base).setY(0).normalize();
  const side = V().crossVectors(toT, UP).normalize().multiplyScalar(Math.random() < 0.5 ? 1 : -1);
  if (act.type === 'lance') caption(`${one.type.cls} · ${ab.name.toUpperCase()}`, `${one.name.toUpperCase()} — FIRING DOWN ${lineName(act.line)}`);
  else if (one) caption(`${one.type.cls} · ${ab.name.toUpperCase()}`, `${one.name.toUpperCase()} — FIRING ON ${results.length === 2 ? `${coord(results[0].r, results[0].c)} AND ${coord(results[1].r, results[1].c)}` : plural(results.length, 'CELL')}`);
  else caption('FLEET SALVO', `${plural(fleet.length, 'SHIP')} FIRING ON ${plural(results.length, 'CELL')}`);
  audio.sfx('whoosh');
  await wait(0.05);
  if (one) shooterDolly(one, toT, side);
  else {
    // wide shot from behind the fleet, looking toward the hostile grid
    const p0 = base.clone().addScaledVector(toT, -40).addScaledVector(side, 26).addScaledVector(UP, 17);
    const p1 = base.clone().addScaledVector(toT, -30).addScaledVector(side, 20).addScaledVector(UP, 13);
    const lk = base.clone().addScaledVector(toT, 12).addScaledVector(UP, 1);
    camTween(3.2, (k) => { rig.pos.lerpVectors(p0, p1, k); rig.look.copy(lk); rig.fov = 50; }, ease.inOutSine);
  }
  await wait(one ? 1.45 : 1.1);

  // cut to the target area: far enough back to frame every cell being hit
  let cut = false;
  const doCut = () => {
    if (cut) return; cut = true;
    const d = 13 + R * 1.25, lk = C.clone().addScaledVector(UP, 0.5);
    const from = C.clone().addScaledVector(toT, -d - 4).addScaledVector(side, 8 + R * 0.5).addScaledVector(UP, 5 + R * 0.75);
    const to = C.clone().addScaledVector(toT, -d).addScaledVector(side, 6 + R * 0.4).addScaledVector(UP, 4 + R * 0.65);
    rig.set(from, lk, 44);
    camTween(4, (k) => { rig.pos.lerpVectors(from, to, k); rig.look.copy(lk); rig.fov = 44; }, ease.out);
  };

  if (act.type === 'lance') {
    // the slug swings in from the edge of the grid and finishes its flight along the row or column
    const line = act.line, a = enemyGrid.cellToWorld(line[0].r, line[0].c, HOVER), b = enemyGrid.cellToWorld(line[1].r, line[1].c, HOVER);
    const dir = b.sub(a).normalize(), end = lanceEnd(enemyGrid, act, results);
    let wake = null;
    await salvo('railgun', one.muzzles(), end, {
      ctrl: a.clone().addScaledVector(dir, -14).setY(HOVER + 2.5),
      onImpact: () => { doCut(); wake = lanceWake(results, enemyGrid, false); },
    }).all;
    await wake;
  } else {
    const gap = one ? 0.22 : 0.45;
    const tasks = results.map((x, j) => (async () => {
      await wait(j * gap);
      const s = shooters[j], kind = s.type.weapon;
      let lead = true;
      await salvo(kind, s.muzzles(), pts[j], { n: VOLLEY_N[kind], onImpact: (pt) => { doCut(); impactFx(x, pt, lead, false); lead = false; } }).all;
    })());
    const W = WEAPON[shooters[0].type.weapon];
    await wait((W.charge || 0) + W.dur * 0.55);
    doCut();
    await Promise.all(tasks);
  }
  const hits = announceResults(results, false);
  await wait(hits ? 1.7 : 1.3);
  for (const s of new Set(shooters)) s.resetAim();
  if (!results.some((x) => x.res.sunk)) setCine(false);
}

async function incomingVolley(act, results) {
  setCine(true);
  const ab = ABILITY[act.type];
  const pts = results.map((x) => playerGrid.cellToWorld(x.r, x.c, HOVER));
  const C = centroid(pts), R = Math.max(...pts.map((p) => p.distanceTo(C)));
  caption(`WARNING · HOSTILE ${ab ? ab.name.toUpperCase() : 'SALVO'} INBOUND`, act.type === 'lance' ? `IMPACTS PROJECTED DOWN ${lineName(act.line)}` : `${plural(results.length, 'IMPACT')} PROJECTED`, true);
  audio.sfx('incoming');
  // camera beside the target area, looking back toward the incoming fire
  const side = Math.random() < 0.5 ? 1 : -1, d = 11 + R * 1.15;
  const cam0 = C.clone().add(V(side * (d + 3), 6 + R * 0.6, d + 2)), cam1 = C.clone().add(V(side * d * 0.8, 4.2 + R * 0.5, d * 0.8));
  const look = C.clone().add(V(-side * 2, 1.5, -8));
  rig.set(cam0, look, 48);
  camTween(4, (k) => { rig.pos.lerpVectors(cam0, cam1, k); rig.look.lerpVectors(look, C, Math.min(1, k * 1.3)); }, ease.inOutSine);
  await wait(0.4);
  const origin = { pos: V(rand(-25, 25), rand(18, 30), -95), dir: V(0, -0.1, 1).normalize() };
  if (act.type === 'lance') {
    let wake = null;
    await salvo('hostile', [origin], pts[pts.length - 1], { n: 1, onImpact: () => { wake = lanceWake(results, playerGrid, true); } }).all;
    await wake;
  } else {
    await Promise.all(results.map((x, j) => (async () => {
      await wait(j * 0.3);
      let lead = true;
      await salvo('hostile', [origin], pts[j], { n: 2, onImpact: (pt) => { impactFx(x, pt, lead, true); lead = false; } }).all;
    })()));
  }
  const hits = announceResults(results, true);
  await wait(hits ? 1.6 : 1.2);
  if (!results.some((x) => x.res.sunk)) setCine(false);
}

async function sinkCinematic(ship, isEnemy) {
  setCine(true);
  const center = ship.root.getWorldPosition(V());
  const fwd = V(1, 0, 0).applyQuaternion(ship.root.quaternion).setY(0).normalize();
  const side = V().crossVectors(fwd, UP).normalize();
  const len = ship.len * CELL;
  const dist = len * 0.62 + 6.5;
  const a0 = rand(0, Math.PI * 2);
  caption(isEnemy ? 'TARGET NEUTRALISED' : 'CRITICAL DAMAGE · ABANDON SHIP', `${ship.name.toUpperCase()} · ${ship.type.cls}`, !isEnemy);
  let orbit = 0, zoom = 1;
  camFollow((dt) => {
    orbit += dt * 0.12;
    const a = a0 + orbit;
    const off = fwd.clone().multiplyScalar(Math.cos(a) * dist * zoom).addScaledVector(side, Math.sin(a) * dist * zoom);
    rig.pos.copy(center).add(off).addScaledVector(UP, (2.6 + len * 0.18) * zoom);
    rig.look.copy(center).addScaledVector(UP, 0.3);
  });
  rig.fov = 45;
  // dim this ship's hit markers so the wreck reads clearly
  const grid = isEnemy ? enemyGrid : playerGrid;
  for (const m of grid.markers.children) if (m.userData.kind === 'hit' && ship.cells.some((cl) => grid.cellToWorld(cl.r, cl.c).sub(grid.center).distanceTo(m.position) < 1)) { m.userData.dim = true; m.traverse((o) => { if (o.material) o.material.opacity *= 0.25; }); }
  await wait(0.6);
  if (isEnemy) {
    // decloak
    ship.root.visible = true;
    ship.setOpacity(0);
    audio.sfx('decloak');
    fx.ring(center.clone().setY(0.3), new THREE.Color(4, 0.8, 0.5), len * 0.8, 1.2, { thick: 0.04 });
    for (let i = 0; i < ship.len; i++) fx.sprite(ship.segWorld(i), new THREE.Color(3, 0.6, 0.4), 5, 1.2, 1.2, 0.6);
    await tween(1.3, (k) => ship.setOpacity(k));
    ship.setOpacity(1);
    await wait(0.9);
  } else await wait(0.6);

  // chain of internal detonations
  const order = [...Array(ship.len).keys()].sort(() => Math.random() - 0.5);
  for (const i of order) {
    const p = ship.segWorld(i).add(V(rand(-0.8, 0.8), rand(0, 0.8), rand(-0.8, 0.8)));
    fx.explosion(p, 0.65, { noDebris: true });
    audio.sfx('explosion', { size: 0.6 });
    rig.shake(0.7);
    await wait(rand(0.22, 0.4));
  }
  await wait(0.35);
  // reactor breach
  // pull back just before the reactor goes so the blast fills, not swallows, the frame
  await tween(0.45, (k) => { zoom = 1 + 0.6 * k; }, ease.inOut);
  S.slowmo = 0.3;
  tween(0.9, (k) => { zoom = 1.6 + 0.7 * k; }, ease.out);
  fx.flash(center, 0xffffff, 500, 1.5, 120);
  flashScreen(0.22, 0.7);
  fx.explosion(center, 0.9 + ship.len * 0.15);
  for (let i = 0; i < ship.len; i++) fx.explosion(ship.segWorld(i), 0.45, { noSmoke: true, noDebris: true });
  fx.streak(center, new THREE.Color(1.4, 1.6, 2.4), len * 6, 1.4, 0.7);
  fx.debris(center, 26, 16, 0.4);
  fx.ring(center, new THREE.Color(4, 3, 2), len * 2.5, 2.2, { thick: 0.03 });
  fx.ring(center, new THREE.Color(2, 3, 5), len * 3.2, 2.8, { thick: 0.015, normal: V(0.2, 1, 0.1) });
  fx.sprite(center, new THREE.Color(2.2, 1.8, 1.4), len * 0.8, 0.7, 1.8);
  audio.sfx('sink');
  rig.shake(3);
  ship.breakApart();
  announce(isEnemy ? `${ship.type.name.toUpperCase()} DESTROYED` : `${ship.type.name.toUpperCase()} LOST`, isEnemy ? 'sunk' : 'lost');
  await wait(0.5);
  S.slowmo = 1;
  audio.sfx('rumble', { delay: 0.3 });
  await wait(3.0);
  camFollow(null);
  setCine(false);
}

// ------------------------------------------------------------------ game over
async function gameOver(win) {
  S.state = 'over';
  S.battle = false;
  hideTargeting();
  renderTactical();
  drawMap();
  audio.stinger(win);
  banner(win ? 'VICTORY' : 'DEFEAT', win ? 'The enemy fleet is destroyed' : 'Your fleet is destroyed', !win);
  if (!win) {
    // reveal the surviving hostile vessels
    for (const s of S.enemy.ships) if (s.hits.size < s.len) { s.root.visible = true; s.setOpacity(0.55); }
    await goView('target', 2);
  } else await goView('target', 2);
  const st = S.stats;
  const pct = (h, n) => (n ? Math.round((h / n) * 100) : 0);
  const accuracy = pct(st.hits, st.shots);
  const score = battleScore({
    win, accuracy, turns: st.turns, difficulty: threat(),
    intact: S.player.ships.reduce((a, s) => a + s.len - s.hits.size, 0),
    enemyHit: S.enemy.ships.reduce((a, s) => a + s.hits.size, 0),
  });
  const run = S.setup ? S.run : null;
  const rec = recordBattle({ mode: run ? 'campaign' : S.mode, difficulty: run ? run.difficulty : S.difficulty, win, score, shots: st.shots });
  const stage = run ? run.stage : 0;
  if (run) {
    finishBattle(run, win, score);
    if (run.status === 'won' || run.status === 'lost') run.newBest = recordCampaign(run);
    saveRun();
  }
  const where = run ? `MISSION ${stage + 1} OF ${STAGES}` : `${modeName()} · ${S.difficulty.toUpperCase()}`;
  $('goKicker').textContent = `${win ? `ALL ${S.enemy.ships.length} ENEMY SHIPS DESTROYED` : 'ALL 5 OF YOUR SHIPS DESTROYED'} · ${where}`;
  $('goTitle').textContent = win ? 'VICTORY' : 'DEFEAT';
  $('goTitle').className = 'go-title ' + (win ? 'win' : 'lose');
  $('goStats').innerHTML = `<div>TURNS<b>${st.turns}</b></div><div>SHOTS FIRED<b>${st.shots}</b></div><div>ACCURACY<b>${accuracy}%</b></div><div>ENEMY ACCURACY<b>${pct(st.enemyHits, st.enemyShots)}%</b></div><div>SHIPS REMAINING<b>${aliveShips(S.player).length}</b></div><div>SCORE<b class="score">${score.toLocaleString()}</b></div>`;
  const notes = [];
  if (run && !win) notes.push(run.status === 'lost' ? '<b>NO RESERVE FLEETS LEFT</b>' : `<b>${plural(run.reserves, 'RESERVE FLEET')} LEFT</b>`);
  if (run && win && run.picks) notes.push(`<b>${plural(run.picks, 'UPGRADE')} TO CHOOSE</b>`);
  if (rec.newBest) notes.push('<b>NEW BEST SCORE</b>');
  else notes.push(`BEST SCORE ${rec.entry.bestScore.toLocaleString()}`);
  if (win && rec.entry.streak > 1) notes.push(`WIN STREAK ${rec.entry.streak}`);
  notes.push(rec.promoted ? `<b>PROMOTED TO ${rec.promoted.name.toUpperCase()}</b>` : `RANK ${rec.rank.name.toUpperCase()}`);
  $('goRecord').innerHTML = notes.join(' · ');
  $('btnAgain').textContent = run ? 'CONTINUE CAMPAIGN' : 'NEW BATTLE';
  $('gameover').classList.add('show');
}
$('btnAgain').onclick = () => {
  audio.sfx('click');
  $('gameover').classList.remove('show');
  if (S.setup) { cleanupGame(); openCampaign(); } else startGame();
};
$('btnMenu').onclick = () => { audio.sfx('click'); cleanupGame(); showMenu(); };
$('btnExit').onclick = async () => {
  const ok = () => !S.cine && ['placing', 'player', 'over'].includes(S.state);
  if (!ok()) return;
  audio.sfx('click');
  const text = S.setup ? 'Leave this battle? Your campaign is saved, and you can start this mission again.' : 'Leave this battle and return to the main menu? The battle will not be saved.';
  if (S.state !== 'over' && !(await ask(text, 'LEAVE BATTLE'))) return;
  if (!ok()) return;
  const campaign = !!S.setup;
  S.state = 'menu'; cleanupGame();
  if (campaign) openCampaign(); else showMenu();
};
$('btnSettings').onclick = () => { audio.sfx('click'); openSettings(); };
$('mapBox').onclick = () => toggleView();
$('btnView').onclick = () => toggleView();
$('btnFire').onclick = () => fireQueue();
$('btnLanceRotate').onclick = () => { if (S.state === 'player' && S.sel.ability === 'lance') rotateLance(); };
$('abilities').addEventListener('click', (e) => { const b = e.target.closest('[data-ab]'); if (b) selectAbility(b.dataset.ab); });
$('abilities').addEventListener('pointerover', (e) => {
  const b = e.target.closest('[data-ab]'), id = b ? b.dataset.ab : null;
  if (id === S.helpAb) return;
  S.helpAb = id;
  renderTacHelp(); // the help line only: rebuilding the buttons under the pointer would swallow clicks
});
$('abilities').addEventListener('pointerleave', () => { if (S.helpAb) { S.helpAb = null; renderTacHelp(); } });
function toggleView() {
  if (S.cine || !['player', 'placing'].includes(S.state)) return;
  audio.sfx('click');
  goView(S.view === 'fleet' ? 'target' : 'fleet', 1.1);
}

// Keep the grid framed when the window is resized or a phone is rotated. During cinematics and the
// enemy turn the camera is already moving, and the next view change frames it.
addEventListener('resize', () => { if (!S.cine && ['player', 'placing'].includes(S.state)) goView(S.view, 0.25); });

// ------------------------------------------------------------------ input
const ray = new THREE.Raycaster();
const mouse = new THREE.Vector2();
const plane = new THREE.Plane(UP, 0);
let mouseScreen = { x: 0, y: 0 };
function pickCell(grid) {
  ray.setFromCamera(mouse, world.camera);
  const p = V();
  if (!ray.ray.intersectPlane(plane, p)) return null;
  return grid.worldToCell(p);
}
addEventListener('pointermove', (e) => {
  mouse.set((e.clientX / innerWidth) * 2 - 1, -(e.clientY / innerHeight) * 2 + 1);
  mouseScreen = { x: e.clientX, y: e.clientY };
});
const COL_AIM = new THREE.Color(1.4, 0.9, 0.25), COL_OFF = new THREE.Color(0.4, 0.4, 0.4), COL_QUEUE = new THREE.Color(2.2, 0.5, 0.2);
function updateHover() {
  const tag = $('cursorTag');
  if (S.state === 'placing') {
    const cell = pickCell(playerGrid);
    const k = cell ? cell.r * 10 + cell.c : -1;
    const pk = S.place.hover ? S.place.hover.r * 10 + S.place.hover.c : -1;
    if (k !== pk) { S.place.hover = cell; updateGhost(); }
    tag.style.display = 'none';
    return;
  }
  if (S.state === 'player' && !S.cine) {
    const cell = S.view === 'target' ? pickCell(enemyGrid) : null;
    const ab = S.sel.ability, need = queueSize(), q = S.sel.queue;
    enemyGrid.setTiles('queue', q, COL_QUEUE);
    if (!cell) {
      enemyGrid.setHover(null); enemyGrid.setTiles('pattern', null);
      reticle.visible = false; tag.style.display = 'none'; S.hoverKey = -1;
      return;
    }
    const k = cell.r * 10 + cell.c, shot = S.enemy.shots[k], at = coord(cell.r, cell.c);
    let text, pattern = null, ok = !shot, single = false;
    if (ab === 'scan') {
      const o = areaOrigin(cell.r, cell.c);
      enemyGrid.setHover(o, 3, 3, COL_AIM);
      text = `SCAN ${coord(o.r, o.c)}–${coord(o.r + 2, o.c + 2)}`; ok = true;
    } else if (ab === 'barrage') {
      pattern = barrageCells(cell.r, cell.c, S.mods.player).filter(isOpen(S.enemy)); ok = pattern.length > 0;
      text = ok ? `BARRAGE ${at} · ${plural(pattern.length, 'CELL')}` : `${at} · NO OPEN CELLS`;
    } else if (ab === 'lance') {
      const line = lineCells(cell.r, cell.c, S.sel.dir);
      pattern = line.filter(isOpen(S.enemy)); ok = pattern.length > 0;
      text = ok ? `LANCE ${lineName(line)} ${DIRS[S.sel.dir].arrow} · R ROTATES` : `${lineName(line)} · NO OPEN CELLS`;
    } else {
      single = true;
      const queued = q.some((p) => p.r === cell.r && p.c === cell.c);
      enemyGrid.setHover(cell, 1, 1, shot ? COL_OFF : COL_AIM);
      if (shot) text = `${at} · ${shot === SHOT.CLEAR ? 'NO SHIP HERE' : shot === SHOT.ROCK ? 'ASTEROID' : 'ALREADY TARGETED'}`;
      else if (queued) text = `${at} · CLICK TO REMOVE`;
      else if (need > 1) text = q.length >= need ? `${plural(need, 'CELL')} SELECTED · PRESS FIRE` : `TARGET ${at} · ${q.length + 1}/${need}`;
      else text = `${ab === 'torpedo' ? 'TORPEDO' : 'TARGET'} ${at}`;
    }
    if (pattern) enemyGrid.setHover(null);
    enemyGrid.setTiles('pattern', pattern, ok ? COL_AIM : COL_OFF);
    reticle.visible = single && !shot;
    reticle.position.copy(enemyGrid.cellToWorld(cell.r, cell.c, 0.15));
    tag.style.display = 'block';
    tag.style.left = mouseScreen.x + 'px'; tag.style.top = mouseScreen.y + 'px';
    tag.textContent = text;
    const hk = k + S.sel.dir * 100;
    if (S.hoverKey !== hk) { S.hoverKey = hk; if (ok) audio.sfx('hover'); }
    return;
  }
  tag.style.display = 'none';
}
$('c').addEventListener('pointerdown', (e) => {
  // always pick from where the pointer is now (touch taps have no prior pointermove)
  mouse.set((e.clientX / innerWidth) * 2 - 1, -(e.clientY / innerHeight) * 2 + 1);
  mouseScreen = { x: e.clientX, y: e.clientY };
  if (S.cine) return;
  if (e.button === 2) { if (S.state === 'placing') rotatePlacement(); else if (S.state === 'player' && S.sel.ability === 'lance') rotateLance(); return; }
  if (e.button !== 0) return;
  const touch = e.pointerType === 'touch';
  if (S.state === 'placing') {
    if (S.view !== 'fleet') { goView('fleet', 1); return; }
    const cell = pickCell(playerGrid);
    const same = cell && S.place.hover && cell.r === S.place.hover.r && cell.c === S.place.hover.c;
    if (S.place.idx < 0) { // fleet complete: click a ship to pick it up again
      const i = cell ? S.player.occ[at(cell.r, cell.c)] : -1;
      if (i < 0) return;
      const ship = S.player.ships[i], n = SHIP_TYPES.indexOf(ship.type);
      S.place.vertical = ship.cells[0].c === ship.cells[1].c;
      S.place.hover = cell;
      removePlayerShip(ship.type);
      audio.sfx('rotate');
      nextPlacementFor(n);
      return;
    }
    S.place.hover = cell; updateGhost();
    if (!touch || same) placeCurrent(); // touch: first tap previews, second tap places
  } else if (S.state === 'player' && S.view === 'target') {
    const cell = pickCell(enemyGrid);
    if (!cell) return;
    const k = cell.r * 10 + cell.c;
    if (touch && S.armed !== k) { S.armed = k; return; } // touch: tap to aim, tap again to fire
    S.armed = -1;
    targetClick(cell);
  } else if (S.state === 'player' && S.view === 'fleet') goView('target', 1);
});
addEventListener('contextmenu', (e) => e.preventDefault());
addEventListener('keydown', (e) => {
  if (e.target.tagName === 'INPUT') return;
  if ($('modal').classList.contains('show')) { if (e.code === 'Escape') answerModal(false); return; }
  if (e.code === 'Space') {
    S.skip = true; e.preventDefault();
    if (document.activeElement && document.activeElement.tagName === 'BUTTON') document.activeElement.blur();
  }
  if (e.repeat) return;
  if (e.code === 'KeyR' && S.state === 'placing') rotatePlacement();
  if (e.code === 'KeyR' && S.state === 'player' && S.sel.ability === 'lance') rotateLance();
  if (S.state === 'player' && !S.cine) {
    const n = ['Digit1', 'Digit2', 'Digit3', 'Digit4', 'Digit5'].indexOf(e.code);
    if (n >= 0) selectAbility(ABILITIES[n].id);
    if (e.code === 'Escape') cancelAbility();
    if (e.code === 'Enter' || e.code === 'KeyF') { e.preventDefault(); fireQueue(); }
  }
  if (e.code === 'KeyV') toggleView();
  if (e.code === 'KeyM') { audio.toggleMute(); saveSettings(); }
});
addEventListener('keyup', (e) => { if (e.code === 'Space') S.skip = false; });
addEventListener('blur', () => { S.skip = false; });
document.addEventListener('visibilitychange', () => { if (document.hidden) S.skip = false; });

// ------------------------------------------------------------------ splash
buildParade();
setParade(true);
rig.set(V(0, 30, 450), V(0, 20, 400), 45);
let splashReady = false;
(async () => {
  const bar = document.querySelector('.splash-bar span');
  bar.style.width = '40%';
  await document.fonts.ready;
  bar.style.width = '75%';
  // warm up shaders by rendering once
  world.renderer.compile(scene, world.camera);
  bar.style.width = '100%';
  splashReady = true;
  $('splashPrompt').textContent = 'CLICK TO ESTABLISH NEURAL LINK';
  $('splashPrompt').classList.add('ready');
})();
$('splash').addEventListener('click', () => {
  if (!splashReady) return;
  audio.init();
  audio.sfx('click');
  $('splash').classList.add('fade');
  setTimeout(() => $('splash').classList.remove('show'), 1300);
  showMenu();
});

// ------------------------------------------------------------------ main loop
let last = performance.now();
function frame(now, manual) {
  if (!manual) requestAnimationFrame(frame);
  const rdt = Math.max(0, Math.min(0.05, (now - last) / 1000));
  last = Math.max(last, now);
  const scale = (S.cine ? (S.skip ? 4 : 1) : S.skip && S.state === 'busy' ? 3 : 1) * S.slowmo;
  const dt = rdt * scale;
  clock.time += dt;
  updateTasks(dt);
  if (S.state === 'menu' || S.state === 'splash') { menuCamera(clock.time); menuDust(); }
  fx.update(dt);
  const t = clock.time;
  for (const s of S.parade) if (s.root.visible) s.update(dt, t);
  for (const side of [S.player, S.enemy]) if (side) for (const s of side.ships) s.update(dt, t);
  if (S.place.ghost) S.place.ghost.update(dt, t);
  playerGrid.update(t, dt); enemyGrid.update(t, dt);
  if (reticle.visible) { reticle.userData.ring.rotation.z += dt * 2; reticle.scale.setScalar(1 + 0.05 * Math.sin(t * 6)); }
  updateHover();
  world.render(dt, t);
}
requestAnimationFrame(frame);

// debug handle
window.__bs = { S, world, rig, fx, audio, startGame, openCampaign, renderCampaign, targetClick, selectAbility, fireQueue, enemyGrid, playerGrid, frame };
