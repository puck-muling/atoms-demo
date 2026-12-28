---
name: verify-shunshou
description: 顺手（shunshou）Web 应用的用户视角验收指南。修改前后端逻辑、UI 交互、沙箱隔离、数据持久化或配额策略后使用，明确启动、健康检查、免费 Mock E2E 驱动、证据留存与安全清理方式。
---

# 验收 顺手（shunshou）

本技能用于从真实用户路径证明 `shunshou` 改动有效且无回归。所有自动化验证默认走**假模型（`tests/mock-models.mjs`）+ 独立无头临时浏览器（`tests/browser.mjs`）**，不消耗模型额度，也不触碰用户日常或 9333 登录态浏览器。

## Launch（启动与隔离）

- **静态与单元测试前置**：
  ```bash
  npm run typecheck && npm run check:constraints && npm test
  ```
- **端到端测试启动方式**（需先构建生产产物，因为 `tests/server.mjs` 默认以 `next start` 拉起独立端口与临时 `DATA_DIR`）：
  ```bash
  npm run build
  ```
- **多实例隔离**：`tests/server.mjs` 的 `startApp` 与 `tempData()` 每次都会分配独立临时目录（`mkdtempSync` 下的 `shunshou-data-*`）和独立测试端口（`4311`–`4318`、假模型 `4394`–`4399`），与本地手动开发的 `127.0.0.1:4310` 及 `data/` 互不干扰。
- **就绪判定**：`startApp` 会轮询 `GET /api/health` 返回 `200` 且 `{ "ok": true }`（确认 `quota.db` 与 `app.db` 均已完成建表/迁移）。注意不可只看进程存在。

## Doctor（运行前自检）

开始任何浏览器或接口驱动前，确认以下三项：

1. 当前工作目录已成功 `npm run build`（或手动测试时 `curl -s http://127.0.0.1:<port>/api/health` 返回 `{"ok":true,...}`）。
2. `npm run check:constraints` 返回退出码 `0`，确认 `tests/browser.mjs` 仍含 `--headless=new`、`--user-data-dir=` 及两个禁组件下载参数，且无 `9333` / `flow_chrome` 引用。
3. 未经用户当次明确授权，**绝不执行** `tests/judge.mjs` 或 `tests/five.mjs`（二者会调真实模型扣额度）。

## Drive（分场景驱动）

按改动范围选择对应免费验证命令：

- **全套桌面端用户流程**（首页、规划三态、沙箱隔离、自动修复、多标签冲突、下载、并发与配额 UI）：
  ```bash
  npm run test:e2e
  ```
- **单场景定向回归**（按场景名关键字过滤，快速复现单条链路）：
  ```bash
  node tests/e2e-mock.mjs 主流程
  ```
- **手机端宽度与底部“接着改”栏回归**（`390x844` 与 `320x844`）：
  ```bash
  VIEW=phone npm run test:e2e
  ```
- **访客隔离、北京时间换天配额与并发锁**：
  ```bash
  npm run test:limits
  ```
- **数据保存、200KB 上限、数据库断点重启与版本升级回滚**：
  ```bash
  npm run test:data
  ```
- **容器构建后产物实测**（可选）：`APP_SERVER=.next/standalone/server.js npm run test:e2e`。

关键稳定选择器参考：`tests/e2e-mock.mjs` 中使用 `.composer textarea`、`.composer button[type=submit]`、`.example`、`.modes label`、`iframe[data-role=live]`、`.tools button`、`.ready button`、`.version`、`.failure .button`、`.revise-bar`、`.work[data-chat="true"]`。

## Evidence（证据标准与留存）

- **真实路径要求**：除假模型隔离外部付费 LLM 外，页面交互、隔离框沙箱、SQLite 事务与 Cookie 鉴权一律走真实代码链路，不跳过鉴权或直改数据库凑通过。
- **截图留存**：通过 `SHOTS=<绝对目录>` 触发截图落盘（目录建议放在本次审核或会话临时目录，不散落进源码目录）：
  ```bash
  SHOTS=/Users/zhuangxiji/.mirasim/agent-accounts/antigravity/antigravity-mxmrhvsf/.gemini/antigravity-cli/brain/e71e6151-a38f-4c96-8bb6-a67b8e45d9ce/scratch/verify-shots node tests/e2e-mock.mjs 主流程
  ```
- **日志与状态核验**：终端须保留退出码及场景汇总（`共 N，没过 0`）；涉及数据持久化与下载的用例须校验真实写入内容（如 `GET /api/projects/:id/data` 返回与 `计数器.html` 内容不含隔离代码）。

## Cleanup（清理与善后）

- **按句柄退出，禁止按进程名杀进程**：`tests/server.mjs` 与 `tests/browser.mjs` 已在 `process.on('exit')` 与 `stop()` 中关闭自身拉起的子进程和无头 Chrome；**严禁运行 `pkill chrome` 或 `killall "Google Chrome"`**，以免误杀用户日常浏览器或 9333 专用浏览器。
- **保留证据**：若执行了 `rm -rf` 清理临时目录，只清理 `shunshou-data-*`、`shunshou-chrome-*`、`shunshou-download-*` 等测试运行残留，**不得删除 `SHOTS` 目录中的验收截图与日志证据**。

## Helpers & Feature Map

- 核心辅助脚本：`tests/server.mjs`（假模型与隔离服务端启动器）、`tests/browser.mjs`（无头 Chrome 隔离启动器与辅助点击）、`scripts/check-constraints.mjs`（静态约束与浏览器隔离守卫）。
- 特征地图索引见 [features/README.md](features/README.md)。
