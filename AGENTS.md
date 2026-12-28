# 顺手（shunshou）项目工程约束

本项目遵循全局治理规则（`~/.config/ai-governance/global-rules.md`），此处只维护项目本地差异与机械化防线。

## 规则与检查器对照表

| 规则 | 检查器 / 门禁 | 说明 |
|---|---|---|
| 静态类型严谨、`strict: true` | `npm run typecheck` | 修改任何 `.ts`/`.tsx` 后必跑 |
| 禁新增 `: any`、`as any` 与裸 `JSON.parse(...) as`；保持无头测试隔离 | `npm run check:constraints` | 基线允许项见 `scripts/check-constraints.mjs`；违规则给出替换路径 |
| 状态机流转、中断不二次扣费、语法预检、边界校验 | `npm test` | 新增外部边界或状态修复须附对应单测 |
| 访客隔离、北京时间配额、多标签 `revision` 与事务升级 | `npm run test:limits`、`npm run test:data` | 改到鉴权、配额、SQLite 或存储逻辑时必跑 |
| 用户视角端到端闭环（免费假模型） | `npm run build && npm run test:e2e`（及 `VIEW=phone`） | 按 `.agents/skills/verify-shunshou/SKILL.md` 执行并留存证据 |

## TypeScript 外部边界规范

- 外部输入（HTTP JSON、NDJSON 流、模型返回、SQLite 行、`postMessage` 载荷）必须在入口经 `unknown` 与类型守卫一次性收窄（参考 `src/lib/trial.ts` 的 `parseTrialInput` 与 `src/lib/client.ts` 的 `parseStreamEvent`）。
- 内部纯函数信任已收窄类型，不重复写防御性强转。

## 本项目 `peer` 交叉审阅口径（`/codex`、`/claude`）

对本项目发起代码审阅、排雷或影响面分析时，要求输出严格分四栏，不以“未跑通复现”为由忽略静态缺陷：

1. **已运行复现的缺陷**：附复现命令与实际输出；
2. **静态证据成立的问题**：权限边界、需求违背、类型/并发漏洞（附 `file:line`）；
3. **跨边界 `Blast Radius`**：关注 SQLite 迁移兼容、NDJSON 流式格式、`postMessage` 协议、环境变量与中断重试链路；
4. **证据缺口**：未实测或受环境限制未核实的项。

## 费用与浏览器红线

- `tests/judge.mjs` 与 `tests/five.mjs` 会调用真实 MiniMax / DeepSeek 接口产生额度消耗，**未经用户当次明确授权禁止运行**。
- 端到端测试只允许使用 `tests/browser.mjs` 拉起的 `--headless=new` 临时目录浏览器，**严禁连接 9333（`flow_chrome`）或使用 Antigravity 内置 `/browser`**。
- 项目端到端验收详情见 `.agents/skills/verify-shunshou/SKILL.md`。
