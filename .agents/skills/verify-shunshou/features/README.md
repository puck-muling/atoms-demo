# 顺手（shunshou）用户特征地图

按用户可见功能划分的 6 个核心验收面。改动任一功能时，须覆盖对应特征的驱动步骤，并同步更新漂移项。

| 特征文件 | 覆盖范围 | 主要源码 | 主要测试 |
|---|---|---|---|
| [planning-routing.md](planning-routing.md) | 首页入口、模式选择、三态规划（`answer`/`ask`/`build`）与建议回填 | `src/server/plan.ts`、`src/server/prompts.ts`、`src/components/Home.tsx` | `tests/unit.test.ts`、`tests/e2e-mock.mjs` |
| [sandbox-and-trial.md](sandbox-and-trial.md) | 代码生成、语法预检、`srcDoc` 沙箱、3 秒试运行与报错自动修一次 | `src/server/check.ts`、`src/lib/sandbox.ts`、`src/lib/trial.ts`、`src/server/harness.ts` | `tests/unit.test.ts`、`tests/e2e-mock.mjs` |
| [data-persistence.md](data-persistence.md) | `localStorage` 替身、`data-keeper` 多标签冲突、200KB 限制与数据库迁移备份 | `src/lib/data-keeper.ts`、`src/server/database.ts`、`src/server/store.ts` | `tests/e2e-data.mjs`、`tests/e2e-mock.mjs` |
| [quota-and-isolation.md](quota-and-isolation.md) | HttpOnly 匿名访客隔离、北京时间配额、单任务并发锁与中断重试 | `src/server/visitor.ts`、`src/server/quota.ts`、`src/server/runs.ts` | `tests/e2e-limits.mjs`、`tests/e2e-mock.mjs` |
| [download-and-hand.md](download-and-hand.md) | 剥离隔离代码的独立 HTML 下载、工作台与手机端排版、首页光之手展示 | `src/lib/download.ts`、`src/components/Workspace.tsx`、`src/components/light/` | `tests/e2e-mock.mjs`（含 `VIEW=phone`） |
| [agent-and-files.md](agent-and-files.md) | 工具循环、多文件合成、生图、联网、记账、制作过程和代码文件夹 | `src/server/agent.ts`、`tools.ts`、`paid.ts`、`src/lib/compose.ts`、`src/components/Steps.tsx` | `tests/agent.test.ts`、`tests/files.test.ts`、`tests/e2e-mock.mjs`、`tests/e2e-data.mjs` |
