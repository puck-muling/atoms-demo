# 访客隔离、配额与并发锁（Quota & Isolation）

## 子功能

- `HttpOnly; SameSite=Lax` 匿名访客 Cookie（HTTPS 下带 `Secure`），项目严格归属校验，他人拿到项目 URL 返回 `404`。
- 按北京时间换天的三层配额（消息：每人 60 / 每 IP 120 / 全站 500；制作：每人 20 / 每 IP 40 / 全站 150；DeepSeek 全站 10），超限拦截不扣次；制作次数用完仍可闲聊提问。
- 同一访客同时间只允许 1 个运行中任务（并发请求返回 `409`）；页面断开、服务重启标为 `interrupted` 并支持最多 3 次免费重试（不重扣制作次数、不重复规划）。

## 用户入口（如何到达）

1. 首次访问首页获取匿名 Cookie，观察 `.composer-note` 剩余额度提示。
2. 尝试用另一无 Cookie 浏览器上下文打开 `/p/[id]`，或在生成过程中同时打开第二个窗口提交新要求。

## 使用测试脚手架驱动

```bash
npm run test:limits
node tests/e2e-mock.mjs 访客
node tests/e2e-mock.mjs 并发
node tests/e2e-mock.mjs 次数
node tests/e2e-mock.mjs 重试
node tests/e2e-mock.mjs 刷新
```

- 验证点：跨访客读取/改写/删除均被拒；配额用尽后 `.composer button[type=submit]` 提示“今天的制作次数用完了，还能聊天”；重启中断后可点击 `.failure .button` 续跑。

## 注意事项与已知坑

- `tests/e2e-limits.mjs` 默认以 `TRUST_PROXY=1` 测试代理请求头和 IPv6 `/64` 归并逻辑；直接本地访问未设 `TRUST_PROXY` 时不信任 `x-forwarded-for`。
- 运行测试前务必确保没有复用带已有 `usage.db` 的目录，必须走 `tempData()` 隔离。
