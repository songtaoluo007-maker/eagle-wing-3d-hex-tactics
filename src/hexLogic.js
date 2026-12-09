// Preserved Hex Coordinate System, Terrain Rules, Skills, Combat Math, and Enemy AI
export const COLS = 9;
export const ROWS = 6;
export const HEX_SIZE = 1.65;
export const SQRT3 = Math.sqrt(3);

// 6 Axial Directions clockwise starting East
export const DIRS = [
  { q: 1, r: 0 },   // 0: E
  { q: 0, r: 1 },   // 1: SE
  { q: -1, r: 1 },  // 2: SW
  { q: -1, r: 0 },  // 3: W
  { q: 0, r: -1 },  // 4: NW
  { q: 1, r: -1 }   // 5: NE
];

export const hexKey = (q, r) => `${q},${r}`;

// Grid world center offset so battlefield centers around (0, 0)
const CENTER_X = HEX_SIZE * SQRT3 * 4.25;
const CENTER_Z = HEX_SIZE * 1.5 * 2.5;

export function axialToWorldXZ(q, r) {
  return {
    x: HEX_SIZE * SQRT3 * (q + r / 2) - CENTER_X,
    z: HEX_SIZE * 1.5 * r - CENTER_Z
  };
}

export function worldXZToAxial(x, z) {
  const wx = x + CENTER_X;
  const wz = z + CENTER_Z;
  const fq = ((SQRT3 / 3) * wx - (1 / 3) * wz) / HEX_SIZE;
  const fr = ((2 / 3) * wz) / HEX_SIZE;
  const fs = -fq - fr;

  let rq = Math.round(fq);
  let rr = Math.round(fr);
  let rs = Math.round(fs);
  const dq = Math.abs(rq - fq);
  const dr = Math.abs(rr - fr);
  const ds = Math.abs(rs - fs);

  if (dq > dr && dq > ds) rq = -rr - rs;
  else if (dr > ds) rr = -rq - rs;
  return { q: rq, r: rr };
}

export function hexDistance(a, b) {
  const dq = a.q - b.q;
  const dr = a.r - b.r;
  return (Math.abs(dq) + Math.abs(dq + dr) + Math.abs(dr)) / 2;
}

export const TERRAIN_INFO = {
  plains:        { label: '低地草坡', bonus: '标准通行，无修正' },
  road:          { label: '行军土路', bonus: '开阔通道；骑兵土路冲锋伤害 +10%' },
  highland:      { label: '高地坡台', bonus: '攻击伤害 +15%，弓手射程 +1' },
  forest_dense:  { label: '密林掩体', bonus: '林缘遮蔽，受击伤害 -15%' },
  forest_sparse: { label: '疏林边缘', bonus: '林缘掩护，受击伤害 -15%' },
  rock:          { label: '巨石阻挡', bonus: '不可通行；击退撞岩 +30 伤并眩晕' }
};

export const isForest = (t) => t === 'forest_dense' || t === 'forest_sparse';

export const SKILLS = {
  move: {
    id: 'move', name: '移动', fullName: '逐格行军', hotkey: 'M', cost: 1, cooldown: 0,
    meta: '每格 1 体力 · 绕开巨石障碍',
    desc: '按最短路径逐格行军并沿拐角转身，悬停预览绕障路径与落地夹击关系。'
  },
  attack_sword: {
    id: 'attack_sword', name: '骑枪突刺', fullName: '战马骑枪突刺', hotkey: 'A', cost: 1, cooldown: 0, range: 1, baseDmg: 54,
    meta: '1 体力 · 相邻 1 格 · 骑兵普攻',
    desc: '策马贴身突进并以精钢骑枪直刺敌军造成 54 伤害；攻击夹击或眩晕目标穿甲 30% 并可触发被动返体力。'
  },
  attack_shield: {
    id: 'attack_shield', name: '剑击', fullName: '单手剑劈砍', hotkey: 'A', cost: 1, cooldown: 0, range: 1, baseDmg: 42,
    meta: '1 体力 · 相邻 1 格 · 普攻',
    desc: '以王室长剑挥砍相邻敌军，造成 42 基础伤害。'
  },
  attack_bow: {
    id: 'attack_bow', name: '射击', fullName: '精准射击', hotkey: 'A', cost: 1, cooldown: 0, range: 3, baseDmg: 42,
    meta: '1 体力 · 射程 3 格（高地 +1）· 普攻',
    desc: '搭箭、瞄准、松弦发射实弹箭矢，命中瞬间结算 42 基础伤害。'
  },
  leap: {
    id: 'leap', name: '跃阵突袭', fullName: '跃阵突袭', hotkey: '1', cost: 1, cooldown: 1, range: 2, shockDmg: 25,
    meta: '1 体力 · 越障 2 格 · 冷却 1 回合',
    desc: '策马越过巨石或单位跃入 2 格内空地，落地震荡周围敌军造成 25 伤害并施加【失衡】；形成夹击时战意 +50%。'
  },
  bash: {
    id: 'bash', name: '破盾冲撞', fullName: '破盾冲撞', hotkey: '2', cost: 2, cooldown: 1, range: 1, baseDmg: 60, wallBonus: 30, unitBonus: 25,
    meta: '2 体力 · 击飞 1 格 · 撞岩/铁砧连携',
    desc: '骑枪重冲造成 60 伤并击飞 1 格：撞巨石 +30 伤弹回眩晕；撞向【雷恩】触发盾卫【铁砧追击】，反挥重盾 +35 伤、破甲 -10 并击回眩晕！'
  },
  sweep: {
    id: 'sweep', name: '裂阵横扫', fullName: '裂阵横扫', hotkey: '3', cost: 3, cooldown: 2, range: 1, baseDmg: 65, executeMult: 1.45,
    meta: '3 体力 · 120° 三格扇形 · 冷却 2 回合',
    desc: '策马横扫前方 120° 三格扇形造成 65 伤害；对【夹击/失衡/眩晕/破甲】敌军触发 +45%【破阵斩杀】。'
  },
  bond_ult: {
    id: 'bond_ult', name: '铁砧破阵杀', fullName: '✦ 铁砧破阵杀', hotkey: '4', cost: 2, cooldown: 3, isUlt: true,
    meta: '2 体力 · 羁绊合击 · 满战意 + 180° 夹击',
    desc: '先选被阿晨与雷恩 180° 夹击的敌军，再选阿晨反蹬落点：骑枪挑飞至盾前，雷恩反挥重盾破甲 -12 并击回原地，阿晨借力反蹬回撤。'
  },
  shield_crush: {
    id: 'shield_crush', name: '碎甲盾击', fullName: '碎甲盾击', hotkey: '1', cost: 2, cooldown: 1, range: 1, baseDmg: 48, armorBreak: 10,
    meta: '2 体力 · 相邻 1 格 · 破甲 -10',
    desc: '举起王室巨盾猛砸敌军造成 48 伤害并永久破甲 -10；击中夹击目标附带眩晕并充能 +50% 战意。'
  },
  fortify: {
    id: 'fortify', name: '铁壁固守', fullName: '铁壁固守', hotkey: '2', cost: 1, cooldown: 1, range: 0,
    meta: '1 体力 · 举盾固守 · 战意 +50%',
    desc: '举盾撑住架势：护甲 +12、铁砧追击伤害 +15，立刻为全队充能 +50% 羁绊战意。'
  },
  snipe: {
    id: 'snipe', name: '穿甲狙击', fullName: '穿甲狙击', hotkey: '1', cost: 2, cooldown: 1, range: 4, baseDmg: 54, armorBreak: 8,
    meta: '2 体力 · 射程 4 格（高地 +1）· 穿甲 40%',
    desc: '搭箭拉满射出穿甲箭矢，无视 40% 护甲造成 54 伤害并永久撕裂 8 点护甲。'
  },
  overwatch: {
    id: 'overwatch', name: '警戒封锁', fullName: '警戒封锁', hotkey: '2', cost: 2, cooldown: 1, range: 4, owDmg: 45,
    meta: '2 体力 · 3 格警戒封锁区 · 联动追射',
    desc: '在目标区域建立 3 格警戒网：敌军被击退或行经该区域时，艾琳自动狙击造成 45 无视护甲伤害！'
  }
};

export const UNIT_SKILL_MAP = {
  achen:  ['move', 'attack_sword', 'leap', 'bash', 'sweep', 'bond_ult'],
  ryan:   ['move', 'attack_shield', 'shield_crush', 'fortify', 'bond_ult'],
  aileen: ['move', 'attack_bow', 'snipe', 'overwatch']
};

export const CAMPAIGN_OBJECTIVES = {
  title: '鹰翼破阵 · 谷口伏击战',
  victoryCondition: '全歼谷口全部 4 名骸骨守军',
  defeatCondition: '我方 3 名英雄全部重伤退场',
  stars: [
    {
      star: 1,
      label: '一星通关',
      goal: '全歼敌方全部 4 个单位',
      hint: '利用阿晨【跃阵突袭】越过路边巨石切入敌后，配合高地艾琳远程压制逐个击破。'
    },
    {
      star: 2,
      label: '二星进阶',
      goal: '通关时我方全员存活（0 阵亡）',
      hint: '保持雷恩前排举盾或施放【铁壁固守】承伤，用【破盾冲撞】撞岩眩晕压制敌军输出。'
    },
    {
      star: 3,
      label: '三星完美',
      goal: '3 回合内全歼敌军，且触发 ≥ 2 次战术连携',
      hint: '形成 180° 夹击后从正面攻击触发【慢放必暴背刺】，或攒满战意发动【铁砧破阵杀】极速清场！'
    }
  ]
};

export function evaluateCampaignStars(st) {
  const enemies = st.units.filter((u) => u.team === 'enemy');
  const defeated = enemies.filter((u) => u.hp <= 0).length;
  const allEnemiesDead = defeated === enemies.length;

  const players = st.units.filter((u) => u.team === 'player');
  const alivePlayers = players.filter((u) => u.hp > 0).length;
  const zeroCasualties = alivePlayers === players.length;

  const combos = st.stats?.combos || 0;
  const withinTurns = st.turn <= 3;

  const s1Met = allEnemiesDead;
  const s2Met = allEnemiesDead && zeroCasualties;
  const s3Met = allEnemiesDead && withinTurns && combos >= 2;

  const starCount = (s1Met ? 1 : 0) + (s2Met ? 1 : 0) + (s3Met ? 1 : 0);

  return {
    starCount,
    items: [
      {
        ...CAMPAIGN_OBJECTIVES.stars[0],
        status: s1Met ? 'done' : (alivePlayers === 0 ? 'failed' : 'active'),
        progress: `已歼灭 ${defeated} / ${enemies.length}`
      },
      {
        ...CAMPAIGN_OBJECTIVES.stars[1],
        status: !zeroCasualties ? 'failed' : (s2Met ? 'done' : 'active'),
        progress: zeroCasualties ? `全员存活 (${alivePlayers}/${players.length})` : `已有阵亡 (${alivePlayers}/${players.length})`
      },
      {
        ...CAMPAIGN_OBJECTIVES.stars[2],
        status: !withinTurns ? 'failed' : (s3Met ? 'done' : 'active'),
        progress: `第 ${st.turn}/3 回合 · 连携 ${combos}/2`
      }
    ]
  };
}

export function createInitialGameState() {
  const tiles = new Map();

  // Continuous campaign layout: winding dirt road, NW highland plateau, dense southern pine grove,
  // sparse eastern woodland edge, and boulder obstacles (preserving all combo coordinates!).
  const terrainMap = {
    // Winding dirt campaign road connecting West to East across the valley
    '-1,3': 'road', '0,3': 'road', '1,3': 'road', '2,2': 'road', '3,2': 'road',
    '4,2': 'road', '5,2': 'road', '6,3': 'road', '7,3': 'road',
    // NW Highland Plateau with gentle sloped ramp
    '0,0': 'highland', '1,0': 'highland', '0,1': 'highland', '1,1': 'highland', '2,1': 'highland',
    // Minor SE Knoll
    '5,4': 'highland',
    // Group 1: Denser southern pine woodland
    '1,4': 'forest_dense', '2,4': 'forest_dense', '3,4': 'forest_dense', '2,5': 'forest_dense',
    // Group 2: Sparser eastern woodland edge
    '6,1': 'forest_sparse', '6,2': 'forest_sparse',
    // Boulder cluster obstacles (impassable + wall slam!)
    '2,3': 'rock', '5,1': 'rock', '0,4': 'rock'
  };

  for (let r = 0; r < ROWS; r++) {
    for (let col = 0; col < COLS; col++) {
      const q = col - Math.floor(r / 2);
      const key = hexKey(q, r);
      tiles.set(key, { q, r, col, row: r, terrain: terrainMap[key] || 'plains' });
    }
  }

  const units = [
    {
      id: 'achen', name: '阿晨', role: '骑兵 · 鹰翼破阵骑', unitClass: 'cavalry', team: 'player',
      q: 1, r: 3, hp: 140, maxHp: 140, armor: 14, baseArmor: 14, ap: 5, maxAp: 5,
      passiveName: '合围破胆', passiveDesc: '攻击【夹击/眩晕】目标无视 30% 护甲，每回合首次触发返还 +1 体力。',
      passiveAvailable: true, cooldowns: { leap: 0, bash: 0, sweep: 0, bond_ult: 0 }, statuses: []
    },
    {
      id: 'ryan', name: '雷恩', role: '盾卫 · 王室重盾', unitClass: 'shieldbearer', team: 'player',
      q: 3, r: 1, hp: 165, maxHp: 165, armor: 28, baseArmor: 28, ap: 4, maxAp: 4,
      passiveName: '铁砧追击', passiveDesc: '每回合限 1 次（不耗体力）：敌军被击退撞向雷恩时，反挥重盾 +35 伤、破甲 -10 并击回眩晕。',
      passiveAvailable: true, fortifyActive: false, cooldowns: { shield_crush: 0, fortify: 0, bond_ult: 0 }, statuses: []
    },
    {
      id: 'aileen', name: '艾琳', role: '弓手 · 高地游侠', unitClass: 'archer', team: 'player',
      q: 1, r: 1, hp: 105, maxHp: 105, armor: 8, baseArmor: 8, ap: 4, maxAp: 4,
      passiveName: '高地鹰眼', passiveDesc: '位于高地时射程 +1、伤害 +15%；警戒封锁区可自动追射敌军。',
      passiveAvailable: true, cooldowns: { snipe: 0, overwatch: 0 }, statuses: []
    },
    {
      id: 'enemy1', name: '铁甲骸卫', role: '敌军前排 · 高护甲', unitClass: 'enemy_shield', team: 'enemy',
      q: 3, r: 2, hp: 165, maxHp: 165, armor: 24, baseArmor: 24, moveRange: 2, atkRange: 1, atkPower: 38, statuses: []
    },
    {
      id: 'enemy4', name: '骸骨弩手', role: '敌军远程 · 身后靠岩', unitClass: 'enemy_archer', team: 'enemy',
      q: 4, r: 2, hp: 95, maxHp: 95, armor: 8, baseArmor: 8, moveRange: 2, atkRange: 3, atkPower: 32, statuses: []
    },
    {
      id: 'enemy2', name: '裂斧骸兵', role: '敌军突击 · 近战', unitClass: 'enemy_axe', team: 'enemy',
      q: 4, r: 3, hp: 125, maxHp: 125, armor: 12, baseArmor: 12, moveRange: 2, atkRange: 1, atkPower: 42, statuses: []
    },
    {
      id: 'enemy3', name: '暗咒祭司', role: '敌军术士 · 远程', unitClass: 'enemy_mage', team: 'enemy',
      q: 5, r: 3, hp: 85, maxHp: 85, armor: 4, baseArmor: 4, moveRange: 2, atkRange: 3, atkPower: 30, statuses: []
    }
  ];

  return {
    turn: 1,
    phase: 'player', // 'player' | 'enemy'
    bondGauge: 50,
    activeUnitId: 'achen',
    menuOpen: false,
    tiles,
    units,
    overwatchHexes: new Set(),
    overwatchReady: false,
    selectedAction: null,
    ultTargetHex: null,
    hoverHex: null,
    lockedHex: null,
    inspectedEnemyId: null,
    lastMoveUndo: null,
    isBusy: false,
    battleEnded: null, // null | 'victory' | 'defeat'
    backstabWindow: null, // { frontUnitId, backUnitId, targetId, critPreview, bonusApGranted }
    showGrid: false,
    showTerrainAid: false,
    stats: {
      totalDamage: 0,
      kills: 0,
      combos: 0,
      armorBroken: 0,
      heroes: {
        achen:  { damage: 0, kills: 0 },
        ryan:   { damage: 0, kills: 0 },
        aileen: { damage: 0, kills: 0 }
      }
    },
    logs: [
      { type: 'gold', text: '战役就绪：点击左上【任务】可随时核对三星目标；点击英雄呼出六角符文轮盘，点击敌军查看威胁范围。' },
      { type: 'cyan', text: '支持 [Z] 撤销移动、[Q/E] 旋转视角、[G] 六角网格、[T] 地形辅助。' }
    ]
  };
}

// ==================== PURE RULE QUERIES ====================
export const getAliveUnits = (st) => st.units.filter(u => u.hp > 0);
export const getPlayerUnits = (st) => st.units.filter(u => u.team === 'player' && u.hp > 0);
export const getEnemyUnits = (st) => st.units.filter(u => u.team === 'enemy' && u.hp > 0);
export const getUnitById = (st, id) => st.units.find(u => u.id === id);
export const getTile = (st, q, r) => st.tiles.get(hexKey(q, r)) || null;
export const hasStatus = (u, s) => u.statuses.includes(s);
export const addStatus = (u, s) => { if (!u.statuses.includes(s)) u.statuses.push(s); };

export function getUnitAt(st, q, r, overridePos = null) {
  for (const u of getAliveUnits(st)) {
    const uq = (overridePos && u.id === overridePos.id) ? overridePos.q : u.q;
    const ur = (overridePos && u.id === overridePos.id) ? overridePos.r : u.r;
    if (uq === q && ur === r) return u;
  }
  return null;
}

export function getFlankingPairs(st, enemy, overridePos = null) {
  if (!enemy || enemy.team !== 'enemy' || enemy.hp <= 0) return [];
  const pairs = [];
  for (let d = 0; d < 3; d++) {
    const a = { q: enemy.q + DIRS[d].q, r: enemy.r + DIRS[d].r };
    const b = { q: enemy.q + DIRS[d + 3].q, r: enemy.r + DIRS[d + 3].r };
    const ua = getUnitAt(st, a.q, a.r, overridePos);
    const ub = getUnitAt(st, b.q, b.r, overridePos);
    if (ua && ub && ua.team === 'player' && ub.team === 'player') {
      pairs.push({ a, b, ua, ub });
    }
  }
  return pairs;
}

export const isEnemyFlanked = (st, enemy, overridePos = null) => getFlankingPairs(st, enemy, overridePos).length > 0;

export function isBondUltPairOnEnemy(st, enemy) {
  return getFlankingPairs(st, enemy).some(
    p => (p.ua.id === 'achen' && p.ub.id === 'ryan') || (p.ua.id === 'ryan' && p.ub.id === 'achen')
  );
}

// Return the opposite ally standing 180° behind `enemy` when `frontAttacker` attacks from the front
export function getFlankBackAlly(st, frontAttacker, enemy) {
  if (!frontAttacker || !enemy || enemy.team !== 'enemy' || enemy.hp <= 0) return null;
  for (const p of getFlankingPairs(st, enemy)) {
    if (p.ua.id === frontAttacker.id && p.ub.hp > 0) return p.ub;
    if (p.ub.id === frontAttacker.id && p.ua.hp > 0) return p.ua;
  }
  return null;
}

// Guaranteed-Crit Backstab calculation (1.65x CRIT + 35% armor pierce against slow-mo exposed back!)
export function evaluateBackstabCrit(st, backUnit, target, overrideHp = null) {
  if (!backUnit || !target) return null;
  const basePower = backUnit.id === 'achen' ? 54 : (backUnit.id === 'ryan' ? 48 : 46);
  const strike = calcStrikeDamage(st, { attacker: backUnit, target, basePower, armorIgnoreOverride: 0.35 });
  const critMult = 1.65;
  const totalDmg = Math.round(strike.damage * critMult);
  const curHp = overrideHp !== null ? overrideHp : target.hp;
  const remainHp = Math.max(0, curHp - totalDmg);
  return {
    backUnit,
    target,
    totalDmg,
    remainHp,
    lethal: remainHp <= 0,
    critMult,
    lines: [
      ...strike.lines,
      { label: '⚡ 夹击破绽 · 必定暴击', val: `×${critMult}`, isAssist: true }
    ]
  };
}

export function computeReachableMoves(st, unit, maxStepsOverride = null) {
  const res = new Map();
  const maxSteps = maxStepsOverride !== null ? maxStepsOverride : unit.ap;
  if (!unit || maxSteps <= 0) return res;

  const queue = [{ q: unit.q, r: unit.r, cost: 0, path: [{ q: unit.q, r: unit.r }] }];
  const visited = new Map([[hexKey(unit.q, unit.r), 0]]);

  while (queue.length > 0) {
    const cur = queue.shift();
    if (cur.cost >= maxSteps) continue;
    for (const dir of DIRS) {
      const nq = cur.q + dir.q;
      const nr = cur.r + dir.r;
      const key = hexKey(nq, nr);
      const tile = getTile(st, nq, nr);
      if (!tile || tile.terrain === 'rock' || getUnitAt(st, nq, nr)) continue;
      const nc = cur.cost + 1;
      if (!visited.has(key) || visited.get(key) > nc) {
        visited.set(key, nc);
        const entry = { q: nq, r: nr, cost: nc, path: [...cur.path, { q: nq, r: nr }] };
        res.set(key, entry);
        queue.push(entry);
      }
    }
  }
  return res;
}

export function getValidTargets(st, unit, actionId) {
  const valid = new Map();
  if (!actionId || !unit || unit.hp <= 0) return valid;
  if (actionId === 'move') return computeReachableMoves(st, unit);

  const sk = SKILLS[actionId];
  if (!sk || unit.ap < sk.cost || (unit.cooldowns[actionId] || 0) > 0) return valid;

  if (actionId === 'leap') {
    for (const tile of st.tiles.values()) {
      const dist = hexDistance(unit, tile);
      if (dist >= 1 && dist <= sk.range && tile.terrain !== 'rock' && !getUnitAt(st, tile.q, tile.r)) {
        valid.set(hexKey(tile.q, tile.r), { q: tile.q, r: tile.r, dist });
      }
    }
  } else if (actionId === 'attack_sword' || actionId === 'attack_shield' || actionId === 'bash' || actionId === 'shield_crush') {
    for (let d = 0; d < 6; d++) {
      const tq = unit.q + DIRS[d].q, tr = unit.r + DIRS[d].r;
      const u = getUnitAt(st, tq, tr);
      if (u && u.team === 'enemy') valid.set(hexKey(tq, tr), { q: tq, r: tr, dirIndex: d, target: u });
    }
  } else if (actionId === 'sweep') {
    for (let d = 0; d < 6; d++) {
      const tq = unit.q + DIRS[d].q, tr = unit.r + DIRS[d].r;
      if (getTile(st, tq, tr)) valid.set(hexKey(tq, tr), { q: tq, r: tr, dirIndex: d });
    }
  } else if (actionId === 'fortify') {
    valid.set(hexKey(unit.q, unit.r), { q: unit.q, r: unit.r, self: true });
  } else if (actionId === 'attack_bow' || actionId === 'snipe') {
    const maxR = sk.range + (getTile(st, unit.q, unit.r)?.terrain === 'highland' ? 1 : 0);
    for (const u of getEnemyUnits(st)) {
      if (hexDistance(unit, u) <= maxR) valid.set(hexKey(u.q, u.r), { q: u.q, r: u.r, target: u });
    }
  } else if (actionId === 'overwatch') {
    const maxR = sk.range + (getTile(st, unit.q, unit.r)?.terrain === 'highland' ? 1 : 0);
    for (const tile of st.tiles.values()) {
      if (tile.terrain !== 'rock' && hexDistance(unit, tile) >= 1 && hexDistance(unit, tile) <= maxR) {
        valid.set(hexKey(tile.q, tile.r), { q: tile.q, r: tile.r });
      }
    }
  } else if (actionId === 'bond_ult') {
    if (st.bondGauge < 100) return valid;
    const achen = getUnitById(st, 'achen'), ryan = getUnitById(st, 'ryan');
    if (!achen || !ryan || achen.hp <= 0 || ryan.hp <= 0) return valid;
    if (!st.ultTargetHex) {
      for (const u of getEnemyUnits(st)) {
        if (isBondUltPairOnEnemy(st, u)) valid.set(hexKey(u.q, u.r), { q: u.q, r: u.r, target: u, phase: 1 });
      }
    } else {
      for (const tile of st.tiles.values()) {
        const dist = hexDistance(achen, tile);
        if (dist >= 1 && dist <= 2 && tile.terrain !== 'rock' && !getUnitAt(st, tile.q, tile.r)) {
          valid.set(hexKey(tile.q, tile.r), { q: tile.q, r: tile.r, phase: 2 });
        }
      }
    }
  }
  return valid;
}

export function calcStrikeDamage(st, { attacker, target, basePower, isSweep = false, armorIgnoreOverride = null }) {
  const flanked = target.team === 'enemy' && isEnemyFlanked(st, target);
  const stunned = hasStatus(target, 'stunned');
  const unbalanced = hasStatus(target, 'unbalanced');
  const shattered = hasStatus(target, 'shattered');
  const ignorePct = armorIgnoreOverride !== null ? armorIgnoreOverride : (attacker.id === 'achen' && (flanked || stunned) ? 0.3 : 0);
  const effArmor = Math.round(target.armor * (1 - ignorePct));
  const afterArmor = Math.max(8, basePower - effArmor);

  const atkTerrain = getTile(st, attacker.q, attacker.r)?.terrain;
  const high = atkTerrain === 'highland';
  const cavRoad = attacker.unitClass === 'cavalry' && atkTerrain === 'road';
  const forest = isForest(getTile(st, target.q, target.r)?.terrain);
  const exec = isSweep && (flanked || unbalanced || stunned || shattered);

  let mult = 1.0;
  const lines = [{ label: `基础 ${basePower} - 护甲 ${effArmor}${ignorePct ? ` (穿甲${Math.round(ignorePct * 100)}%)` : ''}`, val: `${afterArmor}` }];
  if (high)    { mult *= 1.15; lines.push({ label: '高地坡台压制', val: '×1.15' }); }
  if (cavRoad) { mult *= 1.10; lines.push({ label: '骑兵土路冲锋', val: '×1.10' }); }
  if (forest)  { mult *= 0.85; lines.push({ label: '林缘掩体减伤', val: '×0.85' }); }
  if (unbalanced) { mult *= 1.15; lines.push({ label: '目标【失衡】易伤', val: '×1.15' }); }
  if (exec)    { mult *= SKILLS.sweep.executeMult; lines.push({ label: '【破阵斩杀】加成', val: '×1.45' }); }

  return { damage: Math.round(afterArmor * mult), flanked, stunned, unbalanced, executeBonus: exec, lines };
}

export function evaluateActionPreview(st, unit, actionId, targetHex) {
  if (!actionId || !targetHex || !unit) return null;
  const entry = getValidTargets(st, unit, actionId).get(hexKey(targetHex.q, targetHex.r));
  if (!entry) return null;

  if (actionId === 'move') {
    const futureFlanks = [];
    for (const u of getEnemyUnits(st)) {
      const pairs = getFlankingPairs(st, u, { id: unit.id, q: targetHex.q, r: targetHex.r });
      if (pairs.length) futureFlanks.push({ enemy: u, pairs });
    }
    return { type: 'move', unit, targetHex, path: entry.path, apCost: entry.cost, apRefund: 0, futureFlanks, hits: [] };
  }

  if (actionId === 'attack_sword' || actionId === 'attack_shield' || actionId === 'attack_bow') {
    const target = entry.target;
    const sk = SKILLS[actionId];
    const strike = calcStrikeDamage(st, { attacker: unit, target, basePower: sk.baseDmg });
    const triggersPassive = unit.id === 'achen' && unit.passiveAvailable && (strike.flanked || strike.stunned);
    const remainHp = Math.max(0, target.hp - strike.damage);
    const lines = [...strike.lines];
    let backstabTrigger = null;
    if (actionId !== 'attack_bow' && remainHp > 0) {
      const backAlly = getFlankBackAlly(st, unit, target);
      if (backAlly) {
        const bs = evaluateBackstabCrit(st, backAlly, target, remainHp);
        backstabTrigger = { backAlly, target, estCritDmg: bs.totalDmg };
        lines.push({ label: `⚡ 慢放牵制 · ${backAlly.name}+1体力必暴背刺`, val: `暴击 -${bs.totalDmg}`, isAssist: true });
      }
    }
    return {
      type: actionId, unit, targetHex, apCost: sk.cost, apRefund: triggersPassive ? 1 : 0, triggersPassive, backstabTrigger,
      hits: [{
        unit: target, totalDmg: strike.damage, remainHp,
        lethal: remainHp <= 0, flanked: strike.flanked, willApplyStatus: [], lines
      }]
    };
  }

  if (actionId === 'leap') {
    const aoeHexes = [], hits = [];
    for (const dir of DIRS) {
      const nq = targetHex.q + dir.q, nr = targetHex.r + dir.r;
      if (!getTile(st, nq, nr)) continue;
      aoeHexes.push({ q: nq, r: nr });
      const u = getUnitAt(st, nq, nr);
      if (u && u.team === 'enemy') {
        const dmg = SKILLS.leap.shockDmg;
        hits.push({ unit: u, totalDmg: dmg, remainHp: Math.max(0, u.hp - dmg), lethal: u.hp - dmg <= 0, willApplyStatus: ['unbalanced'], lines: [{ label: '越障落地范围震荡', val: `${dmg}` }] });
      }
    }
    const futureFlanks = [];
    for (const u of getEnemyUnits(st)) {
      const pairs = getFlankingPairs(st, u, { id: unit.id, q: targetHex.q, r: targetHex.r });
      if (pairs.length) futureFlanks.push({ enemy: u, pairs });
    }
    return { type: 'leap', unit, targetHex, aoeHexes, apCost: SKILLS.leap.cost, apRefund: 0, futureFlanks, hits };
  }

  if (actionId === 'bash') {
    const target = entry.target, dir = DIRS[entry.dirIndex];
    const pushHex = { q: target.q + dir.q, r: target.r + dir.r };
    const pushTile = getTile(st, pushHex.q, pushHex.r);
    const blocker = pushTile ? getUnitAt(st, pushHex.q, pushHex.r) : null;
    const ryan = getUnitById(st, 'ryan');

    let collisionType = 'knockback', collisionBonus = 0, collisionLabel = '直线击退 1 格', ryanAssist = false, armorBreak = 0;
    if (!pushTile || pushTile.terrain === 'rock') {
      collisionType = 'wall'; collisionBonus = SKILLS.bash.wallBonus;
      collisionLabel = !pushTile ? '撞击边缘 (+30 & 眩晕)' : '撞击巨石障碍 (+30 & 眩晕)';
    } else if (blocker && blocker.id === 'ryan' && ryan && ryan.passiveAvailable) {
      collisionType = 'ryan_anvil'; ryanAssist = true;
      collisionBonus = 35 + (ryan.fortifyActive ? 15 : 0); armorBreak = 10;
      collisionLabel = `🛡 雷恩【铁砧追击】顺手挥盾 (+${collisionBonus}伤 · 破甲-10 · 眩晕)`;
    } else if (blocker && blocker.team === 'enemy') {
      collisionType = 'enemy_collision'; collisionBonus = SKILLS.bash.unitBonus;
      collisionLabel = `连环撞击「${blocker.name}」(+25 & 眩晕)`;
    } else if (blocker && blocker.team === 'player') {
      collisionType = 'ally_collision'; collisionBonus = SKILLS.bash.unitBonus;
      collisionLabel = `撞击友军「${blocker.name}」(+25 & 眩晕)`;
    }

    const finalHex = collisionType === 'knockback' ? pushHex : { q: target.q, r: target.r };
    const aileenAssist = st.overwatchReady && st.overwatchHexes.has(hexKey(finalHex.q, finalHex.r));
    const owDmg = aileenAssist ? SKILLS.overwatch.owDmg : 0;

    const strike = calcStrikeDamage(st, { attacker: unit, target, basePower: SKILLS.bash.baseDmg });
    const totalDmg = strike.damage + collisionBonus + owDmg;
    const lines = [...strike.lines];
    if (collisionBonus > 0) lines.push({ label: collisionLabel, val: `+${collisionBonus}`, isAssist: ryanAssist });
    if (aileenAssist) lines.push({ label: '🏹 艾琳【警戒援护狙击】', val: `+${owDmg}`, isAssist: true });

    const hits = [{
      unit: target, totalDmg, remainHp: Math.max(0, target.hp - totalDmg), lethal: target.hp - totalDmg <= 0,
      flanked: strike.flanked, willApplyStatus: [...(collisionBonus > 0 ? ['stunned'] : []), ...(armorBreak > 0 ? ['shattered'] : [])],
      armorBreak, lines
    }];
    if (collisionType === 'enemy_collision' && blocker) {
      hits.push({ unit: blocker, totalDmg: 25, remainHp: Math.max(0, blocker.hp - 25), lethal: blocker.hp - 25 <= 0, isSecondary: true, willApplyStatus: [], lines: [{ label: '连环撞击波及', val: '25' }] });
    }
    const triggersPassive = unit.id === 'achen' && unit.passiveAvailable && (strike.flanked || strike.stunned);
    return {
      type: 'bash', unit, targetHex, dirIndex: entry.dirIndex, pushHex, collisionType, collisionLabel,
      blocker, ryanAssist, aileenAssist, armorBreak,
      apCost: SKILLS.bash.cost, apRefund: triggersPassive ? 1 : 0, triggersPassive, hits
    };
  }

  if (actionId === 'sweep') {
    const d = entry.dirIndex, fanDirs = [(d + 5) % 6, d, (d + 1) % 6];
    const fanHexes = [], hits = [];
    let anyPassive = false;
    let backstabTrigger = null;
    for (const fd of fanDirs) {
      const fq = unit.q + DIRS[fd].q, fr = unit.r + DIRS[fd].r;
      if (!getTile(st, fq, fr)) continue;
      fanHexes.push({ q: fq, r: fr });
      const u = getUnitAt(st, fq, fr);
      if (u && u.team === 'enemy') {
        const strike = calcStrikeDamage(st, { attacker: unit, target: u, basePower: SKILLS.sweep.baseDmg, isSweep: true });
        if (strike.flanked || strike.stunned) anyPassive = true;
        const remainHp = Math.max(0, u.hp - strike.damage);
        const lines = [...strike.lines];
        if (!backstabTrigger && remainHp > 0) {
          const backAlly = getFlankBackAlly(st, unit, u);
          if (backAlly) {
            const bs = evaluateBackstabCrit(st, backAlly, u, remainHp);
            backstabTrigger = { backAlly, target: u, estCritDmg: bs.totalDmg };
            lines.push({ label: `⚡ 慢放牵制 · ${backAlly.name}+1体力必暴背刺`, val: `暴击 -${bs.totalDmg}`, isAssist: true });
          }
        }
        hits.push({ unit: u, totalDmg: strike.damage, remainHp, lethal: remainHp <= 0, flanked: strike.flanked, executeBonus: strike.executeBonus, willApplyStatus: [], lines });
      }
    }
    const triggersPassive = unit.id === 'achen' && unit.passiveAvailable && anyPassive;
    return { type: 'sweep', unit, targetHex, dirIndex: d, fanHexes, apCost: SKILLS.sweep.cost, apRefund: triggersPassive ? 1 : 0, triggersPassive, backstabTrigger, hits };
  }

  if (actionId === 'bond_ult') {
    const achen = getUnitById(st, 'achen'), ryan = getUnitById(st, 'ryan');
    const targetPos = st.ultTargetHex || targetHex;
    const target = getUnitAt(st, targetPos.q, targetPos.r);
    if (!target) return null;
    const reboundHex = st.ultTargetHex ? targetHex : null;
    const strikeA = calcStrikeDamage(st, { attacker: achen, target, basePower: 65, armorIgnoreOverride: 0.4 });
    const ryanDmg = 55 + (ryan.fortifyActive ? 15 : 0);
    const totalDmg = strikeA.damage + ryanDmg;
    const rbTile = reboundHex ? getTile(st, reboundHex.q, reboundHex.r) : null;
    return {
      type: 'bond_ult', unit, targetHex: targetPos, reboundHex, phase: st.ultTargetHex ? 2 : 1,
      achen, ryan, apCost: SKILLS.bond_ult.cost, apRefund: 0, armorBreak: 12,
      hits: [{
        unit: target, totalDmg, remainHp: Math.max(0, target.hp - totalDmg), lethal: target.hp - totalDmg <= 0,
        flanked: true, willApplyStatus: ['stunned', 'shattered'], armorBreak: 12,
        lines: [
          { label: '① 阿晨破阵重斩 (穿甲40%)', val: `${strikeA.damage}` },
          { label: '② 雷恩铁砧砸击 (碎甲-12 & 眩晕)', val: `+${ryanDmg}`, isAssist: true },
          { label: rbTile ? `③ 阿晨借力反蹬至格(${rbTile.col + 1},${rbTile.row + 1})` : '③ 选定目标后再选反蹬安全落点', val: '慢放回撤' }
        ]
      }]
    };
  }

  if (actionId === 'shield_crush') {
    const target = entry.target;
    const strike = calcStrikeDamage(st, { attacker: unit, target, basePower: SKILLS.shield_crush.baseDmg });
    const remainHp = Math.max(0, target.hp - strike.damage);
    const lines = [...strike.lines, { label: '王室巨盾碎甲 (-10 护甲)', val: '破甲' }];
    let backstabTrigger = null;
    if (remainHp > 0) {
      const backAlly = getFlankBackAlly(st, unit, target);
      if (backAlly) {
        const bs = evaluateBackstabCrit(st, backAlly, target, remainHp);
        backstabTrigger = { backAlly, target, estCritDmg: bs.totalDmg };
        lines.push({ label: `⚡ 慢放牵制 · ${backAlly.name}+1体力必暴背刺`, val: `暴击 -${bs.totalDmg}`, isAssist: true });
      }
    }
    return {
      type: 'shield_crush', unit, targetHex, armorBreak: 10, apCost: 2, apRefund: 0, backstabTrigger,
      hits: [{
        unit: target, totalDmg: strike.damage, remainHp, lethal: remainHp <= 0,
        flanked: strike.flanked, willApplyStatus: strike.flanked ? ['shattered', 'stunned'] : ['shattered'], armorBreak: 10,
        lines
      }]
    };
  }

  if (actionId === 'fortify') return { type: 'fortify', unit, targetHex, apCost: 1, apRefund: 0, hits: [] };

  if (actionId === 'snipe') {
    const target = entry.target;
    const strike = calcStrikeDamage(st, { attacker: unit, target, basePower: SKILLS.snipe.baseDmg, armorIgnoreOverride: 0.4 });
    return {
      type: 'snipe', unit, targetHex, armorBreak: 8, apCost: 2, apRefund: 0,
      hits: [{
        unit: target, totalDmg: strike.damage, remainHp: Math.max(0, target.hp - strike.damage), lethal: target.hp - strike.damage <= 0,
        flanked: strike.flanked, willApplyStatus: ['shattered'], armorBreak: 8,
        lines: [...strike.lines, { label: '穿甲箭头撕裂 (-8 护甲)', val: '破甲' }]
      }]
    };
  }

  if (actionId === 'overwatch') {
    const zone = [{ q: targetHex.q, r: targetHex.r }];
    for (const d of [0, 5]) {
      const nq = targetHex.q + DIRS[d].q, nr = targetHex.r + DIRS[d].r;
      const t = getTile(st, nq, nr);
      if (t && t.terrain !== 'rock') zone.push({ q: nq, r: nr });
    }
    return { type: 'overwatch', unit, targetHex, zone, apCost: 2, apRefund: 0, hits: [] };
  }
  return null;
}

// Compute enemy movement + attack threat zone for tactical danger inspection
export function computeEnemyThreatRange(st, enemy) {
  const moveHexes = new Set();
  const attackHexes = new Set();
  if (!enemy || enemy.team !== 'enemy' || enemy.hp <= 0 || hasStatus(enemy, 'stunned')) {
    return { moveHexes, attackHexes };
  }
  const origins = [{ q: enemy.q, r: enemy.r }];
  const reachable = computeReachableMoves(st, enemy, enemy.moveRange);
  for (const [k, entry] of reachable.entries()) {
    moveHexes.add(k);
    origins.push({ q: entry.q, r: entry.r });
  }
  for (const orig of origins) {
    for (const tile of st.tiles.values()) {
      if (tile.terrain === 'rock') continue;
      const d = hexDistance(orig, tile);
      if (d >= 1 && d <= enemy.atkRange) {
        attackHexes.add(hexKey(tile.q, tile.r));
      }
    }
  }
  return { moveHexes, attackHexes };
}

// ==================== ENEMY TURN TACTICAL AI PLANNER ====================
export function planEnemyAction(st, enemy) {
  const players = getPlayerUnits(st);
  if (players.length === 0) return { type: 'wait' };
  if (hasStatus(enemy, 'stunned')) return { type: 'stunned' };

  const isRanged = enemy.atkRange > 1;
  const reachable = computeReachableMoves(st, enemy, enemy.moveRange);
  const candidates = [
    { q: enemy.q, r: enemy.r, path: [{ q: enemy.q, r: enemy.r }], moved: false },
    ...[...reachable.values()].map((e) => ({ q: e.q, r: e.r, path: e.path, moved: true }))
  ];

  // Evaluate every (candidate position, player target) pair for tactical attack options
  let bestAttack = null;
  for (const pos of candidates) {
    const posTile = getTile(st, pos.q, pos.r);
    const stepsOverwatch = st.overwatchReady && pos.path.slice(1).some((h) => st.overwatchHexes.has(hexKey(h.q, h.r)));
    const minDistToAnyPlayer = Math.min(...players.map((p) => hexDistance(pos, p)));

    for (const target of players) {
      const dist = hexDistance(pos, target);
      if (dist > enemy.atkRange) continue;

      const strike = calcStrikeDamage(st, { attacker: { ...enemy, q: pos.q, r: pos.r }, target, basePower: enemy.atkPower });
      let score = strike.damage * 1.4;
      if (strike.damage >= target.hp) score += 130; // Prioritize lethal finish!
      if (target.id === 'aileen') score += 8;       // Slight pressure on backline archer
      if (posTile?.terrain === 'highland') score += 16;
      if (isForest(posTile?.terrain)) score += 10;
      if (isRanged) {
        // Ranged archers/mages prefer safe standoff distance (2..atkRange) over melee contact
        if (minDistToAnyPlayer === 1) score -= 28;
        else if (dist >= 2) score += 12;
      } else if (!pos.moved) {
        score += 4;
      }
      if (stepsOverwatch) score -= 14; // Mild caution around visible overwatch (can still be baited!)

      if (!bestAttack || score > bestAttack.score) {
        bestAttack = {
          score,
          type: pos.moved ? 'move_and_attack' : 'attack',
          path: pos.path,
          dest: pos,
          target,
          damage: strike.damage
        };
      }
    }
  }
  if (bestAttack) return bestAttack;

  // No hero in range this turn -> advance intelligently toward nearest hero using cover/highland
  let nearest = players[0];
  let bestDist = hexDistance(enemy, nearest);
  for (const p of players) {
    const d = hexDistance(enemy, p);
    if (d < bestDist) { bestDist = d; nearest = p; }
  }

  let bestMove = null;
  for (const pos of candidates) {
    if (!pos.moved) continue;
    const d = hexDistance(pos, nearest);
    if (d >= bestDist) continue;
    const posTile = getTile(st, pos.q, pos.r);
    const stepsOverwatch = st.overwatchReady && pos.path.slice(1).some((h) => st.overwatchHexes.has(hexKey(h.q, h.r)));
    let score = (bestDist - d) * 35;
    if (posTile?.terrain === 'highland') score += 12;
    if (isForest(posTile?.terrain)) score += 8;
    if (isRanged && d === 1) score -= 18;
    if (stepsOverwatch) score -= 12;

    if (!bestMove || score > bestMove.score) {
      bestMove = { score, type: 'move', path: pos.path, dest: pos };
    }
  }
  return bestMove || { type: 'wait' };
}
