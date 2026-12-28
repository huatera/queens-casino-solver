'use strict';

const fs = require('node:fs');
const file = require('node:path').join(__dirname, '../docs/queens-casino.html');
const games = require('./seeded.json');
const history = Object.groupBy(require('./live-history.json'), g => g.stage);

function records() {
  return Object.values(Object.groupBy(games, g => g.stage)).map(rows => {
    const { stage, name, equipment, budget } = rows[0];
    const old = history[stage] || [];
    const wins = old.filter(g => g.result === 'WIN').length;
    return { stage, name, equipment, budget, history: old.length ? [wins, old.length - wins] : null,
      games: rows.map(({ seed, result, turn, hp, chips, actions, expanded, ms, cpuMs }) =>
        ({ seed, result, turn, hp, chips, actions, expanded, ms, cpuMs })) };
  });
}

// The HTML is both the editable page and the single file readers can take offline.
function sync(write = false) {
  const html = fs.readFileSync(file, 'utf8');
  const block = /<script type="application\/json" id="records">[\s\S]*?<\/script>/;
  if (!block.test(html)) throw Error('战绩页缺少记录区块');
  const rows = records().map(row => JSON.stringify(row).replaceAll('<', '\\u003c'));
  const next = html.replace(block, () => `<script type="application/json" id="records">[\n${rows.join(',\n')}\n]</script>`);
  if (next === html) return;
  if (!write) throw Error('战绩页数据已过期，运行 node results/report.js 更新。');
  fs.writeFileSync(file, next);
}

if (require.main === module) sync(true);
module.exports = sync;
