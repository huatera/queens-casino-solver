# Queens Casino Solver · 女王游戏一代

适用于 PC 版《女王游戏》1.4.0。用中文关名和装备名离线试打，查看每一步的选择，或批量统计胜负和重试次数。默认策略根据当下手牌、桌面、关卡目标和技能状态选一步，看到新牌后重新规划。牌堆只提供剩余张数。

[52 关逐关结果](docs/STAGES.md) · [测试条件与历史实机](docs/RESULTS.md) · [实机助手](docs/LIVE.md) · [二代 Queens X](https://github.com/huatera/queens-x-solver) · [MIT](LICENSE)

## 先查战绩

**[下载一代离线战绩页](https://github.com/huatera/queens-casino-solver/releases/download/v1.0.0/queens-casino.html)**，双击保存的 HTML 即可查询，无需安装游戏或 Node.js。已下载源码的读者也可以直接打开 [docs/queens-casino.html](docs/queens-casino.html)。

输入 `4-4` 或「复燃」能对照三个种子的结果。选择「有扩展超限」可找出未判定的对局。旧版实机数据另列。

命令行查询使用 Node.js 22.4 或更高版本，无需安装 npm 依赖。以下命令在仓库根目录运行，只读取公开数据，无需游戏文件。

```powershell
node results/stage.js --list
node results/stage.js 4-1
node results/stage.js 支配博弈
npm run results
```

按编号或中文名查询，可查看三局离线测试的装备、种子、胜负、扩展数和耗时。有旧版实机记录的关卡会另列实机胜负。最后一条命令复算全表。

维护战绩页时，运行 `node results/report.js` 从已发布的 JSON 更新 HTML 内的逐局记录，再用 `npm run results` 核对两处数据是否一致。

## 先跑一局

试打需要自己的 Windows 版游戏。把 PowerShell 示例中的路径改为一代安装目录下的 `resources\app` 文件夹。

```powershell
$env:QUEENS_CASINO_APP = 'D:\Games\Queens Casino\resources\app'
npm run extract
node src/cli.js 1-1 --seed 1 --trace
```

`extract` 从本机安装目录读取匹配的规则脚本，在本地生成 `src/judge.js`，不改写安装包。之后离线运行可省略前两行。种子 1 的「出牌规则」在本次测试中第 3 回合获胜，走了 18 步，扩展 770 次。`--trace` 会逐步显示手牌位置、使用的技能和扩展数。

## 换关、换装与重试

```powershell
npm run list
node src/cli.js --gear-list
node src/cli.js 超新星 --gear '交易,单色调,种子,延迟' --seed 1
node src/cli.js '4-1,4-2,4-3' --attempts 3
node src/cli.js 支配博弈 --gear '根除,休补,交易,抽卡II' --rate 3
node src/cli.js --all --seed 1 --rate 3 --save
```

| 参数 | 含义 |
|---|---|
| `--attempts 3` | 每关最多打 3 局，含首局。明确失败才换下一个种子重试，赢一次就推进。未判定时停止该关的重试。 |
| `--rate 3` | 每关固定打满 3 局，适合统计。不能和 `--attempts` 同用。 |
| `--gear` | 用逗号分隔四件不同的普通装备。默认用交易、单色调、种子、延迟。离线配置不读取存档。 |
| `--life` | 传入引擎的初始生命，默认 110，关卡本身的效果可能改变它。 |
| `--budget` | 每局最多扩展的节点数，默认 30,000。 |
| `--save` | 逐局写入本机 `data/run-*.jsonl`，包括开局摘要、胜负、用时、CPU 时间和扩展数。 |

关卡可以输入 `8-5` 或 `超新星`。两组额外关卡用 `店主娘-1`、`普莉卡-1` 等简写，也可直接输入 `积木`、`炼金比率`。

## 当前结果

固定同一套装备，52 关每关各跑种子 1、2、3。**156 局离线测试中 105 胜、47 负、4 局超出扩展预算，胜局占 67.31%。** 38 关至少赢过一次，其中 30 关三局都赢。每关样本很少，具体胜负见 [逐关表](docs/STAGES.md)。

5-3 至 5-5 的筹码局使用固定跟注策略，这 9 局全部失败。第八章离线不推进界面倒计时。历史实机记录另列在 [测试说明](docs/RESULTS.md) 中。新版实机接口默认只给建议，尚未在实际游戏窗口中验收。

## 开发与验证

```powershell
npm test
npm run results
npm run pairs
```

`npm test` 检查 52 关开局、牌面信息隔离、过期动作、筹码结算及典型整局回放。`npm run pairs` 重跑「支配博弈」的四组历史配对，包括原本会输的样本。两条命令都需先提取本地规则。

| 文件 | 用途 |
|---|---|
| [view.js](src/view.js) | 只提取决策需要的字段，执行时核对局面并解析手牌位置 |
| [policy.js](src/policy.js) | 限制扩展数，每次重新规划，分开处理筹码局 |
| [solver_live.js](src/solver_live.js) | 搜索手牌和技能组合，评估连击、目标进度、生存和章节机制 |
| [simulate.js](src/simulate.js) | 用本地规则控制器推进阶段和判定终局 |
| [experiments](src/experiments) | 「支配博弈」的历史实验代码，独立于默认策略 |

本仓库的求解器代码与文档采用 [MIT 许可证](LICENSE)。游戏程序、原版规则脚本、素材和玩家存档未随仓库分发。
