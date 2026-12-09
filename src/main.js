import * as THREE from 'three';
import {
  SKILLS, UNIT_SKILL_MAP, TERRAIN_INFO, CAMPAIGN_OBJECTIVES, evaluateCampaignStars,
  hexKey, axialToWorldXZ, worldXZToAxial,
  createInitialGameState, getPlayerUnits, getEnemyUnits, getUnitById,
  getUnitAt, getTile, getFlankingPairs, isEnemyFlanked, isBondUltPairOnEnemy,
  getFlankBackAlly, evaluateBackstabCrit, computeEnemyThreatRange, hexDistance,
  hasStatus, addStatus, getValidTargets, evaluateActionPreview, planEnemyAction
} from './hexLogic.js';
import { AudioEngine, PORTRAIT_PATHS } from './audio.js';
import { BattlefieldTerrain3D } from './terrain3d.js';
import { TacticalCameraController } from './cameraController.js';
import { ActorManager3D } from './actors3d.js';
import { CutscenePlayer } from './cutscenePlayer.js';

// ==================== SCENE & RENDERER SETUP ====================
const canvasWrap = document.getElementById('stage-area');
const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance', preserveDrawingBuffer: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
renderer.setSize(canvasWrap.clientWidth, canvasWrap.clientHeight);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.08;
renderer.outputColorSpace = THREE.SRGBColorSpace;
canvasWrap.prepend(renderer.domElement);

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x9ab0c2);
scene.fog = new THREE.FogExp2(0xa5b9c9, 0.0115);

const hemiLight = new THREE.HemisphereLight(0xdbeafe, 0x4b5542, 0.88);
scene.add(hemiLight);

const sunLight = new THREE.DirectionalLight(0xfff1d6, 1.95);
sunLight.position.set(16, 26, 12);
sunLight.castShadow = true;
sunLight.shadow.mapSize.set(2048, 2048);
sunLight.shadow.camera.near = 2;
sunLight.shadow.camera.far = 75;
sunLight.shadow.camera.left = -22;
sunLight.shadow.camera.right = 22;
sunLight.shadow.camera.top = 18;
sunLight.shadow.camera.bottom = -18;
sunLight.shadow.bias = -0.0005;
scene.add(sunLight);

const rimLight = new THREE.DirectionalLight(0x93c5fd, 0.45);
rimLight.position.set(-18, 14, -15);
scene.add(rimLight);

// ==================== CORE SYSTEMS ====================
let state = createInitialGameState();
const audio = new AudioEngine();
const cameraCtrl = new TacticalCameraController(renderer.domElement);
const terrain = new BattlefieldTerrain3D(scene, state.tiles);
const actorMgr = new ActorManager3D(scene, terrain);
const cutscene = new CutscenePlayer(audio);
const raycaster = new THREE.Raycaster();
const pointerNDC = new THREE.Vector2();

// Floating DOM elements (ZERO-JITTER: menu DOM updates ONLY on state signature changes!)
const unitMenuEl = document.getElementById('unit-float-menu');
const confirmPillEl = document.getElementById('world-confirm-pill');
const worldLabelsLayer = document.getElementById('world-labels-layer');
const terrainAidLayer = document.getElementById('terrain-aid-layer');
const terrainTooltipEl = document.getElementById('terrain-hover-pill');
const ultCutinEl = document.getElementById('ult-cutin');
const backstabPromptEl = document.getElementById('backstab-prompt');
const briefingModalEl = document.getElementById('briefing-modal');
const settlementModalEl = document.getElementById('settlement-modal');
const settlementCardEl = document.getElementById('settlement-card');
const stepGuidePillEl = document.getElementById('step-guide-pill');
const turnBannerEl = document.getElementById('turn-banner');
const cgStudioModalEl = document.getElementById('cg-studio-modal');
let battleStarted = false;
let pendingCgBindSlot = null;

function showTurnBanner(kicker, title, isEnemy = false, durationMs = 950) {
  document.getElementById('tb-kicker').textContent = kicker;
  document.getElementById('tb-title').textContent = title;
  turnBannerEl.classList.toggle('enemy', isEnemy);
  turnBannerEl.classList.add('visible');
  return new Promise((resolve) => {
    setTimeout(() => {
      turnBannerEl.classList.remove('visible');
      setTimeout(resolve, 220);
    }, durationMs);
  });
}

function renderCgStudioModal() {
  const listEl = document.getElementById('cg-slot-list');
  const slots = cutscene.listSlots();
  listEl.innerHTML = slots.map((s) => `
    <div class="cg-slot-row">
      <div class="cg-slot-meta">
        <div class="cg-slot-title">${s.title} <span style="font-size:10px;color:${s.enabled ? '#4ade80' : '#e5be6b'};">[${s.enabled ? (s.hasLocalFile ? '已绑定本地视频' : '已启用') : '未绑定 · 支持分镜预览'}]</span></div>
        <div class="cg-slot-path">slot: "${s.id}" · ${s.src || 'storyboard'}</div>
      </div>
      <div class="cg-slot-actions">
        <button class="cg-mini-btn" data-cg-bind="${s.id}">导入本地MP4</button>
        <button class="cg-mini-btn play" data-cg-play="${s.id}">▶ 预览播放</button>
      </div>
    </div>
  `).join('');

  listEl.querySelectorAll('[data-cg-bind]').forEach((btn) => {
    btn.addEventListener('click', () => {
      pendingCgBindSlot = btn.dataset.cgBind;
      document.getElementById('cg-file-input').click();
    });
  });
  listEl.querySelectorAll('[data-cg-play]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const sid = btn.dataset.cgPlay;
      cgStudioModalEl.classList.remove('open');
      await cutscene.play(sid, { force: true });
    });
  });
}

function openCgStudioModal() {
  renderCgStudioModal();
  cgStudioModalEl.classList.add('open');
}

function renderBriefingModal(isPreBattle = false) {
  const evalRes = evaluateCampaignStars(state);
  document.getElementById('brf-title').textContent = CAMPAIGN_OBJECTIVES.title;
  document.getElementById('brf-win-text').textContent = CAMPAIGN_OBJECTIVES.victoryCondition;
  document.getElementById('brf-lose-text').textContent = CAMPAIGN_OBJECTIVES.defeatCondition;

  document.getElementById('brf-stars-list').innerHTML = evalRes.items.map((item) => {
    const starsStr = '★'.repeat(item.star);
    const statusLabel = item.status === 'done' ? `✓ ${item.progress}` : (item.status === 'failed' ? `✕ ${item.progress}` : item.progress);
    return `
      <div class="brf-star-item ${item.status}">
        <div class="brf-star-top">
          <div class="brf-star-left">
            <span class="brf-star-icons">${starsStr}</span>
            <span class="brf-star-goal">${item.label}：${item.goal}</span>
          </div>
          <span class="brf-star-prog">${statusLabel}</span>
        </div>
        <div class="brf-star-hint"><b>战术要点：</b>${item.hint}</div>
      </div>`;
  }).join('');

  document.getElementById('btn-briefing-start').textContent = isPreBattle ? '接取任务 · 出征 [Space]' : '返回战场 [Space]';
}

function openBriefingModal(isPreBattle = false) {
  renderBriefingModal(isPreBattle);
  briefingModalEl.classList.add('open');
}

async function closeBriefingModal(playStartCue = false) {
  if (!briefingModalEl.classList.contains('open')) return;
  briefingModalEl.classList.remove('open');
  audio.unlock();
  audio.playSfx('ui_click', { volume: 0.65 });
  if (playStartCue && !battleStarted) {
    battleStarted = true;
    // Play full-screen opening CG cutscene if enabled in assets/cg/manifest.json (instant pass-through if disabled!)
    await cutscene.play('intro');
    if (audio.bgmEnabled && !state.battleEnded) audio.startBgm(0.75);
    audio.playVoice('achen_select', 'achen', '阿晨 · 鹰翼破阵骑', '大人，时刻准备着！');
  } else if (audio.bgmEnabled && !state.battleEnded) {
    audio.startBgm(0.75);
  }
}

function recordCombatStat(heroId, damage = 0, isKill = false, { combo = 0, armorBreak = 0 } = {}) {
  const s = state.stats;
  if (!s) return;
  const dmg = Math.max(0, Math.round(damage));
  s.totalDamage += dmg;
  if (isKill) s.kills += 1;
  s.combos += combo;
  s.armorBroken += armorBreak;
  if (heroId && s.heroes[heroId]) {
    s.heroes[heroId].damage += dmg;
    if (isKill) s.heroes[heroId].kills += 1;
  }
}

async function openSettlementModal(outcome) {
  if (state.battleEnded) return;
  state.battleEnded = outcome;
  state.menuOpen = false;
  state.selectedAction = null;
  state.lockedHex = null;
  state.inspectedEnemyId = null;
  state.lastMoveUndo = null;
  hideSkillTooltip();
  syncOverlaysAndHUD();

  // Trigger Victory / Defeat CG Cutscene automatically if configured in assets/cg/manifest.json!
  await cutscene.play(outcome === 'victory' ? 'victory' : 'defeat');

  const isWin = outcome === 'victory';
  settlementCardEl.classList.toggle('defeat', !isWin);

  const players = state.units.filter((u) => u.team === 'player');
  const totalEnemies = state.units.filter((u) => u.team === 'enemy').length;
  const defeatedEnemies = state.units.filter((u) => u.team === 'enemy' && u.hp <= 0).length;
  const evalRes = evaluateCampaignStars(state);

  let stars = isWin ? evalRes.starCount : 0;
  let rankLabel = '任务受挫 · 重整旗鼓';
  if (isWin) {
    if (stars >= 3) rankLabel = '✦ S 级 · 三星完美破阵 ✦';
    else if (stars === 2) rankLabel = '✦ A 级 · 二星克敌制胜 ✦';
    else rankLabel = '✦ B 级 · 一星完成任务 ✦';
    audio.playVictoryFanfare();
    pushLog('gold', `✦ 任务达成 · 战役凯旋！历时 ${state.turn} 回合全歼敌军（获得 ${stars} 星）。`);
  } else {
    audio.playDefeatFanfare();
    pushLog('damage', '我方全员力竭，任务暂告失利，可重整旗鼓再战。');
  }

  document.getElementById('settle-kicker').textContent = isWin ? '✦ 任务达成 · 战役凯旋 ✦' : '✦ 任务受挫 · 战线失守 ✦';
  document.getElementById('settle-title').textContent = isWin ? '大 获 全 胜' : '战 线 失 守';
  document.getElementById('settle-stars').innerHTML = [1, 2, 3]
    .map((i) => `<span class="s-star${i <= stars ? ' lit' : ''}">★</span>`)
    .join('');
  document.getElementById('settle-rank').textContent = rankLabel;

  document.getElementById('settle-kpis').innerHTML = `
    <div class="settle-kpi"><div class="settle-kpi-val">第 ${state.turn} 回合</div><div class="settle-kpi-lbl">历时回合</div></div>
    <div class="settle-kpi"><div class="settle-kpi-val">${defeatedEnemies} / ${totalEnemies}</div><div class="settle-kpi-lbl">歼灭敌军</div></div>
    <div class="settle-kpi"><div class="settle-kpi-val">${state.stats.totalDamage}</div><div class="settle-kpi-lbl">全队总伤</div></div>
    <div class="settle-kpi"><div class="settle-kpi-val">${state.stats.combos} 次</div><div class="settle-kpi-lbl">战术连携</div></div>
  `;

  document.getElementById('settle-star-checks').innerHTML = evalRes.items.map((item) => {
    const ok = isWin && item.status === 'done';
    return `
      <div class="ssc-row ${ok ? 'done' : 'failed'}">
        <span class="ssc-stars">${'★'.repeat(item.star)}</span>
        <span class="ssc-goal">${item.goal}</span>
        <span class="ssc-badge">${ok ? '✓ 已达成' : '✕ 未达成'}</span>
      </div>`;
  }).join('');

  // Determine MVP by contribution score (damage + kills * 70)
  let mvpId = null;
  let bestScore = -1;
  for (const h of players) {
    const hs = state.stats.heroes[h.id] || { damage: 0, kills: 0 };
    const sc = hs.damage + hs.kills * 70;
    if (sc > bestScore) { bestScore = sc; mvpId = h.id; }
  }

  document.getElementById('settle-heroes').innerHTML = players.map((h) => {
    const hs = state.stats.heroes[h.id] || { damage: 0, kills: 0 };
    const hpPct = Math.max(0, Math.round((h.hp / h.maxHp) * 100));
    const isMvp = isWin && h.id === mvpId && bestScore > 0;
    return `
      <div class="sh-card${isMvp ? ' mvp' : ''}">
        ${isMvp ? '<div class="sh-mvp-tag">MVP · 战功卓著</div>' : ''}
        <img class="sh-avatar" src="${PORTRAIT_PATHS[h.id]}" alt="${h.name}" />
        <div class="sh-name">${h.name}</div>
        <div class="sh-role">${h.role.split('·')[0].trim()} · ${h.hp > 0 ? `余血 ${h.hp}` : '重伤退场'}</div>
        <div class="sh-hp-bar"><div class="sh-hp-fill" style="width:${hpPct}%;"></div></div>
        <div class="sh-stats"><span>输出 <b>${hs.damage}</b></span><span>击杀 <b>${hs.kills}</b></span></div>
      </div>`;
  }).join('');

  settlementModalEl.classList.add('open');
}

function closeSettlementModal() {
  settlementModalEl.classList.remove('open');
}

let unitLabelEls = new Map();
let terrainAidBadges = [];
let lastMenuStateSig = '';
let lastConfirmSig = '';
let lastOverlaySig = '';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Crisp physical melee micro-hitstop (briefly freezes skeletal + particle time on exact contact frame!)
function triggerMicroHitstop(ms = 56, scale = 0.12) {
  const prev = actorMgr.globalTimeScale;
  actorMgr.globalTimeScale = scale;
  setTimeout(() => {
    if (actorMgr.globalTimeScale === scale) actorMgr.globalTimeScale = prev;
  }, ms);
}

// Representative terrain bonus anchor tags shown ONLY when Terrain Aid [T] is enabled
const TERRAIN_AID_ANCHORS = [
  { q: 2, r: 1, cls: 'highland', text: '▲ 高地 +15%攻 · 弓+1程' },
  { q: 5, r: 4, cls: 'highland', text: '▲ 高地 +15%攻' },
  { q: 2, r: 4, cls: 'forest',   text: '◆ 密林 受击-15%' },
  { q: 6, r: 1, cls: 'forest',   text: '◆ 疏林 受击-15%' },
  { q: 2, r: 3, cls: 'rock',     text: '■ 巨石 阻挡 · 撞岩+30晕' },
  { q: 5, r: 1, cls: 'rock',     text: '■ 巨石 阻挡 · 撞岩+30晕' },
  { q: 0, r: 3, cls: 'road',     text: '═ 行军土路 · 骑冲+10%伤' }
];

function initTerrainAidBadges() {
  terrainAidLayer.innerHTML = '';
  terrainAidBadges = TERRAIN_AID_ANCHORS.map((item) => {
    const el = document.createElement('div');
    el.className = `ta-badge ${item.cls}`;
    el.textContent = item.text;
    terrainAidLayer.appendChild(el);
    const xz = axialToWorldXZ(item.q, item.r);
    return { el, worldPos: new THREE.Vector3(xz.x, terrain.getHeight(xz.x, xz.z) + 0.32, xz.z) };
  });
}

function updateTerrainAidBadges() {
  terrainAidLayer.classList.toggle('visible', state.showTerrainAid);
  if (!state.showTerrainAid) return;
  for (const b of terrainAidBadges) {
    const scr = cameraCtrl.projectToScreen(b.worldPos);
    b.el.style.transform = `translate3d(${Math.round(scr.x)}px, ${Math.round(scr.y)}px, 0) translate(-50%, -50%)`;
  }
}

// ==================== LOGGING & BOND GAUGE ====================
function pushLog(type, text) {
  state.logs.unshift({ type, text });
  if (state.logs.length > 28) state.logs.pop();
  renderLogs();
}

function addBondGauge(amount) {
  const before = state.bondGauge;
  state.bondGauge = Math.min(100, state.bondGauge + amount);
  if (before < 100 && state.bondGauge >= 100) {
    pushLog('gold', '✦ 战意已满！阿晨与雷恩 180° 夹击同一目标即可发动【铁砧破阵杀】。');
  }
}

function spawnFloatingText(worldPos, text, color = '#f43f5e') {
  const scr = cameraCtrl.projectToScreen(worldPos.clone().add(new THREE.Vector3(0, 2.55, 0)));
  const el = document.createElement('div');
  el.className = 'world-float-dmg';
  el.style.left = `${scr.x}px`;
  el.style.top = `${scr.y}px`;
  el.style.color = color;
  el.textContent = text;
  canvasWrap.appendChild(el);
  setTimeout(() => el.remove(), 1350);
}

// ==================== FORGED IRON HERALDRY HEXAGONAL RUNE-DISC SKILL WHEEL (A-2, ZERO-JITTER!) ====================
const SKILL_SVGS = {
  move: `<svg class="um-svg-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M7 4v9l-3 4v3h14v-2l-4-3V4H7z"/><path d="M7 9h7M4 17h14"/></svg>`,
  move_cavalry: `<svg class="um-svg-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M7 4a6 6 0 0 0 0 12v4h3v-3a4 4 0 0 1 4 0v3h3v-4a6 6 0 0 0 0-12"/><path d="M4 10h2M18 10h2M12 2v3"/></svg>`,
  attack_sword: `<svg class="um-svg-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><polygon points="20 4 14 6 18 10 20 4" fill="currentColor"/><path d="M4 20l12-12"/><path d="M9 11l4 4M6 15l3 3"/></svg>`,
  attack_shield: `<svg class="um-svg-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M19 3l2 2-11 11-3-3L19 3z"/><path d="M5 13l6 6M4 20l3-3M3 19l2 2"/></svg>`,
  attack_bow: `<svg class="um-svg-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 4c7 1 14 8 15 15"/><path d="M5 4l2 13 13 2"/><path d="M5 19L19 5"/><polyline points="14 5 19 5 19 10"/></svg>`,
  leap: `<svg class="um-svg-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M3 17c3-9 11-11 17-5"/><polyline points="16 7 20 12 15 13"/><polygon points="9 20 12 14 15 20 9 20"/></svg>`,
  bash: `<svg class="um-svg-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M5 5l7-2 5 4v6c0 4-3 6-5 8-2-2-7-4-7-8V5z"/><path d="M18 8l4 4-4 4M14 12h8"/></svg>`,
  sweep: `<svg class="um-svg-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M5 19A11 11 0 0 1 19 5"/><path d="M9 19a7 7 0 0 1 10-10"/><path d="M4 20l9-9"/><polygon points="18 4 20 6 16 10 14 8 18 4" fill="currentColor"/></svg>`,
  bond_ult: `<svg class="um-svg-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4l6 2.5v5.5c0 4.3-2.6 7.5-6 8.8-3.4-1.3-6-4.5-6-8.8V6.5L12 4z"/><path d="M4 20L20 4M20 20L4 4"/><polygon points="12 8 13.5 11 16.5 12.5 13.5 14 12 17 10.5 14 7.5 12.5 10.5 11" fill="currentColor"/></svg>`,
  shield_crush: `<svg class="um-svg-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l7 3v5.5c0 4.6-3 8.2-7 9.5-4-1.3-7-4.9-7-9.5V6l7-3z"/><polyline points="13 7 10 12 14 12 11 17"/></svg>`,
  fortify: `<svg class="um-svg-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2l8 3.5v6c0 5-3.4 9.1-8 10.5-4.6-1.4-8-5.5-8-10.5v-6L12 2z"/><path d="M12 7v10M8 11h8"/></svg>`,
  snipe: `<svg class="um-svg-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="7"/><path d="M12 2v4M12 18v4M2 12h4M18 12h4"/><circle cx="12" cy="12" r="2" fill="currentColor"/></svg>`,
  overwatch: `<svg class="um-svg-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 11s3.8-6 10-6 10 6 10 6-3.8 6-10 6-10-6-10-6z"/><circle cx="12" cy="11" r="2.6" fill="currentColor"/><polygon points="7 20 9 18 11 20 9 22"/><polygon points="13 20 15 18 17 20 15 22"/></svg>`
};

const CLASS_SVGS = {
  cavalry: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polygon points="19 5 12 7 17 12 19 5" fill="currentColor"/><path d="M5 19L16 8"/></svg>`,
  shieldbearer: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4"><path d="M12 3l7 3v5.5c0 4.5-3 8-7 9.5-4-1.5-7-5-7-9.5V6l7-3z"/></svg>`,
  archer: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4"><path d="M6 4c6 1 12 7 13 13"/><path d="M5 19L19 5"/></svg>`,
  enemy_shield: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4"><path d="M12 3l7 3v5.5c0 4.5-3 8-7 9.5-4-1.5-7-5-7-9.5V6l7-3z"/><path d="M12 8v7"/></svg>`,
  enemy_archer: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4"><path d="M4 10c5-4 11-4 16 0"/><path d="M12 4v16"/></svg>`,
  enemy_axe: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4"><path d="M6 19L17 5"/><path d="M13 4c4 1 6 4 5 8l-6-4z" fill="currentColor"/></svg>`,
  enemy_mage: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4"><polygon points="12 3 18 9 12 15 6 9"/><path d="M12 15v6"/></svg>`
};

let lastFanSide = 1; // +1 right fan, -1 left fan

function getActiveUnit() {
  return getUnitById(state, state.activeUnitId);
}

function getSkillBlockReason(unit, sid) {
  const sk = SKILLS[sid];
  if (!unit || !sk) return '不可用';
  const cd = unit.cooldowns[sid] || 0;
  if (cd > 0) return `冷却 ${cd} 回合`;
  if (unit.ap < sk.cost) return `体力不足（需 ${sk.cost}）`;
  if (sid === 'bond_ult') {
    const hasFlank = getEnemyUnits(state).some(e => isBondUltPairOnEnemy(state, e));
    if (state.bondGauge < 100) return `战意未满（当前 ${state.bondGauge}%）`;
    if (!hasFlank) return '需阿晨与雷恩 180° 夹击同一敌军';
  } else if (sid !== 'move' && sid !== 'fortify' && sid !== 'overwatch' && sid !== 'sweep' && sid !== 'leap') {
    if (getValidTargets(state, unit, sid).size === 0) return '射程内无合法目标';
  } else if (getValidTargets(state, unit, sid).size === 0) {
    return '周围无可用落点';
  }
  return '';
}

function computeFanSide() {
  const rect = canvasWrap.getBoundingClientRect();
  const actor = actorMgr.getActor(state.activeUnitId);
  if (!actor) return 1;
  const scr = cameraCtrl.projectToScreen(actor.getWorldPos().add(new THREE.Vector3(0, 1.05, 0)));
  return (scr.x > rect.width * 0.56) ? -1 : 1;
}

function buildUnitMenuDOM() {
  const unit = getActiveUnit();
  const shouldShow = state.phase === 'player' && !state.isBusy && !state.backstabWindow && state.menuOpen && !state.selectedAction && unit && unit.hp > 0;
  const fanSide = shouldShow ? computeFanSide() : 1;
  const sig = shouldShow
    ? `${unit.id}:${fanSide}:${unit.ap}:${state.bondGauge}:${JSON.stringify(unit.cooldowns)}:${unit.passiveAvailable}:${getEnemyUnits(state).map(e => `${e.q},${e.r},${isBondUltPairOnEnemy(state, e)}`).join(',')}`
    : 'hidden';

  if (sig === lastMenuStateSig) return;
  lastMenuStateSig = sig;

  if (!shouldShow) {
    unitMenuEl.classList.remove('visible');
    unitMenuEl.innerHTML = '';
    return;
  }

  lastFanSide = fanSide;
  unitMenuEl.classList.toggle('fan-left', fanSide === -1);

  const skillIds = UNIT_SKILL_MAP[unit.id];
  const n = skillIds.length;
  // Forged Iron Hexagonal Rune-Disc Arc Geometry (A-2: crisp spacing, zero overlap, zero jitter!)
  const rx = n >= 6 ? 138 : (n === 5 ? 130 : 120);
  const ry = n >= 6 ? 162 : (n === 5 ? 146 : 126);
  const halfSpanDeg = n >= 6 ? 74 : (n === 5 ? 66 : 54);
  const spanRad = (halfSpanDeg * Math.PI) / 180;
  const baseAngle = fanSide === 1 ? 0 : Math.PI;

  const cx = 190, cy = 190;
  const rHeroInner = 62;
  const rHeroOuter = 70;
  const aStart = baseAngle - spanRad - 0.08;
  const aEnd = baseAngle + spanRad + 0.08;
  const arcPt = (rxVal, ryVal, a) => [cx + Math.cos(a) * rxVal, cy + Math.sin(a) * ryVal];
  const [ox1, oy1] = arcPt(rx, ry, aStart);
  const [ox2, oy2] = arcPt(rx, ry, aEnd);
  const largeArc = (aEnd - aStart) > Math.PI ? 1 : 0;

  let spokesSvg = '';
  let slotsHtml = '';

  skillIds.forEach((sid, idx) => {
    const sk = SKILLS[sid];
    const cd = unit.cooldowns[sid] || 0;
    const blockReason = getSkillBlockReason(unit, sid);
    const disabled = Boolean(blockReason);

    const frac = n > 1 ? (idx / (n - 1)) : 0.5;
    const ang = fanSide === 1
      ? (-spanRad + frac * spanRad * 2)
      : (Math.PI + spanRad - frac * spanRad * 2);

    const rBoost = sk.isUlt ? 1.07 : 1.0;
    const tx = Math.round(Math.cos(ang) * rx * rBoost);
    const ty = Math.round(Math.sin(ang) * ry * rBoost);

    const [sx1, sy1] = [cx + Math.cos(ang) * rHeroOuter, cy + Math.sin(ang) * rHeroOuter];
    const [sx2, sy2] = [cx + tx, cy + ty];
    spokesSvg += `<line x1="${sx1.toFixed(1)}" y1="${sy1.toFixed(1)}" x2="${sx2.toFixed(1)}" y2="${sy2.toFixed(1)}" stroke="${sk.isUlt ? '#f5cf7b' : 'rgba(229,190,107,0.62)'}" stroke-width="${sk.isUlt ? 2.1 : 1.4}" stroke-dasharray="${disabled ? '3 3' : 'none'}"/>`;
    spokesSvg += `<polygon points="${sx1.toFixed(1)},${(sy1 - 3).toFixed(1)} ${(sx1 + 3).toFixed(1)},${sy1.toFixed(1)} ${sx1.toFixed(1)},${(sy1 + 3).toFixed(1)} ${(sx1 - 3).toFixed(1)},${sy1.toFixed(1)}" fill="${sk.isUlt ? '#fde047' : '#60a5fa'}"/>`;

    const svgIcon = (sid === 'move' && unit.unitClass === 'cavalry') ? SKILL_SVGS.move_cavalry : (SKILL_SVGS[sid] || SKILL_SVGS.attack_sword);
    const pipsHtml = Array.from({ length: Math.max(1, sk.cost) }, () => '<span class="um-pip"></span>').join('');
    const cdHtml = cd > 0 ? `<span class="um-cd-overlay">${cd}</span>` : '';
    const ultRibbonHtml = sk.isUlt ? `<span class="um-ult-ribbon">${sk.name}</span>` : '';

    slotsHtml += `
      <div class="fan-slot${sk.isUlt ? ' ult-slot' : ''}" style="--tx:${tx}px; --ty:${ty}px; --idx:${idx};">
        <button class="um-btn${sk.isUlt ? ' ult' : ''}${disabled ? ' is-disabled' : ''}" data-skill="${sid}" data-block="${blockReason}" aria-label="${sk.name}">
          <span class="um-hex-bg"></span>
          <span class="um-hex-inner"></span>
          ${svgIcon}
          ${cdHtml}
          <span class="um-key">${sk.hotkey}</span>
          <span class="um-pips">${pipsHtml}</span>
          ${ultRibbonHtml}
        </button>
      </div>`;
  });

  const outerArcPath = `M ${ox1.toFixed(1)} ${oy1.toFixed(1)} A ${rx} ${ry} 0 ${largeArc} 1 ${ox2.toFixed(1)} ${oy2.toFixed(1)}`;
  const portraitHx = fanSide === 1 ? -114 : 114;

  const svgHtml = `
    <svg class="fan-compass-svg" viewBox="0 0 380 380" aria-hidden="true">
      <circle cx="${cx}" cy="${cy}" r="${rHeroInner}" fill="none" stroke="rgba(229,190,107,0.78)" stroke-width="1.8"/>
      <circle cx="${cx}" cy="${cy}" r="${rHeroOuter}" fill="none" stroke="rgba(229,190,107,0.34)" stroke-width="1.1" stroke-dasharray="6 4"/>
      <polygon points="${cx},${cy - rHeroInner - 5} ${cx + 4},${cy - rHeroInner} ${cx},${cy - rHeroInner + 5} ${cx - 4},${cy - rHeroInner}" fill="#60a5fa" stroke="#fff3c4" stroke-width="1"/>
      <polygon points="${cx},${cy + rHeroInner - 5} ${cx + 4},${cy + rHeroInner} ${cx},${cy + rHeroInner + 5} ${cx - 4},${cy + rHeroInner}" fill="#60a5fa" stroke="#fff3c4" stroke-width="1"/>
      <path d="${outerArcPath}" fill="none" stroke="rgba(229,190,107,0.44)" stroke-width="1.4" stroke-dasharray="5 4"/>
      ${spokesSvg}
    </svg>`;

  const portraitHubHtml = `
    <div class="fan-portrait-hub" style="--hx:${portraitHx}px;">
      <div class="fph-ring">
        <span class="fph-gem"></span>
        <img src="${PORTRAIT_PATHS[unit.id]}" alt="${unit.name}" />
      </div>
      <div class="fan-passive${unit.passiveAvailable ? '' : ' spent'}">
        ${unit.passiveName} · ${unit.passiveAvailable ? '就绪' : '已触发'}
      </div>
    </div>`;

  unitMenuEl.innerHTML = `${svgHtml}${portraitHubHtml}${slotsHtml}`;

  const hubEl = unitMenuEl.querySelector('.fan-portrait-hub');
  if (hubEl) {
    hubEl.addEventListener('mouseenter', () => {
      showSkillTooltip({
        fullName: `被动 · ${unit.passiveName}`,
        meta: `${unit.name}（${unit.role}） · ${unit.passiveAvailable ? '本回合可触发' : '本回合已触发'}`,
        desc: unit.passiveDesc
      }, hubEl, '');
    });
    hubEl.addEventListener('mouseleave', hideSkillTooltip);
  }

  unitMenuEl.querySelectorAll('.um-btn').forEach((btn) => {
    const sid = btn.dataset.skill;
    const blockReason = btn.dataset.block || '';
    btn.addEventListener('mouseenter', () => showSkillTooltip(SKILLS[sid], btn, blockReason));
    btn.addEventListener('mouseleave', hideSkillTooltip);
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (blockReason) {
        audio.playSfx('ui_click', { volume: 0.36, playbackRate: 0.72 });
        showSkillTooltip(SKILLS[sid], btn, blockReason);
        return;
      }
      hideSkillTooltip();
      selectAction(sid);
    });
  });

  unitMenuEl.classList.add('visible');
  positionFloatingMenus();
}

function positionFloatingMenus() {
  const rect = canvasWrap.getBoundingClientRect();

  // 1. Center Hexagonal Rune-Disc Wheel around the 3D hero while clamping safely inside viewport edges!
  if (unitMenuEl.classList.contains('visible')) {
    const actor = actorMgr.getActor(state.activeUnitId);
    const unit = getActiveUnit();
    if (actor && unit) {
      const scr = cameraCtrl.projectToScreen(actor.getWorldPos().add(new THREE.Vector3(0, 1.05, 0)));
      const n = UNIT_SKILL_MAP[unit.id]?.length || 5;
      const vHalf = n >= 6 ? 196 : (n === 5 ? 174 : 150);
      const minX = lastFanSide === -1 ? 256 : 168;
      const maxX = lastFanSide === 1 ? (rect.width - 256) : (rect.width - 168);
      const cx = Math.max(minX, Math.min(maxX, scr.x));
      const cy = Math.max(vHalf + 20, Math.min(rect.height - vHalf - 64, scr.y));
      unitMenuEl.style.transform = `translate3d(${Math.round(cx)}px, ${Math.round(cy)}px, 0)`;
    }
  }

  // 2. Anchor target confirm plate cleanly above locked target hex
  if (confirmPillEl.classList.contains('visible') && state.lockedHex) {
    const p = axialToWorldXZ(state.lockedHex.q, state.lockedHex.r);
    const scr = cameraCtrl.projectToScreen(new THREE.Vector3(p.x, terrain.getHeight(p.x, p.z) + 0.4, p.z));
    const pw = confirmPillEl.offsetWidth || 210;
    const ph = confirmPillEl.offsetHeight || 40;
    const left = Math.max(12, Math.min(rect.width - pw - 12, scr.x - pw / 2));
    const top = Math.max(58, Math.min(rect.height - ph - 66, scr.y - ph - 36));
    confirmPillEl.style.transform = `translate3d(${Math.round(left)}px, ${Math.round(top)}px, 0)`;
  }

  // 3. Anchor 154×154 Forged-Iron & Crimson 2.0s QTE Ring cleanly beside exposed staggered enemy!
  if (backstabPromptEl.classList.contains('visible') && state.backstabWindow) {
    const tgtActor = actorMgr.getActor(state.backstabWindow.targetId);
    if (tgtActor) {
      const scr = cameraCtrl.projectToScreen(tgtActor.getWorldPos().add(new THREE.Vector3(0, 1.15, 0)));
      const bw = 154, bh = 154;
      let left = scr.x + 68;
      if (left + bw > rect.width - 18) left = scr.x - bw - 68;
      left = Math.max(16, Math.min(rect.width - bw - 16, left));
      let top = scr.y - bh * 0.5;
      top = Math.max(60, Math.min(rect.height - bh - 74, top));
      backstabPromptEl.style.transform = `translate3d(${Math.round(left)}px, ${Math.round(top)}px, 0)`;
    }
  }
}

function showSkillTooltip(sk, anchorEl = null, blockReason = '') {
  const el = document.getElementById('skill-hover-card');
  document.getElementById('shc-title').textContent = (sk.fullName || sk.name || '').replace(/^✦\s*/, '');
  document.getElementById('shc-meta').innerHTML = blockReason
    ? `${sk.meta} · <span class="err">${blockReason}</span>`
    : sk.meta;
  document.getElementById('shc-desc').textContent = sk.desc;

  const wrapRect = canvasWrap.getBoundingClientRect();
  const cardW = 246;
  const cardH = el.offsetHeight || 112;
  let left = 20;
  let top = wrapRect.height - cardH - 80;

  if (anchorEl) {
    const r = anchorEl.getBoundingClientRect();
    const preferRight = lastFanSide === 1;
    left = preferRight ? (r.right - wrapRect.left + 12) : (r.left - wrapRect.left - cardW - 12);
    if (left + cardW > wrapRect.width - 14) {
      left = r.left - wrapRect.left - cardW - 12;
    }
    if (left < 14) {
      left = Math.min(wrapRect.width - cardW - 14, r.right - wrapRect.left + 12);
    }
    top = (r.top - wrapRect.top) + r.height * 0.5 - cardH * 0.5;
    top = Math.max(16, Math.min(wrapRect.height - cardH - 72, top));
  }
  el.style.transform = `translate3d(${Math.round(left)}px, ${Math.round(top)}px, 0)`;
  el.classList.add('visible');
}

function hideSkillTooltip() {
  document.getElementById('skill-hover-card').classList.remove('visible');
}

// ==================== OVERHEAD 3D UNIT PLATES WITH DIAMOND CLASS EMBLEM (A-1) ====================
function ensureUnitLabels() {
  worldLabelsLayer.innerHTML = '';
  unitLabelEls.clear();
  for (const u of state.units) {
    const div = document.createElement('div');
    div.className = `unit-hp-plate ${u.team}`;
    const clsIcon = CLASS_SVGS[u.unitClass] || CLASS_SVGS.cavalry;
    div.innerHTML = `
      <div class="uhp-main-row">
        <div class="uhp-class-gem">${clsIcon}</div>
        <div class="uhp-right-col">
          <div class="uhp-top"><span class="uhp-name">${u.name}</span><span class="uhp-arm">${u.armor}</span></div>
          <div class="uhp-bar"><div class="uhp-fill"></div><div class="uhp-loss"></div></div>
        </div>
      </div>
      ${u.team === 'player' ? '<div class="uhp-stamina"></div>' : ''}
      <div class="uhp-tags"></div>
      <div class="uhp-dmg-pill"></div>
    `;
    worldLabelsLayer.appendChild(div);
    unitLabelEls.set(u.id, div);
  }
}

function updateUnitLabels(preview) {
  const hitById = new Map();
  if (preview && preview.hits) preview.hits.forEach(h => hitById.set(h.unit.id, h));

  for (const u of state.units) {
    const el = unitLabelEls.get(u.id);
    const actor = actorMgr.getActor(u.id);
    if (!el || !actor) continue;

    if (u.hp <= 0) {
      el.style.display = 'none';
      continue;
    }
    el.style.display = 'flex';

    const scr = cameraCtrl.projectToScreen(actor.getHeadWorldPos());
    el.style.transform = `translate3d(${Math.round(scr.x)}px, ${Math.round(scr.y)}px, 0) translate(-50%, -100%)`;

    const hit = hitById.get(u.id);
    const hpPct = (u.hp / u.maxHp) * 100;
    const remPct = hit ? (hit.remainHp / u.maxHp) * 100 : hpPct;

    el.querySelector('.uhp-arm').textContent = `${u.armor}`;
    el.querySelector('.uhp-arm').classList.toggle('broken', u.armor < u.baseArmor);
    el.querySelector('.uhp-fill').style.width = `${remPct.toFixed(1)}%`;

    const lossEl = el.querySelector('.uhp-loss');
    if (hit && hit.totalDmg > 0) {
      lossEl.style.display = 'block';
      lossEl.style.left = `${remPct.toFixed(1)}%`;
      lossEl.style.width = `${Math.max(2, hpPct - remPct).toFixed(1)}%`;
    } else {
      lossEl.style.display = 'none';
    }

    // Overhead rotated diamond Stamina (体力) pips directly beneath HP bar for player units!
    const stamEl = el.querySelector('.uhp-stamina');
    if (stamEl) {
      const totalPips = Math.max(u.maxAp, u.ap);
      let pips = '';
      for (let i = 0; i < totalPips; i++) {
        const isBonus = i >= u.maxAp && i < u.ap;
        pips += `<span class="st-pip${isBonus ? ' bonus' : (i < u.ap ? ' on' : '')}"></span>`;
      }
      if (stamEl.dataset.sig !== `${u.ap}/${u.maxAp}`) {
        stamEl.dataset.sig = `${u.ap}/${u.maxAp}`;
        stamEl.innerHTML = pips;
      }
    }

    const tags = [];
    if (u.id === 'ryan' && u.passiveAvailable) tags.push('<span class="utag anvil">铁砧就绪</span>');
    if (u.team === 'enemy' && isEnemyFlanked(state, u)) tags.push('<span class="utag flank">夹击</span>');
    if (hasStatus(u, 'unbalanced')) tags.push('<span class="utag unbal">失衡</span>');
    if (hasStatus(u, 'stunned')) tags.push('<span class="utag stun">眩晕</span>');
    if (hasStatus(u, 'shattered')) tags.push('<span class="utag break">破甲</span>');
    el.querySelector('.uhp-tags').innerHTML = tags.join('');

    const dmgEl = el.querySelector('.uhp-dmg-pill');
    if (hit) {
      dmgEl.style.display = 'inline-block';
      dmgEl.className = `uhp-dmg-pill${hit.lethal ? ' lethal' : ''}`;
      dmgEl.textContent = hit.lethal ? `斩杀 -${hit.totalDmg}` : `-${hit.totalDmg}${hit.armorBreak ? ' 破甲' : ''}`;
    } else {
      dmgEl.style.display = 'none';
    }
  }
}

// ==================== UI & OVERLAY SYNC ====================
function syncOverlaysAndHUD() {
  const unit = getActiveUnit();
  const targetHex = state.lockedHex || state.hoverHex;
  const validTargets = state.selectedAction ? getValidTargets(state, unit, state.selectedAction) : null;
  const preview = (state.selectedAction && targetHex) ? evaluateActionPreview(state, unit, state.selectedAction, targetHex) : null;

  // Forged Iron Heraldic Turn Shield + Bond Bar + Quest (任务) Medallion (A-1)
  const turnBadge = document.getElementById('turn-badge');
  const turnNumEl = document.getElementById('turn-num-text');
  const turnPhaseEl = document.getElementById('turn-phase-text');
  if (turnNumEl) turnNumEl.textContent = `第 ${state.turn} 回合`;
  if (turnPhaseEl) turnPhaseEl.textContent = state.phase === 'player' ? '我方行动' : '敌方行动';
  turnBadge.classList.toggle('enemy-phase', state.phase === 'enemy');
  document.getElementById('bond-fill').style.width = `${state.bondGauge}%`;
  document.getElementById('bond-pct').textContent = `${state.bondGauge}%`;
  document.getElementById('bond-meter-pill').classList.toggle('ready', state.bondGauge >= 100);
  const liveStars = evaluateCampaignStars(state);
  document.getElementById('obj-mini-stars').innerHTML = liveStars.items
    .map((it) => `<span class="obj-ms ${it.status}">★</span>`)
    .join('');
  document.getElementById('bgm-toggle').classList.toggle('audio-on', audio.bgmEnabled);
  document.getElementById('audio-toggle').classList.toggle('audio-on', audio.enabled);
  document.getElementById('grid-toggle').classList.toggle('active', state.showGrid);
  document.getElementById('terrain-aid-toggle').classList.toggle('active', state.showTerrainAid);

  // Undo Move button enabled state & End-Turn pulse nudge when all heroes spend 100% stamina!
  const undoBtn = document.getElementById('btn-undo-move');
  if (undoBtn) {
    undoBtn.disabled = !state.lastMoveUndo || state.isBusy || state.phase !== 'player' || Boolean(state.backstabWindow);
  }
  const endTurnBtn = document.getElementById('btn-end-turn');
  if (endTurnBtn) {
    const allSpent = state.phase === 'player' && !state.isBusy && !state.backstabWindow && !state.battleEnded
      && getPlayerUnits(state).every((p) => p.ap <= 0);
    endTurnBtn.classList.toggle('pulse-ready', allSpent);
  }

  // Top-center Step Guide Pill (Bond Ult 2-step prompt OR Inspected Enemy Threat Range!)
  if (stepGuidePillEl) {
    if (state.selectedAction === 'bond_ult' && !state.isBusy) {
      stepGuidePillEl.className = 'visible';
      stepGuidePillEl.textContent = !state.ultTargetHex
        ? '✦ 铁砧破阵杀 · 第 1/2 步：请点击被骑盾 180° 夹击的金色目标敌军'
        : '✦ 铁砧破阵杀 · 第 2/2 步：请点击紫色高亮格，指定阿晨反蹬回撤落点';
    } else if (!state.selectedAction && state.inspectedEnemyId && !state.isBusy) {
      const insp = getUnitById(state, state.inspectedEnemyId);
      if (insp && insp.hp > 0) {
        stepGuidePillEl.className = 'visible threat';
        stepGuidePillEl.textContent = `◆ 「${insp.name}」威胁范围（移动 ${insp.moveRange} 格 · 射程 ${insp.atkRange} 格 · 攻 ${insp.atkPower}）· 点击空白处关闭`;
      } else {
        stepGuidePillEl.className = '';
      }
    } else {
      stepGuidePillEl.className = '';
    }
  }

  // Terrain hover pill
  if (state.hoverHex && !state.isBusy) {
    const t = getTile(state, state.hoverHex.q, state.hoverHex.r);
    if (t) {
      const info = TERRAIN_INFO[t.terrain];
      terrainTooltipEl.innerHTML = `<strong>${info.label}</strong><span>(${t.col + 1},${t.row + 1}) · ${info.bonus}</span>`;
      terrainTooltipEl.classList.add('visible');
    }
  } else {
    terrainTooltipEl.classList.remove('visible');
  }

  // Highlight active hero ground ring & sync 3D cornered flanked posture on surrounded enemies!
  for (const u of state.units) {
    const a = actorMgr.getActor(u.id);
    if (!a) continue;
    a.setSelectedHighlight(u.id === state.activeUnitId && state.phase === 'player');
    if (u.team === 'enemy') {
      a.setFlankedState(u.hp > 0 && isEnemyFlanked(state, u));
    }
  }

  // Grid & Ground Tactical Decals (rebuilt strictly on signature change)
  const bwSig = state.backstabWindow ? `${state.backstabWindow.backUnitId}->${state.backstabWindow.targetId}` : 'none';
  const ovSig = `${state.showGrid}|${state.showTerrainAid}|${bwSig}|${state.inspectedEnemyId || ''}|${state.activeUnitId}|${state.selectedAction}|${state.ultTargetHex?.q},${state.ultTargetHex?.r}|${targetHex?.q},${targetHex?.r}|${state.lockedHex?.q},${state.lockedHex?.r}|${state.overwatchReady}|${state.units.map(u=>`${u.q},${u.r},${u.hp}`).join(';')}`;
  if (ovSig !== lastOverlaySig) {
    lastOverlaySig = ovSig;
    terrain.setGridVisibility(state.showGrid, Boolean(state.selectedAction || state.inspectedEnemyId));
    const flankPairs = [];
    for (const e of getEnemyUnits(state)) {
      for (const p of getFlankingPairs(state, e)) flankPairs.push({ ...p, enemy: e });
    }
    const inspectedEnemy = state.inspectedEnemyId ? getUnitById(state, state.inspectedEnemyId) : null;
    const threatRange = (!state.selectedAction && inspectedEnemy && inspectedEnemy.hp > 0)
      ? computeEnemyThreatRange(state, inspectedEnemy)
      : null;
    terrain.renderTacticalOverlays({ state, validTargets, preview, activeUnit: unit, flankPairs, threatRange });
  }

  // In-World Confirm Pill
  const cSig = (state.lockedHex && preview && !state.isBusy) ? `${state.selectedAction}:${state.lockedHex.q},${state.lockedHex.r}` : 'hidden';
  if (cSig !== lastConfirmSig) {
    lastConfirmSig = cSig;
    if (cSig === 'hidden') {
      confirmPillEl.classList.remove('visible');
    } else {
      const net = preview.apCost - (preview.apRefund || 0);
      document.getElementById('wcp-label').textContent = `${SKILLS[state.selectedAction].name} (-${net}体力)`;
      confirmPillEl.classList.add('visible');
      positionFloatingMenus();
    }
  }

  buildUnitMenuDOM();
  const effectivePreview = state.backstabWindow ? {
    type: 'backstab',
    unit: getUnitById(state, state.backstabWindow.backUnitId),
    apCost: 1,
    apRefund: 0,
    hits: [{
      unit: state.backstabWindow.critPreview.target,
      totalDmg: state.backstabWindow.critPreview.totalDmg,
      remainHp: state.backstabWindow.critPreview.remainHp,
      lethal: state.backstabWindow.critPreview.lethal,
      lines: state.backstabWindow.critPreview.lines
    }]
  } : preview;
  renderForecastPanel(effectivePreview, targetHex);
  updateUnitLabels(effectivePreview);
  updateTerrainAidBadges();
}

function renderForecastPanel(preview, targetHex) {
  const el = document.getElementById('forecast-content');
  const title = document.getElementById('forecast-title');
  const intelPanel = document.getElementById('intel-float-panel');
  const unit = preview?.unit || getActiveUnit();

  if (preview) {
    const hasHits = Boolean(preview.hits && preview.hits.length > 0);
    if (intelPanel) intelPanel.classList.toggle('enemy-focus', hasHits);
    title.textContent = preview.type === 'backstab'
      ? '破绽背刺 · 必定暴击'
      : `行动预判 · ${SKILLS[state.selectedAction]?.name || ''}`;
    const net = preview.apCost - (preview.apRefund || 0);
    const afterAp = Math.max(0, unit.ap - preview.apCost + (preview.apRefund || 0));
    let html = `<div class="ap-strip"><span>${unit.name} 体力：<b>${unit.ap}</b> → <b class="gold">${afterAp}</b></span><span class="${preview.apRefund ? 'grn' : 'red'}">耗 ${preview.apCost}${preview.apRefund ? ` · 返+${preview.apRefund} (净-${net})` : ''}</span></div>`;

    if (preview.type === 'move' || preview.type === 'leap') {
      const dt = getTile(state, preview.targetHex.q, preview.targetHex.r);
      html += `<div class="fc-card move"><div class="fc-top"><strong>${preview.type === 'leap' ? '越障跃迁落点' : '逐格行军路径'}</strong><span>格(${dt.col+1},${dt.row+1}) · ${TERRAIN_INFO[dt.terrain].label}</span></div><div class="fc-note">${TERRAIN_INFO[dt.terrain].bonus}</div>${preview.futureFlanks?.length ? '<div class="fc-note gold">✦ 抵达后与友军形成 180° 夹击！</div>' : ''}</div>`;
    } else if (preview.type === 'fortify') {
      html += `<div class="fc-card move"><div class="fc-top"><strong>铁壁固守</strong><span>自身架势</span></div><div class="fc-note">举盾撑住：护甲 +12、铁砧追击 +15 伤、战意 +50%。</div></div>`;
    } else if (preview.type === 'overwatch') {
      html += `<div class="fc-card move"><div class="fc-top"><strong>警戒封锁区</strong><span>覆盖 ${preview.zone.length} 格</span></div><div class="fc-note">敌军进入或被击退入警戒区，艾琳自动放箭造成 45 无视护甲伤害！</div></div>`;
    }

    for (const h of preview.hits || []) {
      const remPct = Math.max(0, Math.round((h.remainHp / h.unit.maxHp) * 100));
      html += `
        <div class="fc-card ${preview.type === 'bond_ult' ? 'ult' : (h.lethal ? 'kill' : 'atk')}">
          <div class="fc-top"><strong>${h.unit.name}</strong><span class="${h.lethal ? 'kill-tag' : ''}">${h.lethal ? '预计斩杀' : `-${h.totalDmg} HP`}</span></div>
          <div class="intel-stat-row">
            <div class="intel-hp-wrap">
              <div class="intel-hp-bar">
                <div class="intel-hp-fill enemy" style="width:${remPct}%;"></div>
                <div class="intel-hp-txt">${h.unit.hp} → ${h.remainHp} / ${h.unit.maxHp}</div>
              </div>
            </div>
            <div class="intel-armor-shield" title="目标护甲">${h.unit.armor}</div>
          </div>
          <div class="fc-formula">
            ${h.lines.map(l => `<div class="f-row${l.isAssist ? ' assist' : ''}"><span>${l.label}</span><span>${l.val}</span></div>`).join('')}
            <div class="f-row tot"><span>命中结算伤害</span><span>-${h.totalDmg} HP</span></div>
          </div>
        </div>`;
    }
    el.innerHTML = html;
    return;
  }

  const hoveredUnit = targetHex ? getUnitAt(state, targetHex.q, targetHex.r) : null;
  const inspectedEnemy = state.inspectedEnemyId ? getUnitById(state, state.inspectedEnemyId) : null;
  const focusUnit = hoveredUnit || (inspectedEnemy && inspectedEnemy.hp > 0 ? inspectedEnemy : unit);

  if (focusUnit && focusUnit.hp > 0) {
    const isEnemy = focusUnit.team === 'enemy';
    if (intelPanel) intelPanel.classList.toggle('enemy-focus', isEnemy);
    title.textContent = isEnemy ? `敌军情报 · ${focusUnit.name}` : `我方单位 · ${focusUnit.name}`;
    const ft = getTile(state, focusUnit.q, focusUnit.r);
    const hpPct = Math.max(0, Math.round((focusUnit.hp / focusUnit.maxHp) * 100));
    const extraMeta = isEnemy
      ? `移动 <b>${focusUnit.moveRange}</b> 格 · 射程 <b>${focusUnit.atkRange}</b> 格 · 攻击 <b>${focusUnit.atkPower}</b>`
      : `体力 <b>${focusUnit.ap} / ${focusUnit.maxAp}</b> · ${focusUnit.passiveName}（${focusUnit.passiveAvailable ? '就绪' : '已触发'}）`;

    let hoveredTileNote = '';
    if (targetHex && !hoveredUnit) {
      const ht = getTile(state, targetHex.q, targetHex.r);
      if (ht) {
        hoveredTileNote = `<div class="fc-note">悬停地块：<b>${TERRAIN_INFO[ht.terrain].label}</b> (${ht.col + 1},${ht.row + 1}) — ${TERRAIN_INFO[ht.terrain].bonus}</div>`;
      }
    }

    el.innerHTML = `
      <div class="fc-card">
        <div class="fc-top"><strong>${focusUnit.name}</strong><span>${focusUnit.role}</span></div>
        <div class="intel-stat-row">
          <div class="intel-hp-wrap">
            <div class="intel-hp-bar">
              <div class="intel-hp-fill${isEnemy ? ' enemy' : ''}" style="width:${hpPct}%;"></div>
              <div class="intel-hp-txt">HP ${focusUnit.hp} / ${focusUnit.maxHp}</div>
            </div>
          </div>
          <div class="intel-armor-shield" title="护甲值">${focusUnit.armor}</div>
        </div>
        <div class="fc-hp">${extraMeta}</div>
        ${ft ? `<div class="fc-note">驻守地形：${TERRAIN_INFO[ft.terrain].label}（${TERRAIN_INFO[ft.terrain].bonus}）</div>` : ''}
        ${focusUnit.passiveDesc ? `<div class="fc-note gold">✦ ${focusUnit.passiveName}：${focusUnit.passiveDesc}</div>` : ''}
        ${hoveredTileNote}
      </div>`;
    return;
  }

  if (intelPanel) intelPanel.classList.remove('enemy-focus');
  title.textContent = '单位与地形情报';
  el.innerHTML = `<div class="fc-empty">点击战场上的 <b>阿晨</b>、<b>雷恩</b> 或 <b>艾琳</b> 呼出六角符文技能轮盘；点击敌军查看威胁范围。</div>`;
}

function renderLogs() {
  document.getElementById('log-entries').innerHTML = state.logs
    .map(l => `<div class="log-item log-${l.type}">${l.text}</div>`)
    .join('');
}

// ==================== FRAME-EXACT ACTION EXECUTION & CINEMATIC SLOW-MO CHOREOGRAPHY ====================
async function executePlayerAction(preview) {
  if (!preview || state.isBusy) return;
  audio.unlock();
  const unit = preview.unit;
  const actor = actorMgr.getActor(unit.id);

  // Lock input until action finishes
  state.isBusy = true;
  state.menuOpen = false;
  state.lockedHex = null;
  state.selectedAction = null;
  state.ultTargetHex = null;
  state.inspectedEnemyId = null;
  // Preserve 1-step Undo ONLY for pure Move actions (any combat/skill clears undo!)
  if (preview.type === 'move') {
    state.lastMoveUndo = { unitId: unit.id, fromQ: unit.q, fromR: unit.r, apSpent: preview.apCost };
  } else {
    state.lastMoveUndo = null;
  }
  hideSkillTooltip();
  syncOverlaysAndHUD();

  // Deduct stamina once on confirmed execution
  unit.ap = Math.max(0, unit.ap - preview.apCost);

  // If a flanked enemy survives a frontal attack (whether blocking or hit!),
  // IMMEDIATELY trigger slow-motion & open the 2.0-second QTE backstab window ON IMPACT!
  let liveBackstab = false;
  let frontFinishResolve = null;
  const frontFinishPromise = new Promise((res) => { frontFinishResolve = res; });

  try {
    if (preview.type === 'move') {
      cameraCtrl.focusAction(actor.getWorldPos(), 1.48);
      await actor.walkPath(preview.path, audio, cameraCtrl);
      const t = getTile(state, unit.q, unit.r);
      pushLog('cyan', `${unit.name}${actor.mount ? '策马行军' : '沿路径步行'}至 (${t.col + 1},${t.row + 1})。`);
    }

    else if (preview.type === 'attack_sword' || preview.type === 'attack_shield') {
      const h = preview.hits[0];
      const targetActor = actorMgr.getActor(h.unit.id);
      const isCav = unit.unitClass === 'cavalry';
      const mid = actor.getWorldPos().lerp(targetActor.getWorldPos(), 0.5);
      cameraCtrl.focusAction(mid, 1.92);

      await actor.approachForMelee(targetActor, audio, { contactDist: isCav ? 1.50 : 1.12, charge: isCav });

      const clip = isCav
        ? ['1H_Melee_Attack_Stab', '1H_Melee_Attack_Slice_Horizontal']
        : ['1H_Melee_Attack_Chop', '1H_Melee_Attack_Slice_Diagonal'];

      let hitAnim = null;
      await actor.playOnce(clip, {
        speed: isCav ? 1.24 : 1.18,
        lungeDist: isCav ? 0.36 : 0.22,
        swingRatio: 0.22,
        onSwingFrame: () => {
          audio.playSfx(isCav ? 'sword_heavy' : 'sword_slash1', { volume: 0.90 });
        },
        hitRatio: 0.44,
        onHitFrame: () => {
          h.unit.hp = h.remainHp;
          recordCombatStat(unit.id, h.totalDmg, h.lethal, { combo: h.flanked ? 1 : 0 });
          targetActor.flashHit(0xfff5d6, 0.11);
          actorMgr.spawnSlashArc(actor.getWorldPos(), actor.root.rotation.y, {
            radius: isCav ? 2.05 : 1.55,
            sweepRad: isCav ? Math.PI * 0.45 : Math.PI * 0.68,
            color: isCav ? 0x7dd3fc : 0xfef08a
          });
          const backAlly = !h.lethal ? getFlankBackAlly(state, unit, h.unit) : null;

          if (backAlly) {
            // === IMMEDIATE SLOW-MO + 2.0s QTE WINDOW RIGHT ON FRONTAL IMPACT! ===
            const stance = targetActor.playSlowMoOpening(actor.getWorldPos());
            audio.playSfx(stance === 'block' ? 'armor_clank' : 'hit_thud', { volume: 0.94 });
            audio.playUnitHit(h.unit, false, { delaySec: 0.02 });
            actorMgr.globalTimeScale = 0.16; // Immediately slow down enemy stagger/guard-break motion!
            actor.timeScale = 4.5;           // Frontal attacker finishes follow-through smoothly
            cameraCtrl.addShake(isCav ? 0.22 : 0.18);
            spawnFloatingText(targetActor.getWorldPos(), `-${h.totalDmg} ${stance === 'block' ? '🛡格挡硬直!' : '⚡受击破绽!'}`, '#fde047');
            liveBackstab = true;
            enterBackstabWindow({ frontUnit: unit, backUnit: backAlly, target: h.unit, stance, frontActor: actor, frontFinishPromise });
          } else {
            audio.playSfx(h.lethal ? 'armor_shatter' : 'hit_thud', { volume: 0.92 });
            audio.playUnitHit(h.unit, h.lethal, { delaySec: 0.015 });
            triggerMicroHitstop(58, 0.12);
            cameraCtrl.addShake(isCav ? 0.22 : 0.18);
            spawnFloatingText(targetActor.getWorldPos(), h.lethal ? `☠ 斩杀 -${h.totalDmg}` : `-${h.totalDmg}`, '#f43f5e');
            hitAnim = targetActor.playHitReaction(h.lethal, actor.getWorldPos());
          }
          updateUnitLabels(null);
        }
      });
      if (hitAnim) await hitAnim;
      await actor.returnToOwnHex(audio);

      if (preview.triggersPassive) {
        unit.passiveAvailable = false;
        unit.ap = Math.min(unit.maxAp, unit.ap + 1);
        spawnFloatingText(actor.getWorldPos(), '+1 体力 合围破胆', '#22c55e');
        pushLog('green', '✦ 阿晨触发被动【合围破胆】，返还 +1 体力！');
      }
      if (h.lethal) audio.playKillVoice(unit.id);
      pushLog('damage', `${unit.name}${isCav ? '策马骑枪突刺' : '挥剑斩击'}「${h.unit.name}」造成 ${h.totalDmg} 伤害${h.lethal ? '（击倒！）' : '。'}`);
    }

    else if (preview.type === 'attack_bow' || preview.type === 'snipe') {
      if (preview.type === 'snipe') unit.cooldowns.snipe = SKILLS.snipe.cooldown;
      const h = preview.hits[0];
      const targetActor = actorMgr.getActor(h.unit.id);
      cameraCtrl.focusAction(actor.getWorldPos(), 1.74);
      await actor.turnToWorldPos(targetActor.getWorldPos().x, targetActor.getWorldPos().z, 150);

      // Single Fluid Archery Motion (NO double bow-raise windup!):
      // Smoothly raise bow & draw string once in 2H_Ranged_Aiming -> seamless crossfade to 2H_Ranged_Shoot release!
      actor.setBowDrawState('nocked');
      actor.playLoop(['2H_Ranged_Aiming'], 0.08, 1.32);
      audio.playSfx('unsheathe', { volume: 0.30, playbackRate: 1.38 });
      await sleep(110);
      actor.setBowDrawState('drawn');
      if (preview.type === 'snipe' && !h.lethal) {
        audio.playVoice('aileen_assist', 'aileen', '艾琳 · 高地弓手', '落网了！箭矢已至！');
      }
      await sleep(180);

      // Seamless release directly from drawn aim pose -> launch +Z arrow from bow_muzzle on exact 0.16 frame!
      let arrowPromise = null;
      const shootP = actor.playOnce(['2H_Ranged_Shoot'], {
        fade: 0.04,
        speed: 1.24,
        events: [{
          ratio: 0.16,
          fn: () => {
            actor.setBowDrawState('released');
            audio.playSfx('bow_shoot', { volume: 0.96 });
            cameraCtrl.focusAction(targetActor.getWorldPos(), 1.78);
            arrowPromise = actorMgr.launchProjectile(actor, targetActor, { isMagic: false, isSnipe: preview.type === 'snipe' });
          }
        }]
      });
      while (!arrowPromise) await sleep(16);
      await arrowPromise;

      h.unit.hp = h.remainHp;
      targetActor.flashHit(preview.armorBreak ? 0xfef08a : 0xffffff, 0.12);
      recordCombatStat('aileen', h.totalDmg, h.lethal, { combo: preview.armorBreak ? 1 : 0, armorBreak: preview.armorBreak || 0 });
      if (preview.armorBreak && h.unit.hp > 0) {
        h.unit.armor = Math.max(0, h.unit.armor - preview.armorBreak);
        addStatus(h.unit, 'shattered');
        actorMgr.spawnArmorShards(targetActor.getWorldPos(), 10, 0xfde047);
        audio.playArmorBreakImpact();
        audio.playUnitHit(h.unit, h.lethal, { delaySec: 0.02 });
        spawnFloatingText(targetActor.getWorldPos(), `破甲 -${preview.armorBreak}`, '#fde047');
      } else {
        audio.playSfx('hit_thud', { volume: 0.88 });
        audio.playUnitHit(h.unit, h.lethal, { delaySec: 0.015 });
      }
      cameraCtrl.addShake(0.16);
      spawnFloatingText(targetActor.getWorldPos(), h.lethal ? `☠ 狙杀 -${h.totalDmg}` : `-${h.totalDmg}`, '#4ade80');
      updateUnitLabels(null);
      await Promise.all([shootP, targetActor.playHitReaction(h.lethal, actor.getWorldPos())]);
      actor.playIdle(0.16);
      if (h.lethal) audio.playKillVoice('aileen');
      pushLog('green', `艾琳射出箭矢命中「${h.unit.name}」造成 ${h.totalDmg} 伤${preview.armorBreak ? `并破甲 -${preview.armorBreak}` : ''}${h.lethal ? '（击倒！）' : '！'}`);
    }

    else if (preview.type === 'leap') {
      unit.cooldowns.leap = SKILLS.leap.cooldown;
      const dst = axialToWorldXZ(preview.targetHex.q, preview.targetHex.r);
      cameraCtrl.focusAction(new THREE.Vector3(dst.x, terrain.getHeight(dst.x, dst.z), dst.z), 1.66);
      audio.playHorseNeigh({ volume: 0.56, playbackRate: 1.04 });
      await actor.leapToHex(preview.targetHex, 2.75, ['Jump_Full_Long', 'Jump_Full_Short'], 560, audio);
      audio.playSfx('body_slam', { volume: 0.88 });
      actorMgr.spawnShockwaveRing(actor.getWorldPos(), { maxRadius: 2.75, color: 0xf59e0b, durationSec: 0.42 });
      cameraCtrl.addShake(0.26);

      const hitAnims = [];
      let killedAny = false;
      for (const h of preview.hits) {
        h.unit.hp = h.remainHp;
        recordCombatStat('achen', h.totalDmg, h.lethal, { combo: preview.futureFlanks.length > 0 ? 1 : 0 });
        if (h.lethal) killedAny = true;
        addStatus(h.unit, 'unbalanced');
        const ta = actorMgr.getActor(h.unit.id);
        ta.flashHit(0xfdba74, 0.12);
        audio.playUnitHit(h.unit, h.lethal, { delaySec: 0.02 });
        spawnFloatingText(ta.getWorldPos(), h.lethal ? `☠ -${h.totalDmg}` : `-${h.totalDmg} 失衡`, '#fb923c');
        hitAnims.push(ta.playHitReaction(h.lethal, actor.getWorldPos()));
      }
      updateUnitLabels(null);
      await Promise.all(hitAnims);

      if (killedAny) {
        audio.playKillVoice('achen');
      } else if (preview.futureFlanks.length > 0) {
        addBondGauge(50);
        audio.playVoice('achen_leap', 'achen', '阿晨 · 鹰翼破阵骑', '防线已开，雷恩，夹击就位！');
        pushLog('gold', `阿晨策马跃阵震慑 ${preview.hits.length} 敌，形成 180° 夹击（战意 +50%）！`);
      }
    }

    else if (preview.type === 'bash') {
      // =========================================================================
      // UNIFIED SLOW-MOTION AIRBORNE KNOCKBACK CHOREOGRAPHY FOR [破盾冲撞]!
      // Reuses the exact same physics arc & frame-synced counter-impact as Bond Ult:
      //  - Into Ryan Shield -> 0.30x slow-mo airborne flight -> synced Block_Attack counter-smash -> blasted back to hex!
      //  - Into Rock Boulder -> 0.34x slow-mo airborne flight -> exact rock-face hitstop & shards -> bounced back to hex!
      //  - Into Rear Enemy -> 0.36x airborne collision -> double hit recoil -> bounced back to hex!
      //  - Open Hex -> forceful airborne knockback arc & ground crash!
      // =========================================================================
      unit.cooldowns.bash = SKILLS.bash.cooldown;
      const primary = preview.hits[0];
      const targetActor = actorMgr.getActor(primary.unit.id);
      const ryan = getUnitById(state, 'ryan');
      const ryanActor = actorMgr.getActor('ryan');
      const origTargetPos = targetActor.getWorldPos();
      const pushXZ = axialToWorldXZ(preview.pushHex.q, preview.pushHex.r);
      const pushWorldPos = new THREE.Vector3(pushXZ.x, terrain.getHeight(pushXZ.x, pushXZ.z), pushXZ.z);

      cameraCtrl.focusAction(actor.getWorldPos().lerp(origTargetPos, 0.5), 1.94);
      audio.playHorseNeigh({ volume: 0.58, playbackRate: 1.02 });
      await actor.approachForMelee(targetActor, audio, { contactDist: 1.48, charge: true });

      const assistVal = preview.ryanAssist ? (35 + (ryan.fortifyActive ? 15 : 0)) : 0;
      const owVal = preview.aileenAssist ? SKILLS.overwatch.owDmg : 0;
      const initDmg = Math.max(10, primary.totalDmg - assistVal - owVal);

      let launchSequenceP = null;
      await actor.playOnce(['1H_Melee_Attack_Stab', '1H_Melee_Attack_Slice_Horizontal'], {
        speed: 1.24,
        lungeDist: 0.42,
        swingRatio: 0.20,
        onSwingFrame: () => audio.playSfx('sword_heavy', { volume: 0.94 }),
        hitRatio: 0.42,
        onHitFrame: () => {
          audio.playSfx('shield_impact', { volume: 0.95 });
          audio.playUnitHit(primary.unit, false, { delaySec: 0.015 });
          targetActor.flashHit(0xfff4d2, 0.11);
          actorMgr.spawnSlashArc(actor.getWorldPos(), actor.root.rotation.y, { radius: 2.1, sweepRad: Math.PI * 0.52, color: 0x38bdf8 });
          cameraCtrl.addShake(0.24);
          spawnFloatingText(origTargetPos, `-${initDmg} 击飞`, '#f43f5e');

          // Immediately trigger slow-motion airborne knockback right on the lance impact frame!
          launchSequenceP = (async () => {
            if (preview.ryanAssist && ryan && ryanActor) {
              // --- CASE A: AIRBORNE INTO RYAN'S SHIELD (SYNCED ANVIL COUNTER-SMASH!) ---
              ryan.passiveAvailable = false;
              addBondGauge(50);
              const ryanPos = ryanActor.getWorldPos();
              const dirRT = origTargetPos.clone().sub(ryanPos);
              const inFrontRyan = ryanPos.clone().addScaledVector(dirRT.normalize(), Math.min(1.16, dirRT.length() * 0.52));
              audio.playVoice('ryan_assist', 'ryan', '雷恩 · 王室重盾卫', '干得漂亮，阿晨！');
              await ryanActor.turnToWorldPos(origTargetPos.x, origTargetPos.z, 90);

              actorMgr.globalTimeScale = 0.30;
              cameraCtrl.focusAction(inFrontRyan, 2.22);

              const flightSimSec = 0.22;
              const startRatio = 0.30;
              const rHitRatio = 0.44;
              const blkDur = ryanActor.getClipDuration(['Block_Attack']);
              const syncedSpd = (blkDur * rHitRatio) / (flightSimSec * (1 - startRatio));

              let rSwingStarted = false;
              let rSwingP = null;
              let rImpactRes;
              const rImpactReady = new Promise((r) => { rImpactRes = r; });

              await targetActor.flyLaunchTo(inFrontRyan, {
                arcHeight: 1.22,
                tiltBackRad: -0.92,
                simDurationSec: flightSimSec,
                faceFromPos: actor.getWorldPos(),
                onProgress: (p) => {
                  if (!rSwingStarted && p >= startRatio) {
                    rSwingStarted = true;
                    rSwingP = ryanActor.playOnce(['Block_Attack'], {
                      fade: 0.05,
                      speed: syncedSpd,
                      lungeDist: 0.32,
                      swingRatio: 0.20,
                      onSwingFrame: () => audio.playSfx('sword_slash2', { volume: 0.90, playbackRate: 0.90 }),
                      hitRatio: rHitRatio,
                      onHitFrame: () => rImpactRes()
                    });
                  }
                }
              });

              await rImpactReady;
              actorMgr.globalTimeScale = 0.10;
              audio.playArmorBreakImpact({ slowMo: true });
              audio.playUnitHit(primary.unit, primary.lethal, { delaySec: 0.02 });
              cameraCtrl.addShake(0.36);
              primary.unit.armor = Math.max(0, primary.unit.armor - preview.armorBreak);
              addStatus(primary.unit, 'shattered');
              actorMgr.spawnArmorShards(inFrontRyan, 18, 0xfde047);
              spawnFloatingText(inFrontRyan, `🛡 铁砧追击 -${assistVal} 破甲-10`, '#fde047');
              await sleep(170);

              // Blast target BACK through the air to original hex!
              actorMgr.globalTimeScale = 0.42;
              cameraCtrl.focusAction(origTargetPos, 2.0);
              await targetActor.flyLaunchTo(origTargetPos, {
                arcHeight: 1.42,
                tiltBackRad: -1.12,
                simDurationSec: 0.23,
                faceFromPos: ryanPos
              });
              actorMgr.globalTimeScale = 1.0;
              audio.playSfx('body_slam', { volume: 0.96 });
              actorMgr.spawnShockwaveRing(origTargetPos, { maxRadius: 2.1, color: 0xfde047 });
              cameraCtrl.addShake(0.22);
              if (rSwingP) await rSwingP;
              ryanActor.playIdle(0.16);
              pushLog('gold', `⚡ 雷恩反挥重盾发动【铁砧追击】，追加 +${assistVal} 伤、破甲 -10 并将敌军击回眩晕！`);
            }
            else if (preview.collisionType === 'wall' || preview.collisionType === 'enemy_collision' || preview.collisionType === 'ally_collision') {
              // --- CASE B: AIRBORNE SLAM INTO BOULDER OR REAR UNIT + REBOUND CRASH! (P0 FIX!) ---
              const dirPush = pushWorldPos.clone().sub(origTargetPos);
              const impactPt = origTargetPos.clone().addScaledVector(dirPush.normalize(), Math.min(1.55, dirPush.length() * 0.65));

              actorMgr.globalTimeScale = 0.34;
              cameraCtrl.focusAction(impactPt, 2.08);
              await targetActor.flyLaunchTo(impactPt, {
                arcHeight: 1.05,
                tiltBackRad: -0.90,
                simDurationSec: 0.20,
                faceFromPos: actor.getWorldPos()
              });

              // Exact rock/unit impact hitstop + shatter + secondary stagger!
              actorMgr.globalTimeScale = 0.12;
              audio.playArmorBreakImpact();
              audio.playUnitHit(primary.unit, primary.lethal, { delaySec: 0.02 });
              targetActor.flashHit(0xfde047, 0.13);
              cameraCtrl.addShake(0.34);
              actorMgr.spawnArmorShards(impactPt, 14, preview.collisionType === 'wall' ? 0xd6c3a3 : 0xf59e0b);
              actorMgr.spawnShockwaveRing(impactPt, { maxRadius: 2.25, color: 0xf59e0b });
              spawnFloatingText(impactPt, preview.collisionType === 'wall' ? '💥 撞岩重创 · 眩晕!' : '💥 连环撞击 · 眩晕!', '#f59e0b');

              if (preview.hits[1]) {
                preview.hits[1].unit.hp = preview.hits[1].remainHp;
                const secA = actorMgr.getActor(preview.hits[1].unit.id);
                secA.flashHit(0xfdba74, 0.12);
                audio.playUnitHit(preview.hits[1].unit, preview.hits[1].lethal, { delaySec: 0.03 });
                spawnFloatingText(secA.getWorldPos(), `-${preview.hits[1].totalDmg} 波及`, '#fb923c');
                secA.playHitReaction(preview.hits[1].lethal, impactPt);
              }
              await sleep(145);

              // Bounce target BACK off the boulder/unit to crash on its original hex!
              actorMgr.globalTimeScale = 0.45;
              await targetActor.flyLaunchTo(origTargetPos, {
                arcHeight: 1.15,
                tiltBackRad: -1.02,
                simDurationSec: 0.21,
                faceFromPos: pushWorldPos
              });
              actorMgr.globalTimeScale = 1.0;
              audio.playSfx('body_slam', { volume: 0.96 });
              actorMgr.spawnShockwaveRing(origTargetPos, { maxRadius: 1.9, color: 0xd6c3a3 });
              cameraCtrl.addShake(0.22);
            }
            else {
              // --- CASE C: OPEN-HEX AIRBORNE KNOCKBACK LAUNCH! ---
              actorMgr.globalTimeScale = 0.55;
              cameraCtrl.focusAction(pushWorldPos, 1.88);
              await targetActor.flyLaunchTo(pushWorldPos, {
                arcHeight: 0.96,
                tiltBackRad: -0.82,
                simDurationSec: 0.24,
                faceFromPos: actor.getWorldPos()
              });
              actorMgr.globalTimeScale = 1.0;
              primary.unit.q = preview.pushHex.q;
              primary.unit.r = preview.pushHex.r;
              targetActor.syncToGrid(false);
              audio.playSfx('body_slam', { volume: 0.92 });
              cameraCtrl.addShake(0.18);
            }
          })();
        }
      });

      if (launchSequenceP) await launchSequenceP;
      const achenRet = actor.returnToOwnHex(audio);

      if (preview.aileenAssist) {
        const aileenActor = actorMgr.getActor('aileen');
        state.overwatchReady = false;
        state.overwatchHexes.clear();
        audio.playVoice('aileen_assist', 'aileen', '艾琳 · 高地弓手', '落网了！箭矢已至！');
        aileenActor.setBowDrawState('drawn');
        await aileenActor.turnToWorldPos(targetActor.getWorldPos().x, targetActor.getWorldPos().z, 110);
        let owArrow = null;
        const sp = aileenActor.playOnce(['2H_Ranged_Shoot'], {
          events: [{
            ratio: 0.16,
            fn: () => {
              aileenActor.setBowDrawState('released');
              audio.playSfx('bow_shoot', { volume: 0.95 });
              owArrow = actorMgr.launchProjectile(aileenActor, targetActor, { isSnipe: true });
            }
          }]
        });
        while (!owArrow) await sleep(16);
        await owArrow;
        targetActor.flashHit(0x86efac, 0.12);
        audio.playSfx('hit_thud', { volume: 0.88 });
        audio.playUnitHit(primary.unit, primary.lethal, { delaySec: 0.015 });
        spawnFloatingText(targetActor.getWorldPos(), `🏹 警戒狙击 -${owVal}`, '#4ade80');
        await sp;
        aileenActor.playIdle(0.16);
      }

      primary.unit.hp = primary.remainHp;
      recordCombatStat('achen', initDmg, !preview.ryanAssist && !preview.aileenAssist && primary.lethal, { combo: preview.collisionType !== 'knockback' ? 1 : 0 });
      if (preview.ryanAssist) recordCombatStat('ryan', assistVal, !preview.aileenAssist && primary.lethal, { combo: 1, armorBreak: preview.armorBreak || 0 });
      if (preview.aileenAssist) recordCombatStat('aileen', owVal, primary.lethal, { combo: 1 });
      if (preview.hits[1]) recordCombatStat('achen', preview.hits[1].totalDmg, preview.hits[1].lethal);
      if (primary.unit.hp > 0 && preview.collisionType !== 'knockback') addStatus(primary.unit, 'stunned');
      updateUnitLabels(null);
      await Promise.all([achenRet, targetActor.playHitReaction(primary.lethal)]);

      if (preview.triggersPassive) {
        unit.passiveAvailable = false;
        unit.ap = Math.min(unit.maxAp, unit.ap + 1);
        spawnFloatingText(actor.getWorldPos(), '+1 体力 合围破胆', '#22c55e');
        pushLog('green', '✦ 阿晨触发被动【合围破胆】，返还 +1 体力！');
      }
      if (primary.lethal || preview.hits[1]?.lethal) {
        audio.playKillVoice(preview.ryanAssist ? 'ryan' : 'achen');
      }
    }

    else if (preview.type === 'sweep') {
      unit.cooldowns.sweep = SKILLS.sweep.cooldown;
      const targetCenter = axialToWorldXZ(preview.targetHex.q, preview.targetHex.r);
      cameraCtrl.focusAction(actor.getWorldPos(), 1.84);
      await actor.turnToWorldPos(targetCenter.x, targetCenter.z, 130);
      const curPos = actor.getWorldPos();
      const dx = targetCenter.x - curPos.x, dz = targetCenter.z - curPos.z;
      const dLen = Math.max(0.1, Math.hypot(dx, dz));
      await actor.moveToWorldXZ(curPos.x + (dx / dLen) * 0.48, curPos.z + (dz / dLen) * 0.48, { durationMs: 170, runClip: true, audio });

      const hitAnims = [];
      let killedAny = false;
      await actor.playOnce(['1H_Melee_Attack_Slice_Horizontal', '2H_Melee_Attack_Spin'], {
        speed: 1.22,
        lungeDist: 0.30,
        swingRatio: 0.20,
        onSwingFrame: () => audio.playSfx('sword_slash2', { volume: 0.95 }),
        hitRatio: 0.44,
        onHitFrame: () => {
          audio.playSfx('armor_clank', { volume: 0.92 });
          actorMgr.spawnSlashArc(actor.getWorldPos(), actor.root.rotation.y, {
            radius: 2.75,
            sweepRad: Math.PI * 0.78,
            color: 0xf97316,
            durationSec: 0.30
          });
          cameraCtrl.addShake(0.28);
          preview.hits.forEach((h, idx) => {
            h.unit.hp = h.remainHp;
            recordCombatStat('achen', h.totalDmg, h.lethal, { combo: h.flanked ? 1 : 0 });
            if (h.lethal) killedAny = true;
            const ta = actorMgr.getActor(h.unit.id);
            ta.flashHit(0xfef08a, 0.12);
            audio.playUnitHit(h.unit, h.lethal, { delaySec: idx * 0.035 });
            const backAlly = (!liveBackstab && !h.lethal) ? getFlankBackAlly(state, unit, h.unit) : null;
            if (backAlly) {
              const stance = ta.playSlowMoOpening(actor.getWorldPos());
              actorMgr.globalTimeScale = 0.16;
              actor.timeScale = 4.5;
              spawnFloatingText(ta.getWorldPos(), `-${h.totalDmg} ${stance === 'block' ? '🛡格挡硬直!' : '⚡受击破绽!'}`, '#fde047');
              liveBackstab = true;
              enterBackstabWindow({ frontUnit: unit, backUnit: backAlly, target: h.unit, stance, frontActor: actor, frontFinishPromise });
            } else {
              spawnFloatingText(ta.getWorldPos(), h.lethal ? `☠ 斩杀 -${h.totalDmg}` : `-${h.totalDmg}`, '#f43f5e');
              hitAnims.push(ta.playHitReaction(h.lethal, actor.getWorldPos()));
            }
          });
          // P0 FIX: Only apply micro-hitstop when NOT entering slow-mo backstab!
          if (!liveBackstab) triggerMicroHitstop(62, 0.14);
          updateUnitLabels(null);
        }
      });
      await Promise.all([actor.returnToOwnHex(audio), ...hitAnims]);
      if (preview.triggersPassive) {
        unit.passiveAvailable = false;
        unit.ap = Math.min(unit.maxAp, unit.ap + 1);
        spawnFloatingText(actor.getWorldPos(), '+1 体力 合围破胆', '#22c55e');
      }
      if (killedAny) audio.playKillVoice('achen');
      pushLog('damage', `阿晨策马【裂阵横扫】命中 ${preview.hits.length} 名敌军！`);
    }

    else if (preview.type === 'bond_ult') {
      const achenActor = actorMgr.getActor('achen');
      const ryanActor = actorMgr.getActor('ryan');
      const h = preview.hits[0];
      const targetActor = actorMgr.getActor(h.unit.id);
      const origTargetPos = targetActor.getWorldPos();
      const ryanPos = ryanActor.getWorldPos();

      state.bondGauge = 0;
      preview.achen.cooldowns.bond_ult = SKILLS.bond_ult.cooldown;
      preview.ryan.cooldowns.bond_ult = SKILLS.bond_ult.cooldown;

      // Step 0: Optional Full-Screen Bond Ult CG Cutscene (if enabled in manifest) OR Sleek Heraldic Banner!
      const cgRes = await cutscene.play('bond_ult');
      if (!cgRes.played) {
        ultCutinEl.classList.add('active');
        audio.playSfx('unsheathe', { volume: 0.90 });
        audio.playHorseNeigh({ volume: 0.58, playbackRate: 1.0 });
        audio.playVoice('ryan_ult', 'ryan', '雷恩 · 羁绊合击', '干得漂亮，阿晨！铁砧破阵杀！');
        cameraCtrl.focusAction(origTargetPos.clone().lerp(ryanPos, 0.3), 2.15);
        await sleep(700);
        ultCutinEl.classList.remove('active');
      }

      await Promise.all([
        achenActor.turnToWorldPos(origTargetPos.x, origTargetPos.z, 110),
        ryanActor.turnToWorldPos(origTargetPos.x, origTargetPos.z, 110)
      ]);

      await achenActor.approachForMelee(targetActor, audio, { contactDist: 1.52, charge: true });

      const toTargetFromRyan = origTargetPos.clone().sub(ryanPos);
      const distRT = Math.max(0.5, toTargetFromRyan.length());
      const inFrontOfRyanPos = ryanPos.clone().addScaledVector(toTargetFromRyan.normalize(), Math.min(1.16, distRT * 0.52));

      const flight1SimSec = 0.24;
      const ryanStartRatio = 0.32;
      const ryanHitRatio = 0.44;
      const blockAttackDur = ryanActor.getClipDuration(['Block_Attack']);
      const syncedRyanSpeed = (blockAttackDur * ryanHitRatio) / (flight1SimSec * (1 - ryanStartRatio));

      let phase2DonePromise = null;
      let ryanSwingStarted = false;
      let ryanSwingPromise = null;

      const achenAttackP = achenActor.playOnce(['1H_Melee_Attack_Stab'], {
        speed: 1.25,
        lungeDist: 0.42,
        swingRatio: 0.18,
        onSwingFrame: () => audio.playSfx('sword_heavy', { volume: 0.96 }),
        hitRatio: 0.42,
        onHitFrame: () => {
          audio.playSfx('shield_impact', { volume: 0.95 });
          audio.playSfx('armor_shatter', { volume: 0.72, delaySec: 0.025 });
          audio.playUnitHit(h.unit, false, { delaySec: 0.02 });
          cameraCtrl.addShake(0.28);
          actorMgr.spawnArmorShards(origTargetPos, 14, 0x38bdf8);
          spawnFloatingText(origTargetPos, '⚡ 骑枪挑飞!', '#38bdf8');

          actorMgr.globalTimeScale = 0.28;
          cameraCtrl.focusAction(inFrontOfRyanPos, 2.28);

          phase2DonePromise = (async () => {
            let ryanImpactResolve;
            const ryanImpactReady = new Promise((res) => { ryanImpactResolve = res; });

            await targetActor.flyLaunchTo(inFrontOfRyanPos, {
              arcHeight: 1.28,
              tiltBackRad: -0.96,
              simDurationSec: flight1SimSec,
              faceFromPos: achenActor.getWorldPos(),
              onProgress: (p) => {
                if (!ryanSwingStarted && p >= ryanStartRatio) {
                  ryanSwingStarted = true;
                  ryanSwingPromise = ryanActor.playOnce(['Block_Attack'], {
                    fade: 0.05,
                    speed: syncedRyanSpeed,
                    lungeDist: 0.34,
                    swingRatio: 0.20,
                    onSwingFrame: () => audio.playSfx('sword_slash2', { volume: 0.92, playbackRate: 0.88 }),
                    hitRatio: ryanHitRatio,
                    onHitFrame: () => ryanImpactResolve()
                  });
                }
              }
            });

            await ryanImpactReady;

            actorMgr.globalTimeScale = 0.08;
            audio.playArmorBreakImpact({ slowMo: true });
            audio.playUnitHit(h.unit, h.lethal, { delaySec: 0.02 });
            cameraCtrl.addShake(0.42);

            h.unit.armor = Math.max(0, h.unit.armor - 12);
            addStatus(h.unit, 'shattered');
            h.unit.hp = h.remainHp;
            const achenShare = Math.round(h.totalDmg * 0.54);
            const ryanShare = h.totalDmg - achenShare;
            recordCombatStat('achen', achenShare, unit.id === 'achen' && h.lethal, { combo: 1 });
            recordCombatStat('ryan', ryanShare, unit.id === 'ryan' && h.lethal, { combo: 1, armorBreak: 12 });
            if (h.unit.hp > 0) addStatus(h.unit, 'stunned');
            actorMgr.spawnArmorShards(inFrontOfRyanPos, 20, 0xfde047);
            spawnFloatingText(inFrontOfRyanPos, h.lethal ? `☠ 铁砧反击 -${h.totalDmg}` : `🛡 铁砧反挥 -${h.totalDmg}`, '#fde047');
            updateUnitLabels(null);

            await sleep(185);

            actorMgr.globalTimeScale = 0.40;
            cameraCtrl.focusAction(origTargetPos, 2.05);
            await targetActor.flyLaunchTo(origTargetPos, {
              arcHeight: 1.55,
              tiltBackRad: -1.18,
              simDurationSec: 0.25,
              faceFromPos: ryanPos
            });

            actorMgr.globalTimeScale = 1.0;
            audio.playSfx('body_slam', { volume: 0.98 });
            actorMgr.spawnShockwaveRing(origTargetPos, { maxRadius: 2.55, color: 0xfde047 });
            cameraCtrl.addShake(0.24);
            actorMgr.spawnArmorShards(origTargetPos, 8, 0xd6c3a3);
            await targetActor.playHitReaction(h.lethal);
          })();
        }
      });

      await achenAttackP;
      if (phase2DonePromise) await phase2DonePromise;
      if (ryanSwingPromise) await ryanSwingPromise;
      ryanActor.playIdle(0.18);

      if (preview.reboundHex) {
        const rbXZ = axialToWorldXZ(preview.reboundHex.q, preview.reboundHex.r);
        cameraCtrl.focusAction(new THREE.Vector3(rbXZ.x, terrain.getHeight(rbXZ.x, rbXZ.z), rbXZ.z), 1.65);
        audio.playHorseNeigh({ volume: 0.48, playbackRate: 1.06 });
        await achenActor.leapToHex(preview.reboundHex, 2.35, ['Dodge_Backward', 'Jump_Full_Short'], 480, audio);
        spawnFloatingText(achenActor.getWorldPos(), '策马借力反蹬!', '#c084fc');
      } else {
        await achenActor.returnToOwnHex(audio);
      }

      if (h.lethal) audio.playKillVoice(unit.id);
      pushLog('gold', `✦ 【铁砧破阵杀】合击命中「${h.unit.name}」，造成 ${h.totalDmg} 伤害并碎甲 -12！`);
    }

    else if (preview.type === 'shield_crush') {
      unit.cooldowns.shield_crush = SKILLS.shield_crush.cooldown;
      const h = preview.hits[0];
      const targetActor = actorMgr.getActor(h.unit.id);
      cameraCtrl.focusAction(actor.getWorldPos().lerp(targetActor.getWorldPos(), 0.5), 1.94);
      await actor.approachForMelee(targetActor, audio, { contactDist: 1.12, charge: false });

      let hitP = null;
      await actor.playOnce(['Block_Attack', '1H_Melee_Attack_Chop'], {
        speed: 1.16,
        lungeDist: 0.28,
        swingRatio: 0.22,
        onSwingFrame: () => audio.playSfx('sword_heavy', { volume: 0.88 }),
        hitRatio: 0.44,
        onHitFrame: () => {
          h.unit.hp = h.remainHp;
          recordCombatStat('ryan', h.totalDmg, h.lethal, { combo: h.flanked ? 1 : 0, armorBreak: 10 });
          h.unit.armor = Math.max(0, h.unit.armor - 10);
          addStatus(h.unit, 'shattered');
          if (h.flanked && h.unit.hp > 0) { addStatus(h.unit, 'stunned'); addBondGauge(50); }
          targetActor.flashHit(0xfef08a, 0.13);
          actorMgr.spawnSlashArc(actor.getWorldPos(), actor.root.rotation.y, { radius: 1.75, sweepRad: Math.PI * 0.72, color: 0xfde047 });
          audio.playArmorBreakImpact();
          audio.playUnitHit(h.unit, h.lethal, { delaySec: 0.02 });
          actorMgr.spawnArmorShards(targetActor.getWorldPos(), 14, 0xfde047);
          cameraCtrl.addShake(0.26);
          const backAlly = !h.lethal ? getFlankBackAlly(state, unit, h.unit) : null;
          if (backAlly) {
            const stance = targetActor.playSlowMoOpening(actor.getWorldPos());
            actorMgr.globalTimeScale = 0.16;
            actor.timeScale = 4.5;
            spawnFloatingText(targetActor.getWorldPos(), `🛡 -${h.totalDmg} ${stance === 'block' ? '格挡硬直!' : '受击破绽!'}`, '#fde047');
            liveBackstab = true;
            enterBackstabWindow({ frontUnit: unit, backUnit: backAlly, target: h.unit, stance, frontActor: actor, frontFinishPromise });
          } else {
            triggerMicroHitstop(62, 0.12);
            spawnFloatingText(targetActor.getWorldPos(), `🛡 -${h.totalDmg} 破甲-10`, '#fde047');
            hitP = targetActor.playHitReaction(h.lethal, actor.getWorldPos());
          }
          updateUnitLabels(null);
        }
      });
      if (hitP) await hitP;
      await actor.returnToOwnHex(audio);
      if (h.lethal) audio.playKillVoice('ryan');
      pushLog('damage', `雷恩【碎甲盾击】重砸「${h.unit.name}」造成 ${h.totalDmg} 伤并破甲 -10${h.lethal ? '（击倒！）' : '！'}`);
    }

    else if (preview.type === 'fortify') {
      unit.cooldowns.fortify = SKILLS.fortify.cooldown;
      unit.fortifyActive = true;
      unit.armor += 12;
      addBondGauge(50);
      cameraCtrl.focusAction(actor.getWorldPos(), 1.85);
      audio.playVoice('ryan_select', 'ryan', '雷恩 · 王室重盾卫', '盾墙在此，一步不退！');
      await actor.playOnce(['Block'], {
        speed: 1.0,
        events: [{ ratio: 0.35, fn: () => audio.playSfx('armor_clank', { volume: 0.94 }) }]
      });
      actor.playIdle(0.15);
      spawnFloatingText(actor.getWorldPos(), '🛡 铁壁固守 +12甲 · 战意+50%', '#fae094');
      pushLog('gold', '雷恩举盾进入【铁壁固守】架势（护甲 +12、战意 +50%）。');
    }

    else if (preview.type === 'overwatch') {
      unit.cooldowns.overwatch = SKILLS.overwatch.cooldown;
      state.overwatchHexes = new Set(preview.zone.map(z => hexKey(z.q, z.r)));
      state.overwatchReady = true;
      cameraCtrl.focusAction(actor.getWorldPos(), 1.72);
      const tXZ = axialToWorldXZ(preview.targetHex.q, preview.targetHex.r);
      await actor.turnToWorldPos(tXZ.x, tXZ.z, 140);
      actor.setBowDrawState('nocked');
      audio.playVoice('aileen_select', 'aileen', '艾琳 · 高地弓手', '风向正好，猎物已在射程内。');
      await actor.playOnce(['2H_Ranged_Aiming'], {
        speed: 1.4,
        events: [{ ratio: 0.25, fn: () => audio.playSfx('unsheathe', { volume: 0.35, playbackRate: 1.3 }) }]
      });
      actor.playIdle(0.18);
      spawnFloatingText(actor.getWorldPos(), '🎯 警戒封锁就绪', '#4ade80');
      pushLog('green', '艾琳铺设 3 格【警戒封锁区】，敌军落入即触发自动狙杀！');
    }
  } finally {
    actor.timeScale = 1.0;
    if (frontFinishResolve) frontFinishResolve();

    // If a live 2.0s Slow-Mo Backstab QTE was triggered on impact, it now owns slow-mo/camera/busy cleanup!
    if (!liveBackstab) {
      actorMgr.globalTimeScale = 1.0;
      cameraCtrl.returnToTacticalView();
      await sleep(220);
      state.isBusy = false;
      if (getEnemyUnits(state).length === 0) {
        syncOverlaysAndHUD();
        setTimeout(() => openSettlementModal('victory'), 820);
      } else if (unit.ap > 0) {
        state.menuOpen = true;
        syncOverlaysAndHUD();
      } else {
        syncOverlaysAndHUD();
      }
    }
  }
}

// ==================== INSTANT 2.0s QTE SLOW-MO FLANK BACKSTAB (+1 STAMINA & GUARANTEED CRIT!) ====================
const BACKSTAB_QTE_MS = 2000;
const BACKSTAB_RING_CIRCUM = 2 * Math.PI * 62; // 389.56
let backstabRafId = null;

function stopBackstabTimer() {
  if (backstabRafId !== null) {
    cancelAnimationFrame(backstabRafId);
    backstabRafId = null;
  }
}

function enterBackstabWindow({ frontUnit, backUnit, target, stance, frontActor = null, frontFinishPromise = null }) {
  stopBackstabTimer();
  // Grant the behind ally +1 extra action stamina (reverted automatically if 2.0s QTE expires!)
  backUnit.ap += 1;
  const backActor = actorMgr.getActor(backUnit.id);
  const tgtActor = actorMgr.getActor(target.id);

  // Immediately lock dramatic slow-motion stretching target's exposed stagger / shield-brace posture!
  actorMgr.globalTimeScale = 0.16;
  canvasWrap.classList.add('slowmo-active');
  audio.duckBgm(2600, 0.14);
  audio.playSfx('unsheathe', { volume: 0.88, playbackRate: 1.12 });

  const mid = backActor.getWorldPos().lerp(tgtActor.getWorldPos(), 0.55);
  cameraCtrl.focusAction(mid, 2.06);

  const critPreview = evaluateBackstabCrit(state, backUnit, target);
  const startMs = performance.now();
  state.backstabWindow = {
    frontUnitId: frontUnit.id,
    backUnitId: backUnit.id,
    targetId: target.id,
    stance,
    critPreview,
    frontActor,
    frontFinishPromise,
    startMs,
    durationMs: BACKSTAB_QTE_MS
  };
  state.activeUnitId = backUnit.id;
  // Allow instant click / Space response RIGHT on frontal impact frame!
  state.isBusy = false;

  spawnFloatingText(backActor.getWorldPos(), '+1 额外体力 · 2s 必暴!', '#fde047');

  const stanceLabel = stance === 'block' ? '格挡硬直' : '受击破绽';
  document.getElementById('bs-kicker').textContent = stanceLabel;
  document.getElementById('bs-main-act').textContent = critPreview.lethal ? '必暴斩杀' : '必暴背刺';
  document.getElementById('bs-dmg-badge').textContent = `-${critPreview.totalDmg}`;
  document.getElementById('bs-hero-tag').textContent = `${backUnit.name} +1体力`;
  document.getElementById('bs-timer-text').textContent = '2.0s';

  const ringEl = document.getElementById('bs-ring-prog');
  if (ringEl) ringEl.style.strokeDashoffset = '0';
  backstabPromptEl.classList.remove('urgent');
  backstabPromptEl.classList.add('visible');

  pushLog('gold', `✦ ${frontUnit.name}正面命中触发【${stanceLabel}】！2 秒内速点发动「${backUnit.name}」必暴背刺！`);
  syncOverlaysAndHUD();
  positionFloatingMenus();

  // Strict 2.0-second real-time QTE countdown: missing the window automatically forfeits!
  let ticked1s = false;
  let tickedHalf = false;
  const tickQte = (now) => {
    const bw = state.backstabWindow;
    if (!bw || bw.startMs !== startMs) return;
    const elapsed = now - startMs;
    const remainMs = Math.max(0, bw.durationMs - elapsed);
    const ratio = remainMs / bw.durationMs;

    if (ringEl) {
      ringEl.style.strokeDashoffset = (BACKSTAB_RING_CIRCUM * (1 - ratio)).toFixed(2);
    }
    const timerEl = document.getElementById('bs-timer-text');
    if (timerEl) timerEl.textContent = `${(remainMs / 1000).toFixed(1)}s`;

    if (remainMs <= 1000 && !ticked1s) {
      ticked1s = true;
      audio.playSfx('ui_click', { volume: 0.45, playbackRate: 1.25 });
    }
    if (remainMs <= 750) {
      backstabPromptEl.classList.add('urgent');
    }
    if (remainMs <= 500 && !tickedHalf) {
      tickedHalf = true;
      audio.playSfx('ui_click', { volume: 0.58, playbackRate: 1.48 });
    }

    if (remainMs <= 0) {
      backstabRafId = null;
      cancelBackstabWindow(true);
      return;
    }
    backstabRafId = requestAnimationFrame(tickQte);
  };
  backstabRafId = requestAnimationFrame(tickQte);
}

async function executeBackstabCrit() {
  const bw = state.backstabWindow;
  if (!bw || state.isBusy) return;
  stopBackstabTimer();
  audio.unlock();

  const backUnit = getUnitById(state, bw.backUnitId);
  const target = getUnitById(state, bw.targetId);
  const backActor = actorMgr.getActor(bw.backUnitId);
  const tgtActor = actorMgr.getActor(bw.targetId);
  const bs = bw.critPreview;

  // Consume the 1 extra action stamina and lock inputs during crit execution!
  backUnit.ap = Math.max(0, backUnit.ap - 1);
  state.backstabWindow = null;
  state.isBusy = true;
  backstabPromptEl.classList.remove('visible', 'urgent');
  syncOverlaysAndHUD();

  // If the frontal attacker is still finishing its follow-through, accelerate its return seamlessly
  if (bw.frontActor) bw.frontActor.timeScale = 6.5;
  if (bw.frontFinishPromise) {
    await Promise.race([bw.frontFinishPromise, sleep(220)]);
  }

  // Hero lunges at crisp heroic speed while the exposed enemy STILL drifts in slow-motion stagger!
  actorMgr.globalTimeScale = 0.18;
  backActor.timeScale = 4.6;
  cameraCtrl.focusAction(backActor.getWorldPos().lerp(tgtActor.getWorldPos(), 0.52), 2.15);

  try {
    const isArcher = backUnit.unitClass === 'archer';
    const isCav = backUnit.unitClass === 'cavalry';

    if (isArcher) {
      backActor.setBowDrawState('drawn');
      await backActor.turnToWorldPos(tgtActor.getWorldPos().x, tgtActor.getWorldPos().z, 110);
      let arrowP = null;
      const shootP = backActor.playOnce(['2H_Ranged_Shoot'], {
        speed: 1.2,
        events: [{
          ratio: 0.16,
          fn: () => {
            backActor.setBowDrawState('released');
            audio.playSfx('bow_shoot', { volume: 0.98 });
            arrowP = actorMgr.launchProjectile(backActor, tgtActor, { isSnipe: true });
          }
        }]
      });
      while (!arrowP) await sleep(16);
      await arrowP;

      // Guaranteed Critical Backstab Impact!
      actorMgr.globalTimeScale = 0.08;
      tgtActor.flashHit(0xfef08a, 0.14);
      audio.playArmorBreakImpact({ slowMo: true });
      audio.playUnitHit(target, bs.lethal, { delaySec: 0.02 });
      cameraCtrl.addShake(0.36);
      actorMgr.spawnArmorShards(tgtActor.getWorldPos(), 20, 0xfde047);
      target.hp = bs.remainHp;
      recordCombatStat(backUnit.id, bs.totalDmg, bs.lethal, { combo: 1 });
      addBondGauge(25);
      spawnFloatingText(tgtActor.getWorldPos(), bs.lethal ? `💥 必暴斩杀 -${bs.totalDmg}` : `💥 必定暴击 -${bs.totalDmg}`, '#fde047');
      updateUnitLabels(null);
      await sleep(180);
      actorMgr.globalTimeScale = 1.0;
      backActor.timeScale = 1.0;
      canvasWrap.classList.remove('slowmo-active');
      await Promise.all([shootP, tgtActor.playHitReaction(bs.lethal, backActor.getWorldPos())]);
      backActor.playIdle(0.16);
    } else {
      if (isCav) audio.playHorseNeigh({ volume: 0.45, playbackRate: 1.06 });
      await backActor.approachForMelee(tgtActor, audio, { contactDist: isCav ? 1.48 : 1.12, charge: isCav });
      const clip = isCav
        ? ['1H_Melee_Attack_Stab', '1H_Melee_Attack_Slice_Horizontal']
        : ['1H_Melee_Attack_Chop', 'Block_Attack'];

      let critDoneRes;
      const critDone = new Promise((r) => { critDoneRes = r; });

      await backActor.playOnce(clip, {
        speed: 1.24,
        lungeDist: isCav ? 0.42 : 0.30,
        swingRatio: 0.20,
        onSwingFrame: () => audio.playSfx('sword_heavy', { volume: 0.98 }),
        hitRatio: 0.42,
        onHitFrame: async () => {
          // === GUARANTEED CRITICAL BACKSTAB IMPACT FRAME ===
          actorMgr.globalTimeScale = 0.08;
          tgtActor.flashHit(0xfef08a, 0.15);
          actorMgr.spawnSlashArc(backActor.getWorldPos(), backActor.root.rotation.y, {
            radius: isCav ? 2.15 : 1.75,
            sweepRad: Math.PI * 0.72,
            color: 0xfde047
          });
          audio.playArmorBreakImpact({ slowMo: true });
          audio.playUnitHit(target, bs.lethal, { delaySec: 0.02 });
          cameraCtrl.addShake(0.40);
          actorMgr.spawnArmorShards(tgtActor.getWorldPos(), 22, 0xfde047);

          target.hp = bs.remainHp;
          recordCombatStat(backUnit.id, bs.totalDmg, bs.lethal, { combo: 1 });
          addBondGauge(25);
          spawnFloatingText(tgtActor.getWorldPos(), bs.lethal ? `💥 必暴斩杀 -${bs.totalDmg}` : `💥 必定暴击 -${bs.totalDmg}`, '#fde047');
          updateUnitLabels(null);

          await sleep(185);
          actorMgr.globalTimeScale = 1.0;
          backActor.timeScale = 1.0;
          canvasWrap.classList.remove('slowmo-active');
          critDoneRes();
        }
      });

      await critDone;
      await Promise.all([
        backActor.returnToOwnHex(audio),
        tgtActor.playHitReaction(bs.lethal, backActor.getWorldPos())
      ]);
    }

    if (bs.lethal) audio.playKillVoice(backUnit.id);
    pushLog('gold', `💥 「${backUnit.name}」抓住慢放破绽发动背刺，触发【必定暴击】造成 ${bs.totalDmg} 伤害${bs.lethal ? '并直接斩杀！' : '！'}`);
  } finally {
    backActor.timeScale = 1.0;
    actorMgr.globalTimeScale = 1.0;
    canvasWrap.classList.remove('slowmo-active');
    cameraCtrl.returnToTacticalView();
    await sleep(220);
    state.isBusy = false;
    if (getEnemyUnits(state).length === 0) {
      syncOverlaysAndHUD();
      setTimeout(() => openSettlementModal('victory'), 820);
    } else {
      syncOverlaysAndHUD();
    }
  }
}

function cancelBackstabWindow(timedOut = false) {
  stopBackstabTimer();
  const bw = state.backstabWindow;
  if (!bw || state.isBusy) return;
  const backUnit = getUnitById(state, bw.backUnitId);
  const frontUnit = getUnitById(state, bw.frontUnitId);
  const tgtActor = actorMgr.getActor(bw.targetId);
  // Revert unused bonus backstab stamina cleanly
  if (backUnit) backUnit.ap = Math.max(0, backUnit.ap - 1);
  state.backstabWindow = null;
  backstabPromptEl.classList.remove('visible', 'urgent');
  canvasWrap.classList.remove('slowmo-active');
  actorMgr.globalTimeScale = 1.0;
  if (tgtActor) {
    tgtActor.clearSlowMoOpening();
    if (!tgtActor.dead) tgtActor.playIdle(0.20);
    if (timedOut) {
      spawnFloatingText(tgtActor.getWorldPos(), '⌛ 错过破绽 · 自动放弃', '#cbd5e1');
      audio.playSfx('ui_click', { volume: 0.55, playbackRate: 0.72 });
      pushLog('cyan', '⌛ 超过 2 秒未响应夹击 QTE，背刺机会已自动放弃。');
    }
  }
  if (frontUnit && frontUnit.hp > 0) {
    state.activeUnitId = frontUnit.id;
    state.menuOpen = frontUnit.ap > 0;
  }
  cameraCtrl.returnToTacticalView();
  syncOverlaysAndHUD();
}

// ==================== ENEMY TURN WITH STRIDE-SYNCED WALKING, MID-STRIDE OVERWATCH & HERO HIT SOUNDS ====================
async function runEnemyTurn() {
  if (state.isBusy || state.phase !== 'player') return;
  // P0 FIX: Safely close any open slow-mo backstab window & revert unused bonus stamina before ending turn!
  if (state.backstabWindow) cancelBackstabWindow();
  audio.unlock();
  state.isBusy = true;
  state.phase = 'enemy';
  state.menuOpen = false;
  state.selectedAction = null;
  state.lockedHex = null;
  state.ultTargetHex = null;
  state.inspectedEnemyId = null;
  state.lastMoveUndo = null;
  hideSkillTooltip();
  syncOverlaysAndHUD();
  pushLog('gold', `--- 第 ${state.turn} 回合：敌方行动开始 ---`);
  await showTurnBanner('✦ 敌阵逼近 ✦', `第 ${state.turn} 回合 · 敌方行动`, true, 820);

  const enemies = getEnemyUnits(state);
  for (const enemy of enemies) {
    if (enemy.hp <= 0 || getPlayerUnits(state).length === 0) continue;
    const eActor = actorMgr.getActor(enemy.id);
    const plan = planEnemyAction(state, enemy);

    if (plan.type === 'stunned') {
      cameraCtrl.focusAction(eActor.getWorldPos(), 1.55);
      spawnFloatingText(eActor.getWorldPos(), '💫 眩晕跳过回合', '#d8b4fe');
      pushLog('cyan', `「${enemy.name}」处于眩晕状态，本回合无法行动。`);
      await sleep(520);
      continue;
    }

    if (plan.type === 'wait') continue;

    // 1. Stride-synced walking along BFS path with REAL-TIME MID-STRIDE OVERWATCH INTERCEPT (P0 FIX!)
    if ((plan.type === 'move' || plan.type === 'move_and_attack') && plan.path.length > 1) {
      await eActor.walkPath(plan.path, audio, cameraCtrl, async (stepHex) => {
        if (state.overwatchReady && state.overwatchHexes.has(hexKey(stepHex.q, stepHex.r))) {
          const aileenActor = actorMgr.getActor('aileen');
          state.overwatchReady = false;
          state.overwatchHexes.clear();
          aileenActor.setBowDrawState('drawn');
          audio.playVoice('aileen_assist', 'aileen', '艾琳 · 高地弓手（警戒截停）', '落网了！箭矢已至！');
          cameraCtrl.focusAction(aileenActor.getWorldPos().lerp(eActor.getWorldPos(), 0.5), 1.85);
          await aileenActor.turnToWorldPos(eActor.getWorldPos().x, eActor.getWorldPos().z, 110);
          let owProj = null;
          const sp = aileenActor.playOnce(['2H_Ranged_Shoot'], {
            events: [{
              ratio: 0.16,
              fn: () => {
                aileenActor.setBowDrawState('released');
                audio.playSfx('bow_shoot', { volume: 0.95 });
                owProj = actorMgr.launchProjectile(aileenActor, eActor, { isSnipe: true });
              }
            }]
          });
          while (!owProj) await sleep(16);
          await owProj;
          enemy.hp = Math.max(0, enemy.hp - SKILLS.overwatch.owDmg);
          recordCombatStat('aileen', SKILLS.overwatch.owDmg, enemy.hp <= 0, { combo: 1 });
          eActor.flashHit(0x86efac, 0.14);
          audio.playSfx('hit_thud', { volume: 0.88 });
          audio.playUnitHit(enemy, enemy.hp <= 0, { delaySec: 0.015 });
          spawnFloatingText(eActor.getWorldPos(), `🏹 警戒截停 -${SKILLS.overwatch.owDmg}`, '#4ade80');
          updateUnitLabels(null);
          await Promise.all([sp, eActor.playHitReaction(enemy.hp <= 0, aileenActor.getWorldPos())]);
          aileenActor.playIdle(0.16);
          if (enemy.hp <= 0) audio.playKillVoice('aileen');
          pushLog('green', `🏹 艾琳【警戒封锁】中途截停「${enemy.name}」，造成 ${SKILLS.overwatch.owDmg} 无视护甲伤害${enemy.hp <= 0 ? '并直接狙杀！' : '！'}`);
          return true; // Halt movement immediately on the intercepted hex!
        }
        return false;
      });
      if (enemy.hp <= 0) continue;
    }

    // 2. Frame-accurate Enemy Melee / Ranged Attack (re-verify distance in case Overwatch halted them early!)
    if ((plan.type === 'attack' || plan.type === 'move_and_attack') && plan.target && plan.target.hp > 0 && hexDistance(enemy, plan.target) <= enemy.atkRange) {
      const target = plan.target;
      const tActor = actorMgr.getActor(target.id);
      cameraCtrl.focusAction(eActor.getWorldPos().lerp(tActor.getWorldPos(), 0.5), 1.80);

      const isRanged = enemy.atkRange > 1;
      if (isRanged) {
        await eActor.turnToWorldPos(tActor.getWorldPos().x, tActor.getWorldPos().z, 140);
        const isMagic = enemy.unitClass === 'enemy_mage';
        let projP = null;
        const shootP = eActor.playOnce([isMagic ? 'Spellcast_Shoot' : '2H_Ranged_Shoot', '1H_Ranged_Shoot'], {
          events: [{
            ratio: 0.20,
            fn: () => {
              audio.playSfx(isMagic ? 'spell_impact' : 'bow_shoot', { volume: 0.86 });
              projP = actorMgr.launchProjectile(eActor, tActor, { isMagic });
            }
          }]
        });
        while (!projP) await sleep(16);
        await projP;
        target.hp = Math.max(0, target.hp - plan.damage);
        tActor.flashHit(isMagic ? 0xd8b4fe : 0xfca5a5, 0.12);
        audio.playSfx(isMagic ? 'hit_thud' : (target.id === 'ryan' ? 'armor_clank' : 'hit_thud'), { volume: 0.85 });
        audio.playUnitHit(target, target.hp <= 0, { delaySec: 0.015 });
        cameraCtrl.addShake(0.16);
        spawnFloatingText(tActor.getWorldPos(), `-${plan.damage}`, '#f43f5e');
        updateUnitLabels(null);
        await Promise.all([shootP, tActor.playHitReaction(target.hp <= 0, eActor.getWorldPos())]);
        eActor.playIdle(0.16);
      } else {
        // Melee skeleton physically closes gap into sword/axe contact range!
        await eActor.approachForMelee(tActor, audio, { contactDist: 1.12, charge: false });
        let hitP = null;
        await eActor.playOnce(['1H_Melee_Attack_Slice_Diagonal', '1H_Melee_Attack_Chop'], {
          speed: 1.16,
          lungeDist: 0.22,
          swingRatio: 0.22,
          onSwingFrame: () => audio.playSfx('sword_slash1', { volume: 0.86 }),
          hitRatio: 0.44,
          onHitFrame: () => {
            target.hp = Math.max(0, target.hp - plan.damage);
            tActor.flashHit(0xfca5a5, 0.11);
            actorMgr.spawnSlashArc(eActor.getWorldPos(), eActor.root.rotation.y, { radius: 1.48, sweepRad: Math.PI * 0.6, color: 0xf87171 });
            audio.playSfx(target.id === 'ryan' ? 'armor_clank' : 'hit_thud', { volume: 0.90 });
            audio.playUnitHit(target, target.hp <= 0, { delaySec: 0.015 });
            triggerMicroHitstop(52, 0.14);
            cameraCtrl.addShake(0.18);
            spawnFloatingText(tActor.getWorldPos(), `-${plan.damage}`, '#f43f5e');
            hitP = tActor.playHitReaction(target.hp <= 0, eActor.getWorldPos());
            updateUnitLabels(null);
          }
        });
        if (hitP) await hitP;
        await eActor.returnToOwnHex(audio);
      }
      pushLog('damage', `「${enemy.name}」攻击「${target.name}」造成 ${plan.damage} 伤害。`);
      await sleep(200);
    }
  }

  // Advance Turn & Refresh Player Resources
  state.turn += 1;
  state.phase = 'player';
  for (const p of getPlayerUnits(state)) {
    p.ap = p.maxAp;
    p.passiveAvailable = true;
    if (p.fortifyActive) {
      p.armor = Math.max(p.baseArmor, p.armor - 12);
      p.fortifyActive = false;
      actorMgr.getActor(p.id)?.playIdle(0.2);
    }
    for (const k of Object.keys(p.cooldowns)) {
      if (p.cooldowns[k] > 0) p.cooldowns[k] -= 1;
    }
  }
  for (const e of getEnemyUnits(state)) {
    e.statuses = e.statuses.filter(s => s === 'shattered');
  }

  cameraCtrl.returnToTacticalView();
  await sleep(240);
  state.isBusy = false;
  state.menuOpen = false;
  if (getEnemyUnits(state).length === 0) {
    syncOverlaysAndHUD();
    setTimeout(() => openSettlementModal('victory'), 650);
    return;
  }
  if (getPlayerUnits(state).length === 0) {
    syncOverlaysAndHUD();
    setTimeout(() => openSettlementModal('defeat'), 650);
    return;
  }
  pushLog('gold', `--- 第 ${state.turn} 回合：我方行动，全队体力与铁砧协战已刷新 ---`);
  syncOverlaysAndHUD();
  showTurnBanner('✦ 鹰翼重整 ✦', `第 ${state.turn} 回合 · 我方行动`, false, 880);
}

// ==================== USER INPUT & HEX PICKING ====================
function pickHexAtClient(clientX, clientY) {
  const rect = renderer.domElement.getBoundingClientRect();
  pointerNDC.x = ((clientX - rect.left) / rect.width) * 2 - 1;
  pointerNDC.y = -((clientY - rect.top) / rect.height) * 2 + 1;
  raycaster.setFromCamera(pointerNDC, cameraCtrl.camera);

  // 1. Check direct 3D character hits first so clicking anywhere on a tall 3D hero/enemy/warhorse
  //    reliably selects THAT unit's hex instead of the ground tile behind its helmet!
  const aliveRoots = [];
  for (const u of state.units) {
    if (u.hp <= 0) continue;
    const a = actorMgr.getActor(u.id);
    if (a && a.root) aliveRoots.push(a.root);
  }
  if (aliveRoots.length > 0) {
    const actorHits = raycaster.intersectObjects(aliveRoots, true);
    if (actorHits.length > 0) {
      const active = getActiveUnit();
      const valid = state.selectedAction ? getValidTargets(state, active, state.selectedAction) : null;
      for (const hit of actorHits) {
        let cur = hit.object;
        while (cur && !cur.userData?.unitId) cur = cur.parent;
        if (!cur || !cur.userData?.unitId) continue;
        const hitUnit = getUnitById(state, cur.userData.unitId);
        if (!hitUnit || hitUnit.hp <= 0) continue;
        if (!valid) {
          // Idle or backstab mode: clicking any part of a 3D hero/exposed unit selects its hex
          return { q: hitUnit.q, r: hitUnit.r };
        }
        if (valid.has(hexKey(hitUnit.q, hitUnit.r))) {
          // Aiming a skill/attack: snap to any valid 3D unit under cursor (even if another tall model overlaps)
          return { q: hitUnit.q, r: hitUnit.r };
        }
      }
    }
  }

  // 2. Fall back to continuous 3D ground terrain raycast
  if (!terrain.terrainMesh) return null;
  const hits = raycaster.intersectObject(terrain.terrainMesh, false);
  if (hits.length === 0) return null;
  const pt = hits[0].point;
  const axial = worldXZToAxial(pt.x, pt.z);
  return getTile(state, axial.q, axial.r) ? axial : null;
}

function selectHero(unitId, speak = true) {
  if (state.isBusy || state.phase !== 'player') return;
  if (state.backstabWindow) cancelBackstabWindow();
  audio.unlock();
  const u = getUnitById(state, unitId);
  if (!u || u.team !== 'player' || u.hp <= 0) return;
  state.activeUnitId = unitId;
  state.selectedAction = null;
  state.lockedHex = null;
  state.ultTargetHex = null;
  state.inspectedEnemyId = null;
  state.menuOpen = true;
  audio.playSfx('ui_click', { volume: 0.7 });
  if (speak) {
    const voiceMap = {
      achen:  ['achen_select',  '阿晨 · 骑兵', '大人，时刻准备着！'],
      ryan:   ['ryan_select',   '雷恩 · 盾卫', '盾墙在此，一步不退！'],
      aileen: ['aileen_select', '艾琳 · 弓手', '风向正好，猎物已在射程内。']
    };
    const [vk, sp, tx] = voiceMap[unitId];
    audio.playVoice(vk, unitId, sp, tx);
    if (unitId === 'achen') {
      // Subtle warm warhorse snort/whinny accompaniment right behind Achen's readiness call
      audio.playHorseNeigh({ volume: 0.28, playbackRate: 1.02 });
    }
  }
  syncOverlaysAndHUD();
}

function selectAction(actionId) {
  if (state.isBusy || state.phase !== 'player') return;
  audio.unlock();
  const unit = getActiveUnit();
  state.selectedAction = actionId;
  state.menuOpen = false;
  state.hoverHex = null;
  state.lockedHex = (actionId === 'fortify' && unit) ? { q: unit.q, r: unit.r } : null;
  state.ultTargetHex = null;
  if (actionId === 'bash' || actionId === 'bond_ult') {
    audio.playSfx('unsheathe', { volume: 0.85 });
    if (state.activeUnitId === 'achen') {
      audio.playVoice(actionId === 'bond_ult' ? 'achen_ult' : 'achen_charge', 'achen', '阿晨 · 鹰翼破阵骑', actionId === 'bond_ult' ? '雷恩，接住他！' : '长枪已就位，看我撕开防线！');
    }
  } else {
    audio.playSfx('ui_click', { volume: 0.72 });
  }
  syncOverlaysAndHUD();
}

function cancelActionStep() {
  if (state.isBusy || state.phase !== 'player') return;
  hideSkillTooltip();
  if (state.lockedHex) state.lockedHex = null;
  else if (state.ultTargetHex) state.ultTargetHex = null;
  else if (state.selectedAction) { state.selectedAction = null; state.menuOpen = true; }
  else if (state.inspectedEnemyId) state.inspectedEnemyId = null;
  else if (state.menuOpen) state.menuOpen = false;
  syncOverlaysAndHUD();
}

function undoLastMove() {
  if (state.isBusy || state.phase !== 'player' || state.backstabWindow || !state.lastMoveUndo) return;
  const uo = state.lastMoveUndo;
  const u = getUnitById(state, uo.unitId);
  const a = actorMgr.getActor(uo.unitId);
  if (!u || !a || u.hp <= 0) return;
  u.q = uo.fromQ;
  u.r = uo.fromR;
  u.ap = Math.min(u.maxAp, u.ap + uo.apSpent);
  a.syncToGrid(false);
  state.lastMoveUndo = null;
  state.activeUnitId = u.id;
  state.selectedAction = null;
  state.lockedHex = null;
  state.menuOpen = true;
  audio.playSfx('ui_click', { volume: 0.72, playbackRate: 0.92 });
  spawnFloatingText(a.getWorldPos(), `↩ 撤销移动 (+${uo.apSpent}体力)`, '#93c5fd');
  pushLog('cyan', `↩ 已撤销「${u.name}」的上一步行军，返还 ${uo.apSpent} 体力。`);
  syncOverlaysAndHUD();
}

function cycleNextReadyHero() {
  if (state.isBusy || state.phase !== 'player') return;
  if (state.backstabWindow) cancelBackstabWindow();
  const players = getPlayerUnits(state);
  if (!players.length) return;
  const idx = players.findIndex(p => p.id === state.activeUnitId);
  for (let i = 1; i <= players.length; i++) {
    const cand = players[(idx + i) % players.length];
    if (cand.ap > 0) return selectHero(cand.id, true);
  }
  selectHero(players[(idx + 1) % players.length].id, true);
}

function resetDemo() {
  if (state.isBusy) return;
  stopBackstabTimer();
  audio.stopSettlementMusic(0.3);
  closeSettlementModal();
  backstabPromptEl.classList.remove('visible', 'urgent');
  canvasWrap.classList.remove('slowmo-active');
  actorMgr.globalTimeScale = 1.0;
  battleStarted = false;
  const keepGrid = state.showGrid;
  const keepAid = state.showTerrainAid;
  state = createInitialGameState();
  state.showGrid = keepGrid;
  state.showTerrainAid = keepAid;
  actorMgr.spawnAll(state.units);
  ensureUnitLabels();
  cameraCtrl.resetView();
  lastMenuStateSig = '';
  lastConfirmSig = '';
  lastOverlaySig = '';
  syncOverlaysAndHUD();
  renderLogs();
  openBriefingModal(true);
}

// Pointer Events on WebGL Canvas
renderer.domElement.addEventListener('pointermove', (e) => {
  if (state.isBusy || state.phase !== 'player') return;
  const hex = pickHexAtClient(e.clientX, e.clientY);
  const changed = (!hex && state.hoverHex) || (hex && (!state.hoverHex || hex.q !== state.hoverHex.q || hex.r !== state.hoverHex.r));
  if (changed) {
    state.hoverHex = hex;
    syncOverlaysAndHUD();
  }
});

renderer.domElement.addEventListener('click', (e) => {
  if (e.shiftKey || state.isBusy || state.phase !== 'player') return;
  audio.unlock();
  const hex = pickHexAtClient(e.clientX, e.clientY);

  // During Slow-Mo Flank Backstab Opportunity: clicking the exposed enemy executes guaranteed-crit backstab!
  if (state.backstabWindow) {
    if (hex) {
      const tgt = getUnitById(state, state.backstabWindow.targetId);
      if (tgt && tgt.q === hex.q && tgt.r === hex.r) {
        executeBackstabCrit();
      }
    }
    return;
  }

  if (!hex) { cancelActionStep(); return; }

  const unit = getActiveUnit();

  if (!state.selectedAction) {
    const clickedUnit = getUnitAt(state, hex.q, hex.r);
    if (clickedUnit && clickedUnit.team === 'player') {
      selectHero(clickedUnit.id, true);
    } else if (clickedUnit && clickedUnit.team === 'enemy') {
      // P1: Click any enemy in idle state to toggle its Red/Amber Threat Range overlay!
      state.menuOpen = false;
      state.inspectedEnemyId = (state.inspectedEnemyId === clickedUnit.id) ? null : clickedUnit.id;
      audio.playSfx('ui_click', { volume: 0.62 });
      syncOverlaysAndHUD();
    } else {
      state.menuOpen = false;
      state.inspectedEnemyId = null;
      syncOverlaysAndHUD();
    }
    return;
  }

  const valid = getValidTargets(state, unit, state.selectedAction);
  if (!valid.has(hexKey(hex.q, hex.r))) {
    const otherHero = getUnitAt(state, hex.q, hex.r);
    if (otherHero && otherHero.team === 'player' && otherHero.id !== state.activeUnitId) {
      selectHero(otherHero.id, true);
      return;
    }
    cancelActionStep();
    return;
  }

  if (state.selectedAction === 'bond_ult' && !state.ultTargetHex) {
    state.ultTargetHex = { q: hex.q, r: hex.r };
    state.lockedHex = null;
    audio.playSfx('unsheathe', { volume: 0.8 });
    syncOverlaysAndHUD();
    return;
  }

  if (state.lockedHex && state.lockedHex.q === hex.q && state.lockedHex.r === hex.r) {
    const preview = evaluateActionPreview(state, unit, state.selectedAction, state.lockedHex);
    executePlayerAction(preview);
  } else {
    state.lockedHex = { q: hex.q, r: hex.r };
    audio.playSfx('ui_click', { volume: 0.75 });
    syncOverlaysAndHUD();
  }
});

renderer.domElement.addEventListener('contextmenu', (e) => {
  e.preventDefault();
  if (state.backstabWindow) cancelBackstabWindow();
  else cancelActionStep();
});

// UI Button Bindings
document.getElementById('btn-backstab-exec').addEventListener('click', (e) => {
  e.stopPropagation();
  executeBackstabCrit();
});
document.getElementById('btn-backstab-skip').addEventListener('click', (e) => {
  e.stopPropagation();
  cancelBackstabWindow();
});
document.getElementById('wcp-ok').addEventListener('click', (e) => {
  e.stopPropagation();
  if (state.lockedHex && state.selectedAction) {
    const preview = evaluateActionPreview(state, getActiveUnit(), state.selectedAction, state.lockedHex);
    executePlayerAction(preview);
  }
});
document.getElementById('wcp-no').addEventListener('click', (e) => { e.stopPropagation(); cancelActionStep(); });
document.getElementById('btn-toggle-log').addEventListener('click', () => {
  document.getElementById('log-float-panel').classList.toggle('collapsed');
  audio.playSfx('ui_click', { volume: 0.45 });
});
document.getElementById('btn-toggle-intel').addEventListener('click', () => {
  document.getElementById('intel-float-panel').classList.toggle('collapsed');
  audio.playSfx('ui_click', { volume: 0.45 });
});
document.getElementById('bgm-toggle').addEventListener('click', () => { audio.setBgmEnabled(!audio.bgmEnabled); syncOverlaysAndHUD(); });
document.getElementById('audio-toggle').addEventListener('click', () => { audio.setEnabled(!audio.enabled); syncOverlaysAndHUD(); });
document.getElementById('grid-toggle').addEventListener('click', () => { state.showGrid = !state.showGrid; audio.playSfx('ui_click', { volume: 0.55 }); syncOverlaysAndHUD(); });
document.getElementById('terrain-aid-toggle').addEventListener('click', () => { state.showTerrainAid = !state.showTerrainAid; audio.playSfx('ui_click', { volume: 0.55 }); syncOverlaysAndHUD(); });
document.getElementById('btn-undo-move').addEventListener('click', undoLastMove);
document.getElementById('btn-cam-reset').addEventListener('click', () => {
  cameraCtrl.resetView();
  audio.playSfx('ui_click', { volume: 0.55 });
});
document.getElementById('btn-next-unit').addEventListener('click', cycleNextReadyHero);
document.getElementById('btn-end-turn').addEventListener('click', runEnemyTurn);
document.getElementById('btn-reset').addEventListener('click', resetDemo);
document.getElementById('btn-open-cg').addEventListener('click', openCgStudioModal);
document.getElementById('btn-cg-close').addEventListener('click', () => cgStudioModalEl.classList.remove('open'));
cgStudioModalEl.addEventListener('click', (e) => {
  if (e.target === cgStudioModalEl) cgStudioModalEl.classList.remove('open');
});
document.getElementById('cg-file-input').addEventListener('change', async (e) => {
  const file = e.target.files?.[0];
  e.target.value = '';
  if (!file || !pendingCgBindSlot) return;
  cutscene.bindLocalVideoFile(pendingCgBindSlot, file);
  renderCgStudioModal();
  pushLog('gold', `🎬 已将本地视频「${file.name}」绑定至剧情槽位 [${pendingCgBindSlot}]！`);
});
document.getElementById('btn-settle-replay').addEventListener('click', resetDemo);
document.getElementById('btn-settle-view').addEventListener('click', closeSettlementModal);
document.getElementById('btn-briefing-pill').addEventListener('click', () => openBriefingModal(!battleStarted));
document.getElementById('btn-briefing-start').addEventListener('click', () => closeBriefingModal(true));
briefingModalEl.addEventListener('click', (e) => {
  if (e.target === briefingModalEl) closeBriefingModal(true);
});

const openSpec = (v) => {
  document.getElementById('spec-backdrop').classList.toggle('open', v);
  document.getElementById('spec-drawer').classList.toggle('open', v);
};
document.getElementById('btn-open-spec').addEventListener('click', () => openSpec(true));
document.getElementById('btn-close-spec').addEventListener('click', () => openSpec(false));
document.getElementById('spec-backdrop').addEventListener('click', () => openSpec(false));

window.addEventListener('keydown', (e) => {
  if (cutscene.isPlaying()) {
    if (e.key === 'Escape' || e.code === 'Space') {
      e.preventDefault();
      cutscene.skip();
    }
    return;
  }
  if (cgStudioModalEl.classList.contains('open')) {
    if (e.key === 'Escape') cgStudioModalEl.classList.remove('open');
    return;
  }
  if (briefingModalEl.classList.contains('open')) {
    if (e.code === 'Space' || e.key === 'Enter' || e.key === 'Escape' || e.key.toLowerCase() === 'o') {
      e.preventDefault();
      closeBriefingModal(true);
    }
    return;
  }
  if (e.key === 'Escape') {
    if (state.backstabWindow) cancelBackstabWindow();
    else if (settlementModalEl.classList.contains('open')) closeSettlementModal();
    else if (document.getElementById('spec-drawer').classList.contains('open')) openSpec(false);
    else cancelActionStep();
    return;
  }
  if (state.isBusy || state.phase !== 'player') return;
  if (state.backstabWindow) {
    if (e.code === 'Space') { e.preventDefault(); executeBackstabCrit(); }
    return;
  }
  if (e.key === 'Tab') { e.preventDefault(); cycleNextReadyHero(); return; }
  const k = e.key.toLowerCase();
  if (k === 'q') { cameraCtrl.rotateYaw(-0.24); return; }
  if (k === 'e') { cameraCtrl.rotateYaw(0.24); return; }
  if (k === 'z') { undoLastMove(); return; }
  if (k === 'o') { openBriefingModal(!battleStarted); return; }
  if (k === 'r') { resetDemo(); return; }
  if (k === 'b') { audio.setBgmEnabled(!audio.bgmEnabled); syncOverlaysAndHUD(); return; }
  if (k === 'g') { state.showGrid = !state.showGrid; syncOverlaysAndHUD(); return; }
  if (k === 't') { state.showTerrainAid = !state.showTerrainAid; syncOverlaysAndHUD(); return; }
  if (e.code === 'Space' && state.lockedHex && state.selectedAction) {
    e.preventDefault();
    executePlayerAction(evaluateActionPreview(state, getActiveUnit(), state.selectedAction, state.lockedHex));
    return;
  }
  const u = getActiveUnit();
  for (const sid of UNIT_SKILL_MAP[u.id]) {
    if (SKILLS[sid].hotkey.toLowerCase() === k) {
      if (!getSkillBlockReason(u, sid)) selectAction(sid);
      return;
    }
  }
});

window.addEventListener('resize', () => {
  renderer.setSize(canvasWrap.clientWidth, canvasWrap.clientHeight);
  cameraCtrl.resize(canvasWrap.clientWidth, canvasWrap.clientHeight);
  positionFloatingMenus();
  updateTerrainAidBadges();
});

// ==================== BOOT & RENDER LOOP ====================
document.getElementById('ult-img-left').src = PORTRAIT_PATHS.achen;
document.getElementById('ult-img-right').src = PORTRAIT_PATHS.ryan;

window.__TACTICS_DEMO__ = {
  getState: () => state,
  selectHero,
  selectAction,
  setLockedHex: (q, r) => { state.lockedHex = { q, r }; state.hoverHex = { q, r }; syncOverlaysAndHUD(); },
  setUltTarget: (q, r) => { state.ultTargetHex = { q, r }; syncOverlaysAndHUD(); },
  confirmLocked: () => {
    if (!state.lockedHex || !state.selectedAction) return Promise.resolve();
    const p = evaluateActionPreview(state, getActiveUnit(), state.selectedAction, state.lockedHex);
    return executePlayerAction(p);
  },
  endTurn: () => runEnemyTurn(),
  executeBackstab: () => executeBackstabCrit(),
  cancelBackstab: () => cancelBackstabWindow(),
  openBriefing: () => openBriefingModal(!battleStarted),
  closeBriefing: () => closeBriefingModal(false),
  toggleGrid: (v) => { state.showGrid = v; syncOverlaysAndHUD(); },
  toggleTerrainAid: (v) => { state.showTerrainAid = v; syncOverlaysAndHUD(); },
  toggleBgm: (v) => { audio.setBgmEnabled(v); syncOverlaysAndHUD(); },
  previewVictory: () => {
    for (const e of getEnemyUnits(state)) e.hp = 0;
    recordCombatStat('achen', 245, true, { combo: 2 });
    recordCombatStat('ryan', 155, true, { combo: 1, armorBreak: 12 });
    recordCombatStat('aileen', 142, true, { combo: 1 });
    openSettlementModal('victory');
  },
  focusUnitCloseUp: (id, zoom = 2.25) => {
    const a = actorMgr.getActor(id);
    if (a) cameraCtrl.focusAction(a.getWorldPos(), zoom);
  },
  returnOverview: () => cameraCtrl.returnToTacticalView(),
  undoMove: undoLastMove,
  rotateCamera: (rad) => cameraCtrl.rotateYaw(rad),
  // Public Immersive CG Cutscene Story Interface for external CG animations!
  cutscene: {
    play: (slotId, opts) => cutscene.play(slotId, opts),
    register: (slotId, cfg) => cutscene.register(slotId, cfg),
    bindLocalVideoFile: (slotId, file) => cutscene.bindLocalVideoFile(slotId, file),
    listSlots: () => cutscene.listSlots(),
    loadManifest: (url) => cutscene.loadManifest(url),
    skip: () => cutscene.skip()
  }
};

const loadingEl = document.getElementById('loading-overlay');
Promise.all([terrain.init(), actorMgr.preloadAssets(), cutscene.loadManifest()]).then(() => {
  actorMgr.spawnAll(state.units);
  initTerrainAidBadges();
  ensureUnitLabels();
  renderLogs();
  syncOverlaysAndHUD();
  loadingEl.classList.add('done');
  setTimeout(() => { loadingEl.style.display = 'none'; }, 380);
  openBriefingModal(true);
  window.__DEMO_READY__ = true;

  let prevTime = performance.now();
  function animate(now) {
    requestAnimationFrame(animate);
    const dt = Math.min(0.05, (now - prevTime) / 1000);
    prevTime = now;

    cameraCtrl.update(dt);
    actorMgr.update(dt);
    terrain.updateAmbientDust(dt, now * 0.001);

    const focusPts = [];
    const activeActor = actorMgr.getActor(state.activeUnitId);
    if (activeActor) focusPts.push(activeActor.getWorldPos());
    if (state.hoverHex) {
      const p = axialToWorldXZ(state.hoverHex.q, state.hoverHex.r);
      focusPts.push(new THREE.Vector3(p.x, 0, p.z));
    }
    terrain.updateTreeOcclusion(focusPts, dt);

    renderer.render(scene, cameraCtrl.camera);

    const preview = state.backstabWindow
      ? {
          hits: [{
            unit: state.backstabWindow.critPreview.target,
            totalDmg: state.backstabWindow.critPreview.totalDmg,
            remainHp: state.backstabWindow.critPreview.remainHp,
            lethal: state.backstabWindow.critPreview.lethal
          }]
        }
      : ((state.selectedAction && (state.lockedHex || state.hoverHex))
          ? evaluateActionPreview(state, getActiveUnit(), state.selectedAction, state.lockedHex || state.hoverHex)
          : null);
    updateUnitLabels(preview);
    positionFloatingMenus();
    updateTerrainAidBadges();
  }
  requestAnimationFrame(animate);
}).catch((err) => {
  console.error('3D Asset Boot Error:', err);
  loadingEl.innerHTML = `<div style="color:#fca5a5;">加载本地 3D 资产失败：${err.message}</div>`;
});
