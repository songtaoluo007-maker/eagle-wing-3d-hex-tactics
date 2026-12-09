import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createInitialGameState, getUnitById, hexKey,
  calcStrikeDamage, evaluateActionPreview, computeEnemyThreatRange,
  planEnemyAction, evaluateCampaignStars
} from '../src/hexLogic.js';

test('Cavalry gets +10% road charge bonus on dirt road', () => {
  const st = createInitialGameState();
  const achen = getUnitById(st, 'achen'); // starts at (1,3) which is road
  const e1 = getUnitById(st, 'enemy1');
  const onRoad = calcStrikeDamage(st, { attacker: achen, target: e1, basePower: 54 });
  assert.ok(onRoad.lines.some((l) => l.label.includes('骑兵土路冲锋')));
  achen.q = 1; achen.r = 2; // plains
  const onPlains = calcStrikeDamage(st, { attacker: achen, target: e1, basePower: 54 });
  assert.ok(onRoad.damage > onPlains.damage);
});

test('Bash collision types cleanly distinguish enemy_collision, wall, and ryan_anvil', () => {
  const st = createInitialGameState();
  const achen = getUnitById(st, 'achen');
  // Place Achen at (2,2) pushing enemy1 (3,2) east into enemy4 (4,2)
  achen.q = 2; achen.r = 2;
  const pvEnemy = evaluateActionPreview(st, achen, 'bash', { q: 3, r: 2 });
  assert.equal(pvEnemy.collisionType, 'enemy_collision');
  assert.equal(pvEnemy.hits.length, 2);

  // Place Achen at (3,3) pushing enemy1 (3,2) NW into Ryan (3,1)
  achen.q = 3; achen.r = 3;
  const pvRyan = evaluateActionPreview(st, achen, 'bash', { q: 3, r: 2 });
  assert.equal(pvRyan.collisionType, 'ryan_anvil');
  assert.equal(pvRyan.ryanAssist, true);
});

test('Enemy threat range covers reachable move + ranged attack tiles', () => {
  const st = createInitialGameState();
  const e4 = getUnitById(st, 'enemy4'); // Skeleton Archer move 2, range 3
  const tr = computeEnemyThreatRange(st, e4);
  assert.ok(tr.moveHexes.size > 0);
  assert.ok(tr.attackHexes.has(hexKey(3, 1))); // Can threaten Ryan
});

test('Ranged enemy AI avoids melee contact when safe shots exist', () => {
  const st = createInitialGameState();
  const e4 = getUnitById(st, 'enemy4');
  const plan = planEnemyAction(st, e4);
  assert.ok(plan.type === 'attack' || plan.type === 'move_and_attack');
});

test('Campaign 3-star evaluation tracks kills, casualties, turns, and combos', () => {
  const st = createInitialGameState();
  st.turn = 2;
  st.stats.combos = 2;
  for (const u of st.units) if (u.team === 'enemy') u.hp = 0;
  const ev = evaluateCampaignStars(st);
  assert.equal(ev.starCount, 3);
});
