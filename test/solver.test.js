'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const path = require('node:path');
const {pathToFileURL} = require('node:url');
const {stages,quest,loadout,skillName} = require('../src/catalog');
const {setup,advance,simulate} = require('../src/simulate');
const {observe,dispatch} = require('../src/view');
const {decide,randomStream,usingRandom} = require('../src/policy');
const {expression,run} = require('../src/live');
const {selectPage} = require('../src/cdp');
const games = require('../results/seeded.json');

function opening(id) {
  return usingRandom(randomStream(1),()=>{
    const round=setup(id,loadout(),110);
    for(let i=0;i<8;i++) {
      if (['player_select','preflop'].includes(round.state.phase)) return round;
      advance(round.state,round.controller);
    }
    throw Error('No opening');
  });
}
test('all 52 menu entries reach a valid decision with the published loadout',()=>{
  assert.equal(stages.length,52);
  for(const s of stages){
    assert.equal(quest(s.name).id,s.id);
    assert.equal(quest(s.label).id,s.id);
    const v=observe(opening(s.id).state);
    assert.equal(v.phase,s.poker?'preflop':'player_select');
    assert.deepEqual(v.playerSkills.map(skillName),['交易','单色调','种子','延迟']);
    assert.ok(v.playerHand.length>0 && !v.gameResult);
  }
  assert.throws(()=>loadout('交易,交易,单色调,延迟'));
  assert.throws(()=>loadout('交易,单色调,种子,八重奏'));
});
test('the policy never sees the deck, enemy hand, internal card identifiers or random stream',()=>{
  const {state:s}=opening(101);
  const before=observe(s);
  const first=decide(before);
  const deny=()=>{throw Error('hidden read');};
  s.deck.cards=new Proxy(s.deck.cards,{get:(target,k)=>k==='length'?target.length:deny()});
  Object.defineProperty(s.enemy,'hand',{get:deny});
  for(const c of s.player.hand.cards) Object.defineProperty(c,'id',{get:deny});
  const after=observe(s);
  assert.deepEqual(after,before);
  assert.deepEqual(decide(after).command,first.command);
  assert.throws(()=>decide({...before,deck:[{}]}));
  assert.throws(()=>decide({...before,seed:42}));
  s.player.hand.cards[0].hide();
  assert.throws(()=>observe(s),/翻开/);
});
test('live reader is passive until explicitly stepped and rejects stale or unbound requests',async()=>{
  const {state,controller}=opening(101);
  const proxy={state,controller};
  const root={_vnode:{component:{proxy}}};
  const sandbox={window:{state,controller},document:{querySelector:()=>root}};
  const client={evaluate:expr=>JSON.parse(JSON.stringify(vm.runInNewContext(expr,sandbox)))};
  const original=client.evaluate(expression());
  const rec=decide(original);
  await run(client,'advise');
  assert.equal(state.board.cards.length,0);
  await run(client,'step');
  assert.equal(state.board.cards.length,1);
  assert.throws(()=>client.evaluate(expression(original,rec.command)),/状态已变化/);
  root._vnode=null;
  assert.throws(()=>client.evaluate(expression()),/绑定/);
  assert.equal(state.board.cards.length,1);
});
test('matching the configured installation requires one exact local game page',()=>{
  const expected=path.resolve('fixture folder','index.html');
  const good={type:'page',url:pathToFileURL(expected).href,webSocketDebuggerUrl:'ws://127.0.0.1:9224/devtools/page/1'};
  assert.equal(selectPage([good],expected,9224),good);
  assert.throws(()=>selectPage([good,good],expected,9224));
  assert.throws(()=>selectPage([{...good,url:good.url+'.bak'}],expected,9224));
  assert.throws(()=>selectPage([good],expected,9225));
});
test('poker pays the ante, keeps enemy cards hidden and settles the pot through the engine',()=>{
  const {state:s,controller:c}=opening(503);
  assert.equal(observe(s).feInternal.pot,2);
  const before=observe(s);
  assert.ok(!('enemyHand' in before));
  dispatch(s,c,decide(before).command,before,observe);
  assert.equal(observe(s).feInternal.pot,4);
  c.operate('forceTurnEnd');
  advance(s,c);
  const stack=s.fieldEffect.internalState;
  assert.equal(stack.pot,0);
  assert.equal(stack.player+stack.enemy,12);
});
test('fixed openings replay wins, losses and a timed stage with the recorded expansions',()=>{
  const old=Math.random;
  for(const stage of ['1-1','5-3','8-5','9-5']) {
    const expected=games.find(g=>g.stage===stage && g.seed===1);
    const actual=simulate(quest(stage));
    for(const field of ['opening','result','turn','hp','actions','expanded']) assert.equal(actual[field],expected[field],`${stage} ${field}`);
  }
  assert.equal(Math.random,old);
  const tiny=simulate(quest('1-1'),{budget:1});
  assert.equal(tiny.result,'EXPANSION_LIMIT');
  assert.equal(tiny.expanded,1);
  assert.equal(tiny.actions,0);
});
