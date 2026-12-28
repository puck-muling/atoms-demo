# 顺手

说一句话，做一个马上能用的单页小工具。左边聊天，右边预览，可以接着改。不用注册，打开就能用。

## 在本机运行

需要 Node 22.13 以上。

```bash
npm install
npm run build
npm start        # http://127.0.0.1:4310，只监听本机
```

模型密钥从环境变量 `MINIMAX_API_KEY`、`DEEPSEEK_API_KEY` 读取。`npm start` 和 `npm run dev` 会打开 `LOCAL_SECRETS=1`：没有环境变量时，改读 `~/.secret.json` 里的 `MINIMAX_API_KEY` 和 `deepseek` 字段。镜像里不会读这个文件。

## 部署到服务器

需要 Docker 和 Compose 插件，域名先解析到服务器，开放 80 和 443 端口。

```bash
cp keys.env.example keys.env && chmod 600 keys.env    # 自己填密钥，不要提交
export APP_VERSION=v1 SITE_ADDRESS=example.com
docker compose up -d --build
curl https://example.com/api/health                   # {"ok":true,"version":"v1"}
```

Caddy 会自动申请 HTTPS 证书。更新时换一个新的 `APP_VERSION` 再执行一次；退回旧版本时换回旧的版本号，执行 `docker compose up -d --no-build`。

## 一次任务怎么走

规划 → 写代码 → 检查格式 → 试运行 → 存成新版本。顺序由程序固定，每一步都可能失败，失败不会动上一个能用的版本。

| 位置 | 负责什么 |
|---|---|
| `src/server/harness.ts` | 流程调度、换备用模型、存版本 |
| `src/server/models.ts` | 三个模型的调用、流式读取、超时 |
| `src/server/prompts.ts` | 规划和写代码的提示词 |
| `src/server/plan.ts`、`src/lib/app-html.ts` | 检查模型返回的内容 |
| `src/server/visitor.ts` | 匿名编号、访客 IP |
| `src/server/quota.ts` | 每天的次数，存在 SQLite 里 |
| `src/server/store.ts` | 项目、对话、版本的存储接口，目前存在内存里 |
| `src/lib/sandbox.ts` | 隔离框的安全规则、报错上报、localStorage 替身 |
| `src/components/usePreview.ts` | 新版本试运行，通过后原地换上 |

## 谁能看、能用多少

- 第一次打开时，服务器发一个匿名编号，放在网页脚本读不到的 Cookie 里。项目只有本人能读写，别人拿到编号也打不开。换浏览器或清掉 Cookie，就看不到原来的项目。
- 每人每天 20 个任务，每个 IP 每天 40 个，全站每天 150 个，按北京时间算一天。用到 DeepSeek 的任务全站每天最多 10 个。
- 一个访客同时只能做 1 个任务，全站同时最多 5 个。
- 失败后可以免费重试 3 次；自动换备用模型不另外扣次数。

上限都能用环境变量调整，见 `keys.env.example`。

## 测试

```bash
npm test                      # 解析、检查、超时、次数规则
npm run build
npm run test:e2e              # 本机 Chrome 加假模型，不花额度
npm run test:limits           # 访客隔离、次数、重启
node tests/long-request.mjs   # 近 8 分钟的长连接
```

## 目前的限制

- 项目和对话存在内存里，服务更新或重启后会清空。次数记录不会清空。
- 小工具里记的数据，在同一个页面里改版本、重新加载预览都会保留；刷新整个网页会清空。
- 生成的网页不能联网、下载文件、打开新窗口。
- “可以试用”只表示能打开、没有报错，不保证每个功能都对。
