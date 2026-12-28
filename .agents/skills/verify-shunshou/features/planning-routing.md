# 规划与三态路由（Planning & Routing）

## 子功能

- 首页模式选择（`极速`、`标准`、`深度思考`）、示例卡片填入输入框（空输入禁止提交）。
- 服务端 `plan` 阶段输出 `Verdict` 三态：`answer`（仅答复不出版本，附带不超过 3 条建议按钮）、`ask`（反问与 2–4 个选项，禁止连续追问）、`build`（带 `title` 与功能清单进入写代码）。
- 点击建议按钮只回填到 `.composer textarea`，不自动发送；用户随后再发消息时带上最近对话上下文与最初要求。

## 用户入口（如何到达）

1. 打开首页 `/`（或已创建项目 `/p/[id]`）。
2. 在 `.composer textarea` 输入需求，或点击 `.example` 示例卡，按需切换 `.modes label`，提交请求。

## 使用测试脚手架驱动

```bash
npm test
node tests/e2e-mock.mjs 首页
node tests/e2e-mock.mjs 闲聊
node tests/e2e-mock.mjs 反问
node tests/e2e-mock.mjs 判断
```

- 验证点：`.picks button` 点击后仅填充输入框（不发 `/plan`）；`ask` 后下一轮携带 `【最初的要求】`；连续两次 `ask` 自动切备用模型。

## 注意事项与已知坑

- `tests/judge.mjs` 才测试真实模型语义判断，**会消耗真实额度**，未获授权只跑 `tests/e2e-mock.mjs`。
- 仅有 `kind === 'build'` 才允许在 `startCoding` 扣制作次数进入写代码，边界逻辑变动后必跑 `npm test`。
