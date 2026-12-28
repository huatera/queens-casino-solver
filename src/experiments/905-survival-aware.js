// V19: bounded observable AND/OR search scores objective progress only when
// the player survives the actual turn-end retaliation. Chance outcomes use
// public unordered counts; actual and hypothetical solver decks stay empty.
// Partial trees carry lower/upper utility bounds; the frozen action wins ties.
const assert = require('node:assert/strict');
const B = require('../solver6_base.js');
const S6 = require('../solver6.js');
const AP = require('../autopilot_core.js');
const COUNTS = require('./905-draw-efficiency.js');
const DRAW = require('./905-draw-boundary.js');
const STALLED = require('./905-stalled-hand-draw.js');
const SUPPORTED = new Set([111,122,123,124]);
const EPS = 1e-12;
const LIMIT = 128;

function visibleState(snap) {
  const st = AP.snapToState(snap);
  st.deckCount = snap.deckCount;
  return st;
}

// Execute only the deterministic, publicly known part of an action. FE9's
// stance/buffs and these four draw skills do not depend on drawn identities.
// Pending cards are subsequently revealed by a chance node as one batch.
function transition(st, action, preparedPlay = null) {
  assert.deepEqual(st.deck, [], 'goal model must not receive hidden cards');
  let next;
  let drawn;
  if (action.type === 'play') {
    const idx = st.hand.findIndex(card => B.CN(card) === action.key);
    const result = preparedPlay || S6.playCard(st, idx);
    if (!result) return null;
    drawn = DRAW.knownPlayDrawCount(st, action);
    next = result.st;
  } else if (action.type === 'skill' && SUPPORTED.has(action.id)) {
    const R = S6.buildState(st);
    const target = action.targetIdx == null ? null : R.p.hand.cards[action.targetIdx];
    if (B.skillNeedsTarget(action.id) && !target) return null;
    const facade = new B.X.SkillFacade();
    if (!facade.canInvoke(R.state2, R.p, action.id, target?.id)) return null;
    drawn = DRAW.knownSkillDrawCount(st, action);
    if (!drawn) return null;
    facade.invoke(R.state2, R.p, action.id, target?.id);
    const pb = B.buffSnap(R.p.buffState);
    const eb = B.buffSnap(R.e.buffState);
    next = { ...st, hand:R.p.hand.cards.map(B.conv), discard:R.discard.cards.map(B.conv),
      mp:R.p.specialPoint, used:{ ...R.p.usedSkillCountMap }, playerBuffs:pb.map,
      playerBuffRest:pb.rest, enemyBuffs:eb.map, enemyBuffRest:eb.rest,
      hp:R.p.breakConditions[0]?.remainCount ?? st.hp };
  } else return null;
  assert.deepEqual(next.deck, []);
  return { st:{ ...next, deckCount:st.deckCount-drawn }, pending:drawn };
}

// Mirrors Member.estimatedAtk() and PhaseEnemySelect.nextPhase() in judge.js.
// Completing any combo objective stuns the enemy for this retaliation; a final
// objective completion ends the game before retaliation is checked.
function enemyDamageAtEnd(st) {
  const enemy = st.enemyBuffs || {};
  const player = st.playerBuffs || {};
  const base = Math.max((st.enemyAtk || 0) + (enemy.attack || 0) + (enemy.heatup || 0)
    - (player.reduceDamage || 0), 0);
  const attackRate = Math.max(0, ((enemy.attackDamageRate || 0) + 100) / 100);
  const receiveRate = Math.max(0, ((player.receiveDamageRate || 0) + 100) / 100);
  return Math.floor(base * attackRate * receiveRate);
}

// A bounded, observable utility for this turn: one completed objective counts
// as 1/initialObjectives, partial combo as boardCount/20 of the next objective,
// and both earn credit only if the engine leaves the player alive. An actual
// full win is 1. This is progress value, not a claim of full-game win chance.
function endTurnOutcome(st, totalObjectives) {
  assert.ok(Number.isInteger(totalObjectives) && totalObjectives > 0);
  assert.ok(Number.isFinite(st.hp), 'survival scoring requires public player HP');
  const completed = totalObjectives - st.conds.length;
  const won = st.conds.length === 0;
  const stunned = completed > 0;
  const damage = won || stunned ? 0 : enemyDamageAtEnd(st);
  const hpAfter = st.hp - damage;
  const survives = won || hpAfter > 0;
  const combo = st.board.length % 20;
  const objectiveProgress = Math.min(totalObjectives, completed + combo / 20);
  const value = won ? 1 : survives ? objectiveProgress / totalObjectives : 0;
  return { value, won, survives, damage, hpAfter, completed,
    objectivesRemaining:st.conds.length, combo, objectiveProgress };
}

function orderedSkills(st) {
  const out = [];
  for (const id of [...new Set(st.skillIds || [])].sort((a,b)=>a-b)) {
    const skill = B.md.get('skills',id);
    if (!SUPPORTED.has(id) || !skill || (st.used?.[id] || 0) >= skill.limit_count
      || st.mp < skill.cost || (id === 122 && (st.board.length>2 || st.hand.length>=5))
      || !st.deckCount) continue;
    const targets = B.skillNeedsTarget(id) ? st.hand.map((_,idx)=>idx) : [null];
    const seen = new Set();
    for (const targetIdx of targets) {
      const key = targetIdx == null ? '-' : B.CN(st.hand[targetIdx]);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ type:'skill',id,targetIdx,key:`[${id}]` });
    }
  }
  return out;
}

function actionKey(action) {
  if(!action) return null;
  return [action.type,action.id || '',action.key || '',action.targetIdx ?? ''].join('|');
}

function search(initial, histogram, opts = {}) {
  const limit = opts.limit ?? LIMIT;
  assert.ok(Number.isInteger(limit) && limit>=0);
  assert.equal(histogram.reduce((sum,c)=>sum+c.count,0),initial.deckCount);
  const total0 = initial.conds.length;
  const remainingSkills = (initial.skillIds || []).reduce((sum,id)=>sum + Math.max(0,
    (B.md.get('skills',id)?.limit_count || 0)-(initial.used?.[id] || 0)),0);
  // One additional objective is reached within this many plays plus uses.
  const horizon = 20 - (initial.board.length % 20) + remainingSkills;
  const metrics = { charged:0,decisionNodes:0,chanceNodes:0,skillChecks:0,
    chanceOutcomes:0,terminalEvaluations:0,localLimit:false,horizon,memoHits:0,uniqueStates:0 };
  const memo = opts.memoize ? new Map() : null;
  const sharedNodes = new WeakSet();
  const stateKey = (st,counts,pending,depth,kind) => JSON.stringify({kind,pending,depth,
    counts:counts.map(c=>[c.n,c.s,c.count]),
    hand:st.hand.map(c=>[c.n,c.s,!!c.o?.square,!!c.o?.ember,!!c.o?.curse,!!c.o?.purify,c.mana||0])
      .sort((a,b)=>a[0]-b[0]||a[1].localeCompare(b[1])||JSON.stringify(a).localeCompare(JSON.stringify(b))),
    boardCount:st.board.length,last:st.board.length?B.CN(st.board[st.board.length-1]):null,
    conds:st.conds.map(c=>[c.type,c.maxCount,c.remainCount,c.param1]),mp:st.mp,
    used:st.used||{},skillIds:(st.skillIds||[]).slice().sort((a,b)=>a-b),
    playerBuffs:st.playerBuffs||{},playerBuffRest:st.playerBuffRest||{},
    enemyBuffs:st.enemyBuffs||{},enemyBuffRest:st.enemyBuffRest||{},
    hp:st.hp,hpMax:st.hpMax,enemyAtk:st.enemyAtk,sendCount:st.sendCount,
    fe:st.fe?{feId:st.fe.feId,skillId:st.fe.skillId,usedCount:st.fe.usedCount,
      internalState:st.fe.internalState}:null});
  const STOP = new Error('local goal-tree work limit');
  function charge(st) {
    if (metrics.charged>=limit) { metrics.localLimit=true;throw STOP; }
    const plays = S6.expandPlays(st);
    metrics.charged++;
    return plays;
  }
  function node(st,counts,pending,depth) {
    const goal = st.conds.length<total0;
    if (goal || depth<=0) {
      const outcome = endTurnOutcome(st,total0);
      metrics.terminalEvaluations++;
      return { kind:'terminal',lower:outcome.value,upper:outcome.value,outcome };
    }
    const kind = pending?'chance':'decision';
    if(memo) {
      const key = stateKey(st,counts,pending,depth,kind);
      const prior = memo.get(key);
      if(prior) { metrics.memoHits++;return prior; }
      const created = { kind,st,counts,pending,depth,
        lower:0,upper:1,children:null,memoKey:key };
      memo.set(key,created);sharedNodes.add(created);metrics.uniqueStates++;
      return created;
    }
    metrics.uniqueStates++;
    return { kind,st,counts,pending,depth,
      lower:0,upper:1,children:null };
  }
  function edge(st,counts,action,depth,prepared) {
    const result = transition(st,action,prepared);
    return result ? { action,child:node(result.st,counts,result.pending,depth-1),
      priority:result.pending*100 + (result.st.playerBuffs?.kuppuku || 0)*10
        + result.st.hand.length } : null;
  }
  function expand(current) {
    if (current.kind==='chance') {
      const total = current.counts.reduce((sum,c)=>sum+c.count,0);
      assert.ok(total>=current.pending && current.pending>0);
      const children = [];
      for(let i=0;i<current.counts.length;i++) {
        const card = current.counts[i];
        if(!card.count) continue;
        charge(current.st);
        const counts = current.counts.map(c=>({ ...c }));
        counts[i].count--;
        const st = { ...current.st,hand:current.st.hand.concat([{ n:card.n,s:card.s,o:{},mana:0 }]) };
        children.push({ probability:card.count/total,card:{ n:card.n,s:card.s },
          child:node(st,counts,current.pending-1,current.depth) });
      }
      // No player decision can intervene between cards of the same draw.
      children.sort((a,b)=>b.probability-a.probability || a.card.n-b.card.n
        || a.card.s.localeCompare(b.card.s));
      current.children = children;
      metrics.chanceNodes++;
      metrics.chanceOutcomes += children.length;
    } else {
      if(current===root && opts.rootActions) {
        const children=[];
        for(const action of opts.rootActions) {
          const child=edge(current.st,current.counts,action,current.depth);
          if(child) children.push(child);
        }
        children.sort((a,b)=>b.priority-a.priority || actionKey(a.action).localeCompare(actionKey(b.action)));
        current.children=children;
        metrics.decisionNodes++;
        if (!children.length) finish(current);
        return;
      }
      const plays = charge(current.st);
      const children = [];
      for (const play of plays) children.push(edge(current.st,current.counts,play.act,current.depth,play));
      for (const action of orderedSkills(current.st)) {
        charge(current.st);
        metrics.skillChecks++;
        const child = edge(current.st,current.counts,action,current.depth);
        if (child) children.push(child);
      }
      children.sort((a,b)=>b.priority-a.priority || actionKey(a.action).localeCompare(actionKey(b.action)));
      // Only commit a complete action enumeration. A limit halfway through
      // legality checks must leave this OR node's upper bound at one.
      current.children = children;
      metrics.decisionNodes++;
      if (!children.length) finish(current);
    }
  }
  function finish(current) {
    const outcome = endTurnOutcome(current.st,total0);
    current.kind='terminal';current.children=null;current.outcome=outcome;
    current.lower=outcome.value;current.upper=outcome.value;
    metrics.terminalEvaluations++;
  }
  function refresh(current) {
    if(current.kind==='terminal') return;
    if (!current.children) return;
    for(const item of current.children) refresh(item.child);
    if(current.kind==='chance') {
      const lower = current.children.reduce((sum,c)=>sum+c.probability*c.child.lower,0);
      const upper = current.children.reduce((sum,c)=>sum+c.probability*c.child.upper,0);
      // Widen for floating arithmetic; exact 0/1 child unanimity stays exact.
      current.lower = current.children.every(c=>c.child.lower===1) ? 1 : Math.max(0,lower-EPS);
      current.upper = current.children.every(c=>c.child.upper===0) ? 0 : Math.min(1,upper+EPS);
    } else {
      current.lower = Math.max(0,...current.children.map(c=>c.child.lower));
      current.upper = Math.max(0,...current.children.map(c=>c.child.upper));
    }
  }
  function refine(current,visited = new Set()) {
    if(current.upper-current.lower<=EPS) return false;
    if(visited.has(current)) return false;
    visited.add(current);
    if(!current.children) { expand(current);return true; }
    const choices = current.children.filter(c=>c.child.upper-c.child.lower>EPS);
    if(current.kind==='chance') choices.sort((a,b)=>
      b.probability*(b.child.upper-b.child.lower)-a.probability*(a.child.upper-a.child.lower));
    else choices.sort((a,b)=>b.child.upper-a.child.upper || b.priority-a.priority);
    return choices.length ? refine(choices[0].child,visited) : false;
  }
  const root = node(initial,histogram,0,horizon);
  try {
    expand(root);
    let active = true;
    while(active && metrics.charged<limit) {
      active = false;
      // Give every first action one refinement in the same round; root
      // ranking uses backed-up probabilities, never descendant priorities.
      const visited = new Set();
      for(const item of root.children) {
        if(refine(item.child,visited)) active = true;
        refresh(root);
      }
    }
  } catch(error) { if(error!==STOP) throw error; }
  refresh(root);
  const arms = (root.children || []).map(item=>({ action:item.action,
    lower:item.child.lower,upper:item.child.upper,
    complete:item.child.upper-item.child.lower<=EPS }));
  arms.sort((a,b)=>b.lower-a.lower || a.upper-b.upper
    || (B.md.get('skills',a.action.id)?.cost || 0)-(B.md.get('skills',b.action.id)?.cost || 0)
    || actionKey(a.action).localeCompare(actionKey(b.action)));
  return { arms,metrics,lower:root.lower,upper:root.upper };
}

function choose(snap,fallback,opts = {}) {
  const unchanged = reason=>({ command:fallback,reason,evaluated:0,candidates:[] });
  if(!snap || snap.questId!==905 || snap.feId!==9 || snap.phase!=='player_select'
    || !snap.conds.length) return unchanged('outside-goal-root');
  assert.deepEqual(snap.deck,[],'V15 must not receive hidden card identities');
  if(snap.conds.some(c=>c.type!=='combo_every_times' || c.param1!==20 || c.remain!==1)) {
    return unchanged('outside-combo20-objectives');
  }
  if(!Number.isFinite(snap.hpRemain)) return unchanged('public-hp-required');
  if(fallback?.kind!=='endTurn') return unchanged('frozen-action-has-priority');
  const counts = COUNTS.publicCounts(snap);
  // V11 remains the fallback when the belief model cannot be reconciled.
  if(!counts || !snap.deckCount) return STALLED.choose(snap,fallback);
  const st = visibleState(snap);
  const direct = STALLED.choose(snap,fallback,{precheckedNoLegalPlay:!!opts.precheckedNoLegalPlay});
  if(direct.reason==='visible-play-still-legal') return direct;
  const incumbentCommand = direct.selected ? direct.command : fallback;
  if(incumbentCommand.kind==='endTurn' && !orderedSkills(st).length) return direct;
  const result = search(st,counts,{...opts,
    ...(opts.precheckedNoLegalPlay ? { rootActions:direct.candidates.map(candidate=>({
      type:'skill',id:candidate.id,targetIdx:candidate.targetIdx,key:`[${candidate.id}]`})) } : {}),
    memoize:opts.memoize || process.env.QS_905_GOAL_MEMOIZE==='1'});
  const charged = direct.evaluated + result.metrics.charged;
  const incumbent = incumbentCommand.kind==='endTurn' ? null :
    result.arms.find(arm => actionKey(arm.action) === [incumbentCommand.kind,
      incumbentCommand.id || '',incumbentCommand.key || '',incumbentCommand.target?.idx ?? ''].join('|'));
  // The incumbent's unresolved upper bound is protected. A new root must
  // prove a strictly larger lower bound before it can replace that action.
  const incumbentBounds = incumbent ? { lower:incumbent.lower,upper:incumbent.upper } :
    incumbentCommand.kind==='endTurn' ? { lower:0,upper:0 } : { lower:0,upper:1 };
  const selected = result.arms.find(arm=>arm.action.type==='skill'
    && actionKey(arm.action)!==actionKey(incumbent?.action)
    && arm.lower>incumbentBounds.upper+EPS);
  const summary = { objective:'survival-weighted combo20 progress this turn; actual full win=1',
    incumbent:incumbentBounds,
    charged:result.metrics.charged,decisionNodes:result.metrics.decisionNodes,
    chanceNodes:result.metrics.chanceNodes,skillChecks:result.metrics.skillChecks,
    chanceOutcomes:result.metrics.chanceOutcomes,terminalEvaluations:result.metrics.terminalEvaluations,
    memoHits:result.metrics.memoHits,
    uniqueStates:result.metrics.uniqueStates,localLimit:result.metrics.localLimit,
    horizon:result.metrics.horizon,arms:result.arms.map(arm=>({ ...arm })) };
  if(!selected) return { ...direct,reason:'safe-progress-not-proven',
    evaluated:charged,candidates:result.arms,goalSearch:summary };
  const action = selected.action;
  const card = action.targetIdx==null ? null : snap.playerHand[action.targetIdx];
  const target = card ? { n:card.n,s:card.s,sq:!!card.sq,idx:action.targetIdx } : null;
  AP.resetPlan();
  const chosen = { id:action.id,targetIdx:action.targetIdx,
    drawn:DRAW.knownSkillDrawCount(st,action),lower:selected.lower,upper:selected.upper };
  return { command:{ kind:'skill',id:action.id,key:action.key,target,
    note:'905 survival-weighted progress lower bound beats incumbent upper bound' },
  reason:'proven-safe-progress-gain',evaluated:charged,
  selected:chosen,candidates:result.arms,goalSearch:summary };
}

module.exports = { choose,search,transition,visibleState,orderedSkills,
  enemyDamageAtEnd,endTurnOutcome,LIMIT,EPS };
