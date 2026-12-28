'use strict';
const B = require('./solver6_base');
const S6 = require('./solver6');
// Keep historical per-process experiment switches out of the normal runner.
delete process.env.QS_905_SAMPLED;
delete process.env.QS_NO_PEEK;
const pilot = require('./autopilot_core');
const {X} = B;

function randomStream(seed) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state,1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

// Run synchronously. The game and policy never consume the same random stream.
function usingRandom(random, fn) {
  const prior = Math.random;
  try { Math.random = random; return fn(); }
  finally { Math.random = prior; }
}

function poker(view, charge) {
  if (view.phase === 'preflop') return {kind:'call'};
  const fp = new X.FantasyPoker();
  const model = S6.buildState(pilot.snapToState(view));
  const stack = new X.Stack();
  const board = model.board;
  const hand = model.p.hand.cards;
  // Compare only legal continuations of the visible hand. Replan after the first card.
  let best;
  const used = new Set();
  function visit(first, depth) {
    charge();
    if (first != null) {
      const score = fp.evaluateCards(board.asPokerCardExpressions());
      const verdict = best ? fp.judge(score,best.score) : 'win';
      if (verdict === 'win' || (verdict === 'draw' && depth > best.depth)) best = {score,first,depth};
    }
    if (depth === 5) return;
    for (const [i,c] of hand.entries()) {
      if (used.has(i) || !stack.isValid(model.state2,board,c)) continue;
      used.add(i);
      board.cards.push(c);
      visit(first ?? i,depth+1);
      board.cards.pop();
      used.delete(i);
    }
  }
  visit(null,0);
  if (!best) return {kind:'endTurn'};
  const {n,s,sq} = view.playerHand[best.first];
  return {kind:'play',idx:best.first,n,s,sq};
}

function decide(view, remaining=30000) {
  if (view.blocked || view.gameResult || !['preflop','player_select'].includes(view.phase)) {
    throw Error('请等待玩家可操作阶段。');
  }
  if ('deck' in view || 'enemyHand' in view || 'rng' in view || 'seed' in view) throw Error('只接受公开观察。');
  const started = performance.now();
  const expand = S6.expandPlays;
  let expanded = 0, limit = false;
  const charge = () => {
    if (expanded >= remaining) { limit=true; throw Error('EXPANSION_LIMIT'); }
    expanded++;
  };
  S6.expandPlays = st => { charge(); return expand(st); };
  try {
    pilot.resetPlan();
    const command = usingRandom(randomStream(1), () => view.feId===51 ? poker(view,charge) : pilot.next(view));
    if (limit) return {expanded,limit};
    if (command.err) throw Error(command.err);
    return {command, expanded, ms:performance.now()-started};
  } catch (error) {
    if (limit) return {expanded,limit};
    throw error;
  } finally { S6.expandPlays = expand; pilot.resetPlan(); }
}
module.exports = {randomStream,usingRandom,decide};
