# 沙箱隔离、试运行与自动修复（Sandbox & Trial）

## 子功能

- 服务端代码抽取与结构校验（去围栏、禁外链/明显缩水、`checkScriptSyntax` 语法解析预检）。
- `srcDoc` 沙箱（`allow-scripts allow-forms allow-modals`，无 `allow-same-origin`，注入 CSP 与守护脚本拦截外网、死循环卡顿、空白页与未绑事件的死按钮）。
- `judgeTrial` 3 秒观察窗口裁判（先谎报正常后报错仍算失败）；失败且非 `stuck` 时免费触发一次 `repair` 自动修复；仍失败时保留上一可用版本与数据不被覆盖。

## 用户入口（如何到达）

1. 提交会触发 `build` 的需求，右侧工作台进入生成流式预览。
2. 观察 `.steps` 进度提示与右侧 `iframe[data-role=live]` 运行状态；失败时在 `.run` 卡片查看失败原因或 `.failure .button` 重试按钮。

## 使用测试脚手架驱动

```bash
npm test
node tests/e2e-mock.mjs 主流程
node tests/e2e-mock.mjs 失败不覆盖
node tests/e2e-mock.mjs 自动修复
node tests/e2e-mock.mjs 隔离
node tests/e2e-mock.mjs 死循环
```

- 验证点：畸形 `trial` 上报被 `POST /api/projects/[id]/trial` 拒绝返回 `400`；试运行期间写入的数据不入库；`stuck` 死循环时主页面切到 `.code` 标签仍保持响应。

## 注意事项与已知坑

- `trial` 观察满 `TRIAL_MS + GRACE_MS` 才算数，调试时不可把等待缩短成瞬时通过。
- 端到端测试中“死循环”场景会刻意在 `iframe` 内触发阻塞循环，单场景超时设定约 40–55 秒，属于正常现象。
