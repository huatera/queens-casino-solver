// V12: extend V11 only when its stalled root has no legal productive draw.
// A two-edge public reachability proof (Seed -> draw) can make Seed the
// returned root action. No deeper score or fictional drawn card is used.
const assert = require('node:assert/strict');
const B = require('../solver6_base.js');
const S6 = require('../solver6.js');
const AP = require('../autopilot_core.js');
const STALLED = require('./905-stalled-hand-draw.js');

function choose(snap, fallback) {
  const direct = STALLED.choose(snap, fallback);
  if (direct.selected || direct.reason !== 'no-legal-productive-draw'
    || !(snap.playerSkills || snap.skillIds || []).includes(164)) return direct;
  const seed = B.md.get('skills', 164);
  if ((snap.usedSkills?.[164] || 0) >= seed.limit_count || snap.mp < seed.cost) return direct;
  assert.equal(seed.effect_key1, 'addMp');
  assert.equal(seed.effect_value1, 15);
  assert.deepEqual(snap.deck, [], 'V12 must not receive hidden card identities');
  const visible = AP.snapToState(snap);
  // Charge the Seed edge against the very same expansion cap as all search.
  S6.expandPlays(visible);
  const evaluated = direct.evaluated + 1;
  const R = S6.buildState(visible);
  const facade = new B.X.SkillFacade();
  if (!facade.canInvoke(R.state2, R.p, 164)) return { ...direct, evaluated, reason: 'seed-not-legal' };
  const cost = facade.currentCost(R.p, seed);
  facade.invoke(R.state2, R.p, 164);
  assert.deepEqual(R.p.hand.cards.map(B.conv), visible.hand, 'Seed must leave public cards unchanged');
  assert.equal(R.deck.cards.length, 0, 'Seed must not reveal or invent cards');
  const after = { ...snap, deck: [], mp: R.p.specialPoint,
    usedSkills: { ...R.p.usedSkillCountMap },
    playerBuffs: B.buffSnap(R.p.buffState).map, enemyBuffs: B.buffSnap(R.e.buffState).map };
  const continuation = STALLED.choose(after, fallback);
  const charged = evaluated + continuation.evaluated;
  if (!continuation.selected) return { ...direct, evaluated: charged, reason: 'seed-unlocks-no-draw' };
  AP.resetPlan();
  return { command: { kind: 'skill', id: 164, key: '[164]', target: null,
    note: '905 public Seed-to-draw reachability' },
  reason: 'seed-unlocks-legal-draw', evaluated: charged,
  selected: { id: 164, targetIdx: null, drawn: 0, netGain: 0, cost,
    mpGain: after.mp - snap.mp, continuation: continuation.selected },
  candidates: continuation.candidates.map(candidate => ({ prefix: 164, ...candidate })) };
}

module.exports = { choose };
