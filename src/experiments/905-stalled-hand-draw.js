// V11: a root boundary rule, with no depth/local-score replacement. When the
// frozen command is endTurn and no visible play is legal, compare productive
// draw skills using public net hand gain, then MP cost and stable IDs/indices.
const assert = require('node:assert/strict');
const B = require('../solver6_base.js');
const S6 = require('../solver6.js');
const AP = require('../autopilot_core.js');
const SUPPORTED = new Set([111, 122, 123, 124]);

function choose(snap, fallback, opts = {}) {
  let evaluated = 0;
  const unchanged = reason => ({ command: fallback, reason, evaluated, candidates: [] });
  if (!snap || snap.questId !== 905 || snap.feId !== 9 || snap.phase !== 'player_select') {
    return unchanged('outside-905-player-turn');
  }
  assert.deepEqual(snap.deck, [], 'V11 must not receive hidden card identities');
  assert.ok(Number.isInteger(snap.deckCount) && snap.deckCount >= 0, 'public deckCount is required');
  if (!fallback || fallback.kind !== 'endTurn' || !snap.conds.length) return unchanged('not-an-end-turn');
  if (!snap.deckCount) return unchanged('empty-deck');
  const ids = [...new Set(snap.playerSkills || snap.skillIds || [])].filter(id => SUPPORTED.has(id)
    && (!B.skillNeedsTarget(id) || snap.playerHand.length > 0)).sort((a, b) => a - b);
  if (!ids.length) return unchanged('no-supported-draw-skill');
  const visible = AP.snapToState(snap);
  if (visible.hand.length && !opts.precheckedNoLegalPlay) {
    const plays = S6.expandPlays(visible);
    evaluated++;
    if (plays.length) return unchanged('visible-play-still-legal');
  }
  const R = S6.buildState(visible);
  const facade = new B.X.SkillFacade();
  const candidates = [];
  for (const id of ids) {
    const targets = B.skillNeedsTarget(id) ? visible.hand.map((_, index) => index) : [null];
    for (const targetIdx of targets) {
      // The root is already known to have zero legal plays. Charge the same
      // expansion unit again for each extra skill/target legality check.
      S6.expandPlays(visible);
      evaluated++;
      const target = targetIdx == null ? null : R.p.hand.cards[targetIdx];
      if (!facade.canInvoke(R.state2, R.p, id, target ? target.id : undefined)) continue;
      const skill = B.md.get('skills', id);
      const requested = id === 111 ? skill.effect_value1
        : id === 122 ? Math.max(0, skill.effect_value2 - visible.hand.length)
          : id === 123 ? 1 + (target.n >= 8 ? 1 : 0) : skill.effect_value2;
      const drawn = Math.min(snap.deckCount, requested);
      if (drawn <= 0) continue;
      const discarded = target ? 1 : 0;
      candidates.push({ id, targetIdx, drawn, netGain: drawn - discarded,
        cost: facade.currentCost(R.p, skill) });
    }
  }
  candidates.sort((a, b) => b.netGain - a.netGain || a.cost - b.cost
    || a.id - b.id || (a.targetIdx ?? -1) - (b.targetIdx ?? -1));
  const selected = candidates[0];
  if (!selected) return { command: fallback, reason: 'no-legal-productive-draw', evaluated, candidates };
  const card = selected.targetIdx == null ? null : snap.playerHand[selected.targetIdx];
  const target = card ? { n: card.n, s: card.s, sq: !!card.sq, idx: selected.targetIdx } : null;
  AP.resetPlan();
  return { command: { kind: 'skill', id: selected.id, key: `[${selected.id}]`, target,
    note: '905 stalled-hand public draw boundary' },
  reason: 'productive-stalled-hand-draw', selected, evaluated, candidates };
}
module.exports = { choose };
