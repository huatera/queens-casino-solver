// V14: at the same V11 stalled roots, rank legal draw skills by the exact
// public-belief probability of an immediately legal card per MP. This is a
// one-step reconnection objective, not a claimed whole-game value function.
const assert = require('node:assert/strict');
const B = require('../solver6_base.js');
const S6 = require('../solver6.js');
const AP = require('../autopilot_core.js');
const STALLED = require('./905-stalled-hand-draw.js');
const DRAW_ONLY = new Set([111,122,123,124]);

function publicCounts(snap) {
  if ((snap.playerSkills || snap.skillIds || []).some(id => !DRAW_ONLY.has(id))) return null;
  const counts = new Map();
  for (let n=1;n<=10;n++) for (const s of ['s','h']) counts.set(n+s,2);
  for (const card of [...snap.playerHand,...snap.boardCards,...snap.discard]) {
    if (!Number.isInteger(card.n) || card.n<1 || card.n>10 || !['s','h'].includes(card.s)
      || card.sq || card.em || card.cu || card.pu
      || (card.suits && (card.suits.length!==1 || card.suits[0]!==card.s))) return null;
    const key = card.n+card.s;
    if (!(counts.get(key)>0)) return null;
    counts.set(key,counts.get(key)-1);
  }
  const entries = [...counts].filter(([,count]) => count>0)
    .map(([key,count]) => ({ n:parseInt(key,10),s:key.slice(-1),count }));
  return entries.reduce((sum,e) => sum+e.count,0)===snap.deckCount ? entries : null;
}

function binomial(n,k) {
  if (k<0 || k>n) return 0;
  k=Math.min(k,n-k);
  let out=1;
  for(let i=1;i<=k;i++) out=out*(n-k+i)/i;
  return Math.round(out);
}

function reconnect(total,legal,drawn) {
  assert.ok(Number.isInteger(total) && total>0 && total<=40);
  assert.ok(Number.isInteger(legal) && legal>=0 && legal<=total);
  assert.ok(Number.isInteger(drawn) && drawn>0 && drawn<=Math.min(total,5));
  const denominator=binomial(total,drawn);
  const numerator=denominator-binomial(total-legal,drawn);
  return { numerator,denominator,probability:numerator/denominator };
}

function choose(snap,fallback) {
  const direct=STALLED.choose(snap,fallback);
  if (!direct.selected || direct.candidates.length<2) return direct;
  assert.deepEqual(snap.deck,[],'V14 must not receive hidden card identities');
  const counts=publicCounts(snap);
  if (!counts) return { ...direct,reason:'unreconciled-public-belief-keeps-V11' };
  const visible=AP.snapToState(snap);
  const R=S6.buildState(visible);
  const stack=new B.X.Stack();
  let legal=0;
  for(const entry of counts) {
    // Charge each extra hypothetical rank/suit test as one common node unit.
    // No possible card is inserted into the solver's actual hand or deck.
    S6.expandPlays(visible);
    if(stack.isValid(R.state2,R.board,B.mkReal(entry))) legal+=entry.count;
  }
  const candidates=direct.candidates.map(candidate => ({ ...candidate,
    ...reconnect(snap.deckCount,legal,candidate.drawn) }));
  assert.ok(candidates.every(c => c.cost>0),'positive real MP cost required');
  candidates.sort((a,b) => {
    const left=BigInt(a.numerator)*BigInt(b.denominator)*BigInt(b.cost);
    const right=BigInt(b.numerator)*BigInt(a.denominator)*BigInt(a.cost);
    return left>right ? -1 : left<right ? 1 : b.netGain-a.netGain || a.cost-b.cost
      || a.id-b.id || (a.targetIdx??-1)-(b.targetIdx??-1);
  });
  const selected=candidates[0];
  const card=selected.targetIdx==null ? null : snap.playerHand[selected.targetIdx];
  const target=card ? { n:card.n,s:card.s,sq:!!card.sq,idx:selected.targetIdx } : null;
  AP.resetPlan();
  return { command:{ kind:'skill',id:selected.id,key:`[${selected.id}]`,target,
    note:'905 public reconnection probability per MP' },
  reason:'public-draw-efficiency',evaluated:direct.evaluated+counts.length,selected,candidates,
  belief:{ total:snap.deckCount,legal,types:counts.length,
    assumption:'exchangeable remaining two-tone multiset, no card-transforming skills' },
  replacesV11:selected.id!==direct.selected.id || selected.targetIdx!==direct.selected.targetIdx };
}

module.exports={ choose,publicCounts,reconnect };
