'use strict';

// Historical 9-5 experiment. Keep the frozen planning cache and the original
// budget fallback separate from the public single-step CLI.
const {spawnSync} = require('node:child_process');
const {readFileSync} = require('node:fs');
const assert = require('node:assert/strict');
const {loadout} = require('./catalog');
const {sha256} = require('./config');
const pairs = require('../results/paired-9-5.json').filter(r=>r.version.endsWith('-v25'));
const frozen = {
  './solver_live':'fd789560508c3e64caa548a6ace3cd78031e30c7ff4a8e9cc19d24b6e32a60d8',
  './autopilot_core':'f7a3fb572a0e764d676ebe60d0b7a853b88b1b1414a5655206df8198a80c7229',
};
for (const [source,hash] of Object.entries(frozen)) {
  assert.equal(sha256(readFileSync(require.resolve(source))), hash, `Frozen file differs: ${source}`);
}
assert.equal(pairs.length,4);
const env = {...process.env, QS_NO_PEEK:'0'};
for (const name of Object.keys(env)) if (name.startsWith('QS_905_')) delete env[name];

function run(pair, mode) {
  const skills = loadout(pair.gear.join(','));
  const child = spawnSync(process.execPath,[require.resolve('./experiments/905-seeded-game'),
    String(pair.seed),skills.join(','),mode], {encoding:'utf8',timeout:120000,windowsHide:true,
    env:{...env,QS_905_EXPANSION_BUDGET:String(pair.budget)},maxBuffer:16*1024*1024});
  if (child.error) throw child.error;
  if (child.status !== 0) throw Error(child.stderr);
  const r = JSON.parse(child.stdout);
  assert.equal(r.seed,pair.seed);
  assert.deepEqual(r.skills,skills);
  assert.deepEqual(r.initialSnapshot.deck,[]);
  assert.equal(r.initialSnapshotHash,pair.opening);
  assert.equal(r.expansionBudget,pair.budget);
  assert.ok(r.expandedNodes<=pair.budget);
  assert.ok(['WIN','LOSE'].includes(r.engineResult));
  const expected = mode==='baseline' ? pair.base : pair.candidate;
  for (const [key,value] of Object.entries({result:r.engineResult,turn:r.turns,life:r.hp,
    expandedNodes:r.expandedNodes,budgetExhausted:r.budgetExhausted})) {
    assert.equal(value,expected[key],`${pair.gear.join(',')} seed ${pair.seed} ${mode} ${key}`);
  }
  return r;
}

for (const pair of pairs) {
  const a = run(pair,'baseline'), b = run(pair,'draw-dominance-bound');
  assert.deepEqual(a.initialSnapshot,b.initialSnapshot);
  console.log(`${pair.gear.join('、')} #${pair.seed} ${a.result} → ${b.result} ` +
    `扩展 ${a.expandedNodes} → ${b.expandedNodes} / ${pair.budget}，用时 ${a.elapsedMs} → ${b.elapsedMs} ms`);
}
