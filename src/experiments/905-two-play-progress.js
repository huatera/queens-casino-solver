// V22: exact public-draw outcome search through at most two visible plays.
const assert=require('node:assert/strict');
const B=require('../solver6_base.js');
const S6=require('../solver6.js');
const MODEL=require('./905-survival-aware.js');
const STALLED=require('./905-stalled-hand-draw.js');
const COUNTS=require('./905-draw-efficiency.js');
const DRAW=require('./905-draw-boundary.js');

function chooseCounts(histogram,drawn) {
  const outcomes=[];
  function visit(index,left,picks,weight) {
    if(index===histogram.length) {
      if(left===0) outcomes.push({picks:picks.slice(),weight});
      return;
    }
    const entry=histogram[index];
    const max=Math.min(entry.count,left);
    for(let take=0;take<=max;take++) {
      picks[index]=take;
      visit(index+1,left-take,picks,weight*MODEL_COMBINATORIAL(entry.count,take));
    }
    picks[index]=0;
  }
  visit(0,drawn,new Array(histogram.length).fill(0),1n);
  return outcomes;
}

function countOutcomes(histogram,drawn) {
  let total=0;
  function visit(index,left) {
    if(index===histogram.length) {if(left===0)total++;return;}
    for(let take=0;take<=Math.min(histogram[index].count,left);take++) visit(index+1,left-take);
  }
  visit(0,drawn);
  return total;
}

function compareRatio(a,b) {
  const left=a.numerator*b.denominator;
  const right=b.numerator*a.denominator;
  return left>right?1:left<right?-1:0;
}

function choose(snap,fallback,opts={}) {
  let evaluated=0;
  const preserve=(direct,reason,extra={})=>({ ...direct,...extra,reason,evaluated });
  if(!snap || snap.questId!==905 || snap.feId!==9 || snap.phase!=='player_select'
    || fallback?.kind!=='endTurn' || !snap.conds.length) {
    return {command:fallback,reason:'outside-two-play-root',evaluated,candidates:[]};
  }
  assert.deepEqual(snap.deck,[],'V22 must not receive hidden card identities');
  const direct=STALLED.choose(snap,fallback,{precheckedNoLegalPlay:!!opts.precheckedNoLegalPlay});
  evaluated+=direct.evaluated;
  if(!direct.selected || !direct.candidates.length) return {...direct,evaluated};
  const histogram=COUNTS.publicCounts(snap);
  if(!histogram || !snap.deckCount) return preserve(direct,'unreconciled-public-belief-keeps-v11');
  const root=MODEL.visibleState(snap);
  const baseline=MODEL.endTurnOutcome(root,root.conds.length).value;
  const remaining=Number.isFinite(opts.remainingBudget)
    ? Math.max(0,opts.remainingBudget-direct.evaluated):Infinity;
  const work=[];
  let requiredTotal=0;
  for(const action of direct.candidates) {
    const transition=MODEL.transition(root,{type:'skill',id:action.id,
      targetIdx:action.targetIdx,key:`[${action.id}]`});
    if(!transition || transition.pending!==action.drawn || transition.pending>histogram.reduce((s,c)=>s+c.count,0)) continue;
    const outcomeCount=countOutcomes(histogram,transition.pending);
    const uniqueHand=new Set(transition.st.hand.map(B.CN)).size;
    const maxFirstPlays=uniqueHand+transition.pending;
    const required=outcomeCount*(2+maxFirstPlays);
    requiredTotal+=required;
    const denominator=MODEL_COMBINATORIAL(root.deckCount,transition.pending);
    work.push({action,transition,denominator,outcomeCount,requiredChecks:required});
  }
  if(!work.length) return preserve(direct,'no-complete-draw-outcome-tree',{baseline});
  const reserve=Number.isFinite(opts.reserveBudget)?Math.max(0,opts.reserveBudget):400;
  if(remaining<requiredTotal+reserve) return preserve(direct,'two-play-complete-tree-does-not-fit-budget',
    {baseline,requiredChecks:requiredTotal,remainingChecks:remaining,reservedBaselineChecks:reserve,
      candidateWork:work.map(item=>({id:item.action.id,targetIdx:item.action.targetIdx,
        outcomeCount:item.outcomeCount,requiredChecks:item.requiredChecks}))});

  const scored=[];
  const utilityScale=root.conds.length*20;
  const reduceAtk=require('../solver6_base.js').md.get('quests',905).reduce_atk_per_combo;
  for(const item of work) {
    const outcomes=chooseCounts(histogram,item.transition.pending);
    assert.equal(outcomes.length,item.outcomeCount,'public draw outcome count changed');
    let numerator=0n;
    for(const outcome of outcomes) {
      S6.expandPlays({...item.transition.st,deck:[],hand:[]});evaluated++;
      const hand=item.transition.st.hand.concat(outcome.picks.flatMap((count,index)=>
        Array.from({length:count},()=>({n:histogram[index].n,s:histogram[index].s,o:{},mana:0}))));
      const state={...item.transition.st,deck:[],hand};
      const first=S6.expandPlays(state);evaluated++;
      let value=utilityUnits(MODEL.endTurnOutcome(state,root.conds.length));
      for(const play1 of first) {
        if(DRAW.knownPlayDrawCount(state,play1.act)>0) continue;
        const after1={...play1.st,enemyAtk:play1.st.enemyAtk-reduceAtk};
        const outcome1=MODEL.endTurnOutcome(after1,root.conds.length);
        value=Math.max(value,utilityUnits(outcome1));
        if(outcome1.won || after1.conds.length===0) continue;
        const second=S6.expandPlays(after1);evaluated++;
        for(const play2 of second) {
          if(DRAW.knownPlayDrawCount(after1,play2.act)>0) continue;
          const after2={...play2.st,enemyAtk:play2.st.enemyAtk-reduceAtk};
          value=Math.max(value,utilityUnits(MODEL.endTurnOutcome(after2,root.conds.length)));
        }
      }
      numerator+=outcome.weight*BigInt(value);
    }
    scored.push({ ...item.action,probabilityNumerator:numerator.toString(),
      probabilityDenominator:(item.denominator*BigInt(utilityScale)).toString(),
      expectedValue:Number(numerator)/Number(item.denominator)/utilityScale,
      outcomeCount:item.outcomeCount,requiredChecks:item.requiredChecks });
  }
  const incumbent=scored.find(item=>item.id===direct.selected.id
    && item.targetIdx===direct.selected.targetIdx);
  scored.sort((a,b)=>{
    const result=compareRatio({numerator:BigInt(a.probabilityNumerator),denominator:BigInt(a.probabilityDenominator)},
      {numerator:BigInt(b.probabilityNumerator),denominator:BigInt(b.probabilityDenominator)});
    return -result || direct.candidates.findIndex(c=>c.id===a.id&&c.targetIdx===a.targetIdx)
      -direct.candidates.findIndex(c=>c.id===b.id&&c.targetIdx===b.targetIdx);
  });
  const best=scored[0];
  if(!incumbent || compareRatio({numerator:BigInt(best.probabilityNumerator),
    denominator:BigInt(best.probabilityDenominator)},{numerator:BigInt(incumbent.probabilityNumerator),
    denominator:BigInt(incumbent.probabilityDenominator)})<=0) {
    return preserve(direct,'two-play-expectation-not-improved',{baseline,candidates:scored});
  }
  const card=best.targetIdx==null?null:snap.playerHand[best.targetIdx];
  return {command:{kind:'skill',id:best.id,key:`[${best.id}]`,
      target:card?{n:card.n,s:card.s,sq:!!card.sq,idx:best.targetIdx}:null,
      note:'905 exact public two-play survival-progress expectation'},
    reason:'proven-two-play-progress-gain',evaluated,selected:best,incumbent,baseline,candidates:scored};
}

function MODEL_COMBINATORIAL(n,k) {
  if(k<0||k>n)return 0n;
  k=Math.min(k,n-k);let value=1n;
  for(let i=1;i<=k;i++) value=value*BigInt(n-k+i)/BigInt(i);
  return value;
}

function utilityUnits(outcome) {
  if(outcome.won) return outcome.objectiveProgress*20;
  if(!outcome.survives) return 0;
  return outcome.completed*20+outcome.combo;
}

module.exports={choose,chooseCounts,MODEL_COMBINATORIAL,utilityUnits};
