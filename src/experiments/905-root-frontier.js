// Budget-neutral root-frontier selector. It runs the same beam search budget
// as the frozen turn search, but keeps a small frontier summary per first move
// so one deep outlier cannot replace a stronger opening prefix.
const B = require('../solver6_base.js');
const S6 = require('../solver6.js');
const S8 = require('../solver8.js');
const LIVE = require('../solver_live.js');
const { CN } = B;

function actionKey(action) {
  if (!action) return null;
  return [action.type || '', action.id || '', action.key || '', action.targetIdx ?? ''].join('|');
}

function skillCandidates(st) { return LIVE.skillCandidates(st); }

function rootActions(node) {
  const out = [];
  for (const mv of S6.expandPlays(node.st)) {
    const cards = node.cards + 1;
    out.push({ st: mv.st, act: mv.act, cards, sc: LIVE.progressScore(mv.st, cards) });
  }
  for (const { sid, idx } of skillCandidates(node.st)) {
    const r = LIVE.usePlayerSkill(node.st, sid, idx);
    if (r) out.push({ st: r.st, act: r.act, cards: node.cards,
      sc: LIVE.progressScore(r.st, node.cards) + LIVE.skillBonus(node.st, r.st, sid) });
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

function searchTurnFrontier(initial, opts = {}) {
  const deadline = Date.now() + (opts.ms || 900);
  const beam = opts.beam || 32;
  const maxDepth = opts.maxDepth || 60;
  const total = initial.conds.length;
  initial._total0 = total;
  let frontier = [{ st: initial, path: [], cards: 0, sc: -1e18, root: null }];
  let best = frontier[0];
  const byRoot = new Map();
  let expanded = 0;
  for (let depth = 0; depth < maxDepth; depth++) {
    if (Date.now() > deadline) break;
    const next = [];
    for (const parent of frontier) {
      const moves = rootActions(parent);
      expanded++;
      for (const mv of moves) {
        const root = parent.root || mv.act;
        const node = { ...mv, root, path: parent.path.concat([mv.act]) };
        const sc = node.sc;
        next.push(node);
        const old = byRoot.get(actionKey(root));
        if (!old || sc > old.sc) byRoot.set(actionKey(root), node);
        if (sc > best.sc) best = node;
        if (mv.st.conds.length === 0) return { ...node, solved: true, expanded, frontier: byRoot };
      }
    }
    if (!next.length) break;
    const groups = chooseFrontier(next, beam);
    const selected = groups.ranked.slice(0, beam);
    const keep = [];
    // One representative per root is retained before filling the remaining
    // beam slots by global score. This is the only selection change.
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
  const summary = chooseFrontier(frontier, beam);
  const selected = summary.selected;
  if (selected) return { ...selected.top[0], sc: selected.mean, expanded, frontier: byRoot, frontierSummary: summary.ranked.map(x => ({ key: x.key, mean: x.mean, lower: x.lower, best: x.best })) };
  return { ...best, expanded, frontier: byRoot };
}

module.exports = { searchTurnFrontier, actionKey };
