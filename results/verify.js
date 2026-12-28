'use strict';
const assert = require('node:assert/strict');
const games = require('./seeded.json');
const pairs = require('./paired-9-5.json');
const live = require('./live-history.json');

if (require.main === module) require('./report')();

const stages = Object.groupBy(games,g=>g.stage);
assert.equal(Object.keys(stages).length,52);
for (const rows of Object.values(stages)) {
  assert.deepEqual(rows.map(r=>r.seed),[1,2,3]);
  for (const r of rows) {
    assert.deepEqual(r.equipment,['交易','单色调','种子','延迟']);
    assert.equal(r.life,110);
    assert.equal(r.budget,30000);
    assert.ok(r.expanded<=r.budget && r.expanded>=0 && r.ms>=0 && r.cpuMs>=0);
    assert.match(r.opening,/^[a-f0-9]{64}$/);
    assert.ok(['WIN','LOSE','EXPANSION_LIMIT'].includes(r.result));
    if (r.result==='EXPANSION_LIMIT') assert.equal(r.expanded,r.budget);
    if (r.chips) {
      assert.equal(r.chips[0]+r.chips[1],12);
      assert.equal(r.chips[1]===0,r.result==='WIN');
    }
  }
}
const count = (rows,result)=>rows.filter(g=>g.result===result).length;
const wins=count(games,'WIN'), losses=count(games,'LOSE'), limited=count(games,'EXPANSION_LIMIT');
const any=Object.values(stages).filter(r=>count(r,'WIN')>0).length;
const all=Object.values(stages).filter(r=>count(r,'WIN')===3).length;
const sum=key=>games.reduce((n,g)=>n+g[key],0);
assert.deepEqual([wins,losses,limited,any,all],[105,47,4,38,30]);
console.log('当前版离线', {games:games.length,wins,losses,limited,winRate:(100*wins/games.length).toFixed(2)+'%',
  atLeastOneWin:any,wonAllThree:all,expanded:sum('expanded'),ms:sum('ms'),cpuMs:sum('cpuMs')});

const history = Object.entries(Object.groupBy(live,r=>r.stage)).map(([stage,rows])=>{
  for (const r of rows) {
    assert.equal(r.remaining===0,r.result==='WIN');
    assert.ok(r.turn>=1 && r.snapshots>0 && ['WIN','LOSE'].includes(r.result));
  }
  return {stage,name:rows[0].name,wins:count(rows,'WIN'),losses:count(rows,'LOSE')};
});
assert.equal(live.length,41);
assert.equal(count(live,'WIN'),5);
console.log('历史实机终局');
console.table(history);

const distinct = new Map(), seen = new Set();
for (const row of pairs) {
  const key = `${row.gear.join(',')}#${row.seed}`;
  if (distinct.has(key)) assert.equal(distinct.get(key),row.opening);
  distinct.set(key,row.opening);
  const unique = `${row.version}/${key}`;
  assert.ok(!seen.has(unique));
  seen.add(unique);
  for (const arm of [row.base,row.candidate]) {
    assert.ok(arm.independentReplayVerified && arm.expandedNodes<=row.budget);
    assert.equal(arm.result,'LOSE');
  }
}
const candidates = new Set(pairs.map(p=>p.version)).size;
assert.deepEqual([candidates,pairs.length,distinct.size],[20,46,4]);
console.log('9-5 历史配对', {candidates,pairs:pairs.length,distinctStarts:distinct.size,newWins:0});
