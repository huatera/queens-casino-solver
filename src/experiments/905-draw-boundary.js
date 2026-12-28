// Isolated V6: retain V5's per-root selector and scoring, but stop a branch at
// the first guaranteed hidden-card draw. Only the public deck COUNT is used.
// The engine reveals the actual cards before another search may cross it.
const B = require('../solver6_base.js');
const S6 = require('../solver6.js');
const S8 = require('../solver8.js');
const LIVE = require('../solver_live.js');
const { CN } = B;

function actionKey(action) {
  if (!action) return null;
  return [action.type || '', action.id || '', action.key || '', action.targetIdx ?? ''].join('|');
}

function skillCandidates(st, opts = {}) {
  return LIVE.skillCandidates(st).filter(({ sid }) => !opts.rejectEmptyRestoration
    || sid !== 122 || (st.hand.length < 5 && st.deckCount > 0));
}

function knownPlayDrawCount(state, action) {
  const deckCount = Math.max(0, Number(state.deckCount || 0));
  if (!deckCount) return 0;
  const index = state.hand.findIndex(card => CN(card) === action.key);
  if (index < 0) return 0;
  const card = state.hand[index];
  const master = B.md.get('field_effects', state.feId) || {};
  const visibleCard = c => ({ n: c.n, suits: [c.s], options: c.o || {} });
  const visibleState = { player: { hand: { cards: state.hand } },
    board: { cards: state.board.map(visibleCard) } };
  let amount = Math.min(deckCount, new B.X.AdditionalCard().amount(
    visibleState, visibleCard(card), master.can_draw_by_last_card === true,
    master.can_draw_by_hand_size === true));
  // Controller resolves AdditionalCard before FE9.onSendCard. Wakarase with
  // an existing Kuppuku draws up to two MORE cards from the remaining deck.
  const internal = state.fe && state.fe.internalState;
  if (state.feId === 9 && internal && (state.playerBuffs || {}).kuppuku > 0) {
    const stance = internal.stance + (card.s === 's' ? card.n : card.s === 'h' ? -card.n : 0);
    if (stance >= internal.stanceLimit) amount += Math.min(2, deckCount - amount);
  }
  return amount;
}

function knownSkillDrawCount(state, action) {
  const deckCount = Math.max(0, Number(state.deckCount || 0));
  if (!deckCount) return 0;
  const skill = B.md.get('skills', action.id) || {};
  const keys = [skill.effect_key1, skill.effect_key2];
  const values = [skill.effect_value1, skill.effect_value2];
  const target = action.targetIdx == null ? null : state.hand[action.targetIdx];
  let handSize = state.hand.length;
  let draws = 0;
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i];
    const value = Number(values[i] || 0);
    let increment = 0;
    if (key === 'draw') increment = value;
    else if (key === 'drawUntil') increment = Math.max(0, value - handSize);
    else if (key === 'trade') increment = target ? 1 + (target.n >= 8 ? 1 : 0) : 0;
    else if (key === 'discardTarget') handSize = Math.max(0, handSize - 1);
    else if (key === 'reflow') { increment = handSize; handSize = 0; }
    else if (key === 'flip') { increment = target ? 1 : 0; handSize = Math.max(0, handSize - 1); }
    // Add this effect's actual increment, never the cumulative draw count.
    increment = Math.min(increment, deckCount - draws);
    draws += increment;
    handSize += increment;
  }
  return Math.min(draws, deckCount);
}

function rootActions(node, opts) {
  const out = [];
  for (const mv of S6.expandPlays(node.st)) {
    const cards = node.cards + 1;
    const drawBoundary = knownPlayDrawCount(node.st, mv.act);
    const nextState = { ...mv.st,
      deckCount: Math.max(0, Number(node.st.deckCount || 0) - drawBoundary) };
    out.push({ st: mv.st, act: mv.act, cards,
      drawBoundary, nextState,
      sc: LIVE.progressScore(mv.st, cards) });
  }
  for (const { sid, idx } of skillCandidates(node.st, opts)) {
    const r = LIVE.usePlayerSkill(node.st, sid, idx);
    if (r) {
      const drawBoundary = knownSkillDrawCount(node.st, r.act);
      out.push({ st: r.st, act: r.act, cards: node.cards,
      drawBoundary, nextState: { ...r.st,
        deckCount: Math.max(0, Number(node.st.deckCount || 0) - drawBoundary) },
      sc: LIVE.progressScore(r.st, node.cards) + LIVE.skillBonus(node.st, r.st, sid) });
    }
  }
  for (const idx of LIVE.feTargets(node.st)) {
    const r = S8.invokeFieldEffect(node.st, idx);
    if (r) out.push({ st: r.st, act: r.act, cards: node.cards,
      sc: LIVE.progressScore(r.st, node.cards) + LIVE.skillBonus(node.st, r.st, r.act.id) });
  }
  return out;
}

function stateKey(state) {
  return state.hand.map(CN).sort().join(',') + '|'
    + (state.board.length ? CN(state.board[state.board.length - 1]) : '-') + '|'
    + state.conds.map(c => c.remainCount).join('.') + '|' + state.deck.length + '|'
    + state.mp + '|' + JSON.stringify(state.fe ? state.fe.internalState : {});
}

function chooseFrontier(frontier, rootWidth) {
  const groups = new Map();
  for (const node of frontier) {
    // The initial seed node has no root action. It can remain the whole
    // frontier when the state has no legal play/skill/field-effect action.
    if (!node.root) continue;
    const key = actionKey(node.root);
    const values = groups.get(key) || [];
    values.push(node);
    groups.set(key, values);
  }
  const ranked = [];
  for (const [key, values] of groups) {
    values.sort((a, b) => b.sc - a.sc || b.cards - a.cards);
    const top = values.slice(0, 3);
    const mean = top.reduce((sum, item) => sum + item.sc, 0) / top.length;
    const lower = top.length > 1
      ? Math.min(...top.map(item => item.sc))
      : top[0].sc;
    ranked.push({ key, root: top[0].root, mean, lower, best: top[0].sc, top });
  }
  ranked.sort((a, b) => b.mean - a.mean || b.lower - a.lower || b.best - a.best);
  return { ranked, selected: ranked[0] || null, groups };
}

function searchTurnDrawBoundary(initial, opts = {}) {
  if (initial.questId !== 905 || initial.feId !== 9) throw new Error('V6 is scoped to Quest 905 / FE9');
  if (initial.deck.length) throw new Error('V6 must not receive hidden card identities');
  if (!Number.isInteger(initial.deckCount) || initial.deckCount < 0) throw new Error('public deckCount is required');
  const deadline = Date.now() + (opts.ms || 900);
  const beam = opts.beam || 32;
  const maxDepth = opts.maxDepth || 60;
  const total = initial.conds.length;
  initial._total0 = total;
  let frontier = [{ st: initial, path: [], cards: 0, sc: -1e18, root: null }];
  let best = frontier[0];
  const byRoot = new Map();
  const drawLeaves = [];
  let expanded = 0;
  let boundaries = 0;
  let expandedBoundaryNodes = 0;
  for (let depth = 0; depth < maxDepth; depth++) {
    if (Date.now() > deadline) break;
    const next = [];
    for (const parent of frontier) {
      if (parent.drawBoundary > 0) {
        expandedBoundaryNodes++;
        throw new Error('attempted to expand a hidden draw boundary');
      }
      const moves = rootActions(parent, opts);
      expanded++;
      for (const mv of moves) {
        const root = parent.root || mv.act;
        const node = { ...mv, st: mv.nextState || mv.st, root, path: parent.path.concat([mv.act]) };
        // Default zero preserves the frozen V6 algorithm. V7 explicitly opts
        // in to the existing skillBonus hand-count weight at terminal draws.
        node.sc += (opts.publicDrawCredit || 0) * (node.drawBoundary || 0);
        const sc = node.sc;
        if (node.drawBoundary > 0) { drawLeaves.push(node); boundaries++; }
        else next.push(node);
        const old = byRoot.get(actionKey(root));
        if (!old || sc > old.sc) byRoot.set(actionKey(root), node);
        if (sc > best.sc) best = node;
        if (mv.st.conds.length === 0) return { ...node, solved: true, expanded,
          boundaries, expandedBoundaryNodes, frontier: byRoot };
      }
    }
    if (!next.length) break;
    const groups = chooseFrontier(next, beam);
    const selected = groups.ranked.slice(0, beam);
    const keep = [];
    // V5's beam/root allocation and score are deliberately unchanged.
    for (const group of selected) keep.push(group.top[0]);
    const used = new Set(keep.map(item => stateKey(item.st)));
    next.sort((a, b) => b.sc - a.sc || b.cards - a.cards);
    for (const item of next) {
      if (keep.length >= beam) break;
      const key = stateKey(item.st);
      if (used.has(key)) continue;
      used.add(key);
      keep.push(item);
    }
    frontier = keep;
  }
  // Draw nodes are terminal information boundaries. Their count is known from
  // visible rules, while the card identities stay hidden until the game deals
  // them and the next search starts from the observed hand.
  const summary = chooseFrontier(frontier.concat(drawLeaves), beam);
  const selected = summary.selected;
  if (selected) return { ...selected.top[0], sc: selected.mean, expanded,
    boundaries, expandedBoundaryNodes, frontier: byRoot,
    frontierSummary: summary.ranked.map(x => ({ key: x.key, mean: x.mean, lower: x.lower, best: x.best })) };
  return { ...best, expanded, boundaries, expandedBoundaryNodes, frontier: byRoot };
}

module.exports = { searchTurnDrawBoundary, actionKey, knownPlayDrawCount, knownSkillDrawCount,
  skillCandidates };
