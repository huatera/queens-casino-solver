// V20: spend draw actions only when their exact public-multiset probability
// of enabling one safe legal play beats the frozen stalled-hand choice.
const assert = require('node:assert/strict');
const B = require('../solver6_base.js');
const S6 = require('../solver6.js');
const AP = require('../autopilot_core.js');
const COUNTS = require('./905-draw-efficiency.js');
const STALLED = require('./905-stalled-hand-draw.js');
const MODEL = require('./905-survival-aware.js');

function binomial(n,k) {
  if(k<0 || k>n) return 0n;
  k=Math.min(k,n-k);
  let value=1n;
  for(let i=1;i<=k;i++) value=value*BigInt(n-k+i)/BigInt(i);
  return value;
}

function rescueProbability(total,rescueTypes,drawn) {
  assert.ok(Number.isInteger(total) && total>0);
  assert.ok(Number.isInteger(rescueTypes) && rescueTypes>=0 && rescueTypes<=total);
  assert.ok(Number.isInteger(drawn) && drawn>0 && drawn<=total);
  const denominator=binomial(total,drawn);
  const numerator=denominator-binomial(total-rescueTypes,drawn);
  return { numerator,denominator,probability:Number(numerator)/Number(denominator) };
}

function actionKey(candidate) {
  return `${candidate.id}|${candidate.targetIdx ?? ''}`;
}

function choose(snap,fallback,opts={}) {
  let evaluated=0;
  const unchanged=(reason,extra={})=>({ ...extra,command:fallback,reason,evaluated,
    candidates:extra.candidates || [] });
  const preserve=(direct,reason,extra={})=>({ ...direct,...extra,reason,evaluated });
  if(!snap || snap.questId!==905 || snap.feId!==9 || snap.phase!=='player_select'
    || fallback?.kind!=='endTurn' || !snap.conds.length) return unchanged('outside-rescue-root');
  assert.deepEqual(snap.deck,[],'V20 must not receive hidden card identities');
  if(!Number.isFinite(snap.hpRemain)) return unchanged('public-hp-required');
  const direct=STALLED.choose(snap,fallback,{precheckedNoLegalPlay:!!opts.precheckedNoLegalPlay});
  evaluated+=direct.evaluated;
  if(direct.reason==='visible-play-still-legal') return { ...direct,evaluated };
  if(!direct.selected || !direct.candidates.length) return { ...direct,evaluated };
  const st=MODEL.visibleState(snap);
  const baseline=MODEL.endTurnOutcome(st,st.conds.length);
  if(baseline.survives) return preserve(direct,'turn-end-not-lethal',{baseline});
  const counts=COUNTS.publicCounts(snap);
  if(!counts || !snap.deckCount) return preserve(direct,'unreconciled-public-belief-keeps-v11',{baseline});
  const typeCount=counts.length;
  const remaining=Number.isFinite(opts.remainingBudget)
    ? Math.max(0,opts.remainingBudget-direct.evaluated) : Infinity;
  const required=typeCount*direct.candidates.length;
  if(remaining<required) return preserve(direct,'shared-budget-reserve-keeps-v11',
    {baseline,requiredChecks:required,remainingChecks:remaining});

  const results=[];
  for(const candidate of direct.candidates) {
    const action={type:'skill',id:candidate.id,targetIdx:candidate.targetIdx,key:`[${candidate.id}]`};
    const transition=MODEL.transition(st,action);
    if(!transition || transition.pending!==candidate.drawn) continue;
    let rescueTypes=0;
    const reduceAtkPerPlay=B.md.get('quests',905).reduce_atk_per_combo;
    for(const entry of counts) {
      const card={n:entry.n,s:entry.s,o:{},mana:0};
      const branch={...transition.st,deck:[],
        hand:transition.st.hand.concat([card])};
      const moves=S6.expandPlays(branch);
      evaluated++;
      if(moves.some(move=>MODEL.endTurnOutcome({ ...move.st,
        enemyAtk:move.st.enemyAtk-reduceAtkPerPlay },st.conds.length).survives)) {
        rescueTypes+=entry.count;
      }
    }
    const probability=rescueProbability(snap.deckCount,rescueTypes,candidate.drawn);
    results.push({ ...candidate,rescueTypes,typeChecks:typeCount,
      numerator:probability.numerator.toString(),denominator:probability.denominator.toString(),
      probability:probability.probability,_numerator:probability.numerator,
      _denominator:probability.denominator });
  }
  const compare=(a,b)=>{
    const left=a._numerator*b._denominator;
    const right=b._numerator*a._denominator;
    return left>right?1:left<right?-1:0;
  };
  results.sort((a,b)=>compare(b,a)
    || direct.candidates.indexOf(a)-direct.candidates.indexOf(b));
  const incumbent=results.find(candidate=>actionKey(candidate)===actionKey(direct.selected));
  const best=results[0];
  const printable=results.map(({_numerator,_denominator,...candidate})=>candidate);
  if(!best || !incumbent || compare(best,incumbent)<=0) {
    return preserve(direct,'survival-rescue-not-improved',{baseline,candidates:printable});
  }
  const card=best.targetIdx==null?null:snap.playerHand[best.targetIdx];
  const target=card?{n:card.n,s:card.s,sq:!!card.sq,idx:best.targetIdx}:null;
  AP.resetPlan();
  const { _numerator,_denominator,...selected }=best;
  return { command:{kind:'skill',id:best.id,key:`[${best.id}]`,target,
      note:'905 exact public probability of one-play lethal rescue'},
    reason:'proven-lethal-rescue-probability-gain',evaluated,selected,baseline,
    incumbent:{id:incumbent.id,targetIdx:incumbent.targetIdx,
      numerator:incumbent.numerator,denominator:incumbent.denominator,
      probability:incumbent.probability},candidates:printable };
}

module.exports={choose,binomial,rescueProbability};
