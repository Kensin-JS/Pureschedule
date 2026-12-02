# tools —— 开发辅助

## sim-smoke.js：模拟器冒烟验收（可复用）

把「登录页渲染 / MFA 浮层字段 / 三页空态「去登录」入口」等人工验收固化成一键脚本。
**只连本机开发者工具自动化端口**，不调云函数、不访问教务域名、不改页面 data。

### 1. 打开自动化端口

先按 `HANDOVER.md` §8.1–§8.3 用**非管理员**运行微信开发者工具，再开自动化端口：

```powershell
Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
& 'C:\Program Files (x86)\Tencent\微信web开发者工具\cli.bat' auto --auto-port 9421 --project <PROJECT_ROOT> --port 43483
```

`miniprogram-automator` 不装进项目，默认从 `%TEMP%\kb-automator\node_modules` 加载
（可用 `--automator-dir` 或环境变量 `KB_AUTOMATOR_DIR` 指定其它位置）。

### 2. 跑 sim-smoke

在项目根目录：

```powershell
node tools/sim-smoke.js
```

可选参数：

```text
--ws ws://127.0.0.1:9421   自动化端口地址（默认值）
--automator-dir <path>      miniprogram-automator 所在目录
--json                      输出 JSON，供巡检解析
```

### 3. 输出格式

每条用例一行，`PASS` / `FAIL` 加一行说明；末尾 `汇总 N/N`。JSON 模式下为
`{ ws, automatorDir, results:[{name,status,detail}], passed, total, ok }`。

- 任一 FAIL → 退出码 `1`；全部 PASS → `0`。
- 每步超时 ≤ 8s，总超时 60s，异常一律转成 FAIL 行。

> 注意：本脚本依赖外部 IDE 的自动化端口，**不属于** `tests/mock-e2e/run_all.js`
> 那类纯离线回归套件，不要把它接进 mock 套件。

## patrol.js：一键巡检（回归步骤固化）

把每轮巡检的 8 个回归步骤固化成一条命令，一次性跑完并汇总。
**脚本本身不触网**；sim-smoke 只连本机开发者工具自动化端口，端口未开时该项记 **SKIP**（不算 FAIL）。

### 1. 跑巡检

在项目根目录：

```powershell
node tools/patrol.js
```

可选参数：

```text
--skip-sim   跳过 ⑥ sim-smoke（不连 IDE 端口）
--json       输出 JSON（results + summary），供巡检面板解析
--help       显示用法
```

### 2. 覆盖步骤

| # | 步骤 | 命令 / 检查 | 摘要来源 |
|---|------|-------------|----------|
| ① | mock 端到端套件 | `node tests/mock-e2e/run_all.js` | 「总计: N/N 断言通过」 |
| ② | 构建副本一致性 | `node server/check_build_parity.js` | `summary: X/Y PASS` |
| ③ | 快照形状/隐私护栏 | `node server/test_snapshot_shape.js` | `summary: X/Y PASS` |
| ④ | parseWeeks 当前行为基线 | `node server/test_week_parser_current.js` | `summary: X/Y PASS` |
| ④b | parseWeeks 参考规格对照 | `node server/test_week_parser_spec.js` | `summary: PASS X / KNOWN-DEV Y / FAIL Z` |
| ⑤ | 语法检查 | `node --check`（miniprogram/ + cloudfunctions/ 全部 .js） | 失败数与文件 |
| ⑥ | 模拟器冒烟 | `node tools/sim-smoke.js --json` | 「汇总 N/N」（端口未开 → SKIP） |
| ⑦ | 隐私 grep | 扫描 miniprogram/ cloudfunctions/ tests/ 下 `*.js *.wxml *.json *.html` | 命中文件:行（不贴内容） |
| ⑧ | 产物一致性 | snapshot.js / exams.json / grades.json | 结论 |

子进程用 `child_process.spawnSync`，每项超时 120s。任一项 FAIL → 退出码 1，否则 0。

### 3. 输出格式

每项一行 `[PASS|FAIL|SKIP] 编号. 名称 — 摘要`，末尾汇总：

```text
[PASS] 1. mock 端到端套件 (tests/mock-e2e/run_all.js) — 总计: 312/312 断言通过，0 个测试文件失败
...
[PASS] 8. 产物一致性 ... — snapshot.js 660B 四分区 null；exams.json 无 nature/enrolled；grades.json 无 majorName

巡检汇总 9 PASS / 0 FAIL / 0 SKIP
```

`--json` 模式下为
`{ root, results:[{id,name,status,detail}], summary:{pass,fail,skip,ok} }`。

### 4. 隐私 grep 配置

脚本**不内置任何真实身份字面量**，只放通用正则骨架：`\b\d{12}\b`（12 位纯数字，学号形态）
与 `\b\d{11}\b`（11 位纯数字，手机号形态）。要配置精确模式，二选一：

- 环境变量 `KB_PRIVACY_PATTERNS`（JSON 数组，或每行一个正则）；
- 项目根 `.privacy-patterns` 文件（每行一个正则）。

```text
# .privacy-patterns
\b2024\d{8}\b
陈某某
```

读取后会**覆盖**内置骨架。默认排除 `tests/mock-e2e/`（HANDOVER §8.8 明确其为
「假身份，含隐私字段以验证脱敏」的 mock fixtures），可用 `KB_PRIVACY_EXCLUDE` 追加排除项。
