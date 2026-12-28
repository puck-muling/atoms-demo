# 顺手

说一句话，做一个马上能用的单页小工具。左边聊天，右边预览，可以接着改，也可以下载带走。只是聊天或提问，就直接回答，不去做工具。不用注册，打开就能用。

## 在本机运行

需要 Node 22.13 以上。

```bash
npm install
npm run build
npm start        # http://127.0.0.1:4310，只监听本机
```

模型密钥从环境变量 `MINIMAX_API_KEY`、`DEEPSEEK_API_KEY` 读取。`npm start` 和 `npm run dev` 会打开 `LOCAL_SECRETS=1`：没有环境变量时，改读 `~/.secret.json` 里的 `MINIMAX_API_KEY` 和 `deepseek` 字段。镜像里不会读这个文件。

数据放在 `DATA_DIR` 指定的目录，没指定就是项目下的 `data/`。

## 部署到服务器

需要 Docker 和 Compose 插件，域名先解析到服务器，开放 80 和 443 端口。

```bash
cp keys.env.example keys.env && chmod 600 keys.env    # 自己填密钥，不要提交
export APP_VERSION=v2 SITE_ADDRESS=example.com
docker compose up -d --build
curl https://example.com/api/health                   # {"ok":true,"version":"v2"}
```

Caddy 会自动申请 HTTPS 证书。更新时换一个新的 `APP_VERSION` 再执行一次；退回旧版本时换回旧的版本号，执行 `docker compose up -d --no-build`。更新前先备份数据卷；要复制数据库文件时，先停服务，或者把同名的 `-wal`、`-shm` 一起拿走。

## 一次任务怎么走

规划 → 写代码 → 检查格式 → 试运行 → 存成新版本。顺序由程序固定，每一步都可能失败，失败不会动上一个能用的版本。

规划先判断用户要什么，写进 `kind`，不多花一次调用：

| kind | 什么时候 | 接下来 |
|---|---|---|
| `answer` | 闲聊、常识、问现有小工具 | 显示回答，任务结束 |
| `ask` | 想做东西，但缺了关键信息 | 显示一个问题和几个选项，任务结束；用户的回答是新任务，带上原话和问题 |
| `build` | 明确要做或要改 | 进入写代码。服务端只有这一种能进 |

缺字段、刚问过又接着问，都算这一步失败，自动换备用模型重做一次。

| 位置 | 负责什么 |
|---|---|
| `src/server/harness.ts` | 流程调度、换备用模型、存版本 |
| `src/server/models.ts` | 三个模型的调用、流式读取、超时 |
| `src/server/prompts.ts` | 规划和写代码的提示词，关于数据和联网的事实说明 |
| `src/server/plan.ts`、`src/lib/app-html.ts` | 检查模型返回的内容 |
| `src/server/visitor.ts` | 匿名编号、访客 IP |
| `src/server/database.ts` | 打开数据库、备份、升级 |
| `src/server/quota.ts` | 每天的次数，`usage.db` |
| `src/server/store.ts` | 项目、对话、版本、任务、小工具数据，`app.db` |
| `src/lib/sandbox.ts` | 隔离框的安全规则、报错上报、localStorage 替身 |
| `src/lib/trial.ts` | 试运行的裁判：观察满 3 秒才定结果，期间报错就算失败 |
| `src/lib/data-keeper.ts` | 小工具一改数据就存到服务器，处理断网和多个标签页 |

## 数据

- 数据库结构落后时，启动时先备份成 `<文件名>.v<旧版本号>.bak`，再在一个事务里升级；中途失败会撤回原样，服务不接请求，健康检查不通过。
- 服务重启时没做完的任务标成中断，可以重试，不再扣制作次数。
- 小工具的数据按项目存，每个最多 200 KB，按 UTF-8 字节算。试运行用的是副本，写了什么都不算数。
- 两个标签页同时改，旧的那个存不上，会换成最新的数据并提示。
- 每人最多 30 个项目，存满时先清只聊过天的；30 天没打开的会清掉；全站最多 3000 个。

## 谁能看、能用多少

- 第一次打开时，服务器发一个匿名编号，放在网页脚本读不到的 Cookie 里，数据库只存它的摘要。项目只有本人能读写，别人拿到项目编号也打不开。换浏览器或清掉 Cookie，就看不到原来的项目。
- 分两处扣次数，都不退，按北京时间算一天：

| | 每人 | 每个 IP | 全站 |
|---|---|---|---|
| 消息，每发一条扣一次 | 60 | 120 | 500 |
| 制作，开始写代码时扣一次 | 20 | 40 | 150 |

- 用到 DeepSeek 的任务全站每天最多 10 个，回答也算。制作次数用完后仍能聊天和提问。
- 一个访客同时只能做 1 个任务，全站同时最多 5 个。被拦下的不扣次数。
- 失败后可以免费重试 3 次；自动换备用模型不另外扣次数。

上限都能用环境变量调整，见 `keys.env.example`。

## 测试

```bash
npm test                      # 解析、检查、超时、次数、自动保存、数据库升级
npm run build
npm run test:e2e              # 本机 Chrome 加假模型，不花额度；VIEW=phone 用手机宽度再走一遍
npm run test:limits           # 访客隔离、次数、重启
npm run test:data             # 数据保存、特别大的请求、重复上报、从第一版升级
node tests/long-request.mjs   # 近 8 分钟的长连接
```

下面两个用真模型，会花额度：

```bash
node --conditions=react-server tests/judge.mjs standard    # 24 句话考判断，另有 fast、deep
node tests/five.mjs http://127.0.0.1:4310 tests/output      # 五句话走真实页面
```

## 目前的限制

- 生成的网页不能联网、下载文件、打开新窗口。
- 下载的文件不带已经记下的数据；以后在文件里记的数据存在打开它的浏览器里，和网页上的不互通。
- “做好了”只表示能打开、没有报错，不保证每个功能都对。
- 判断要回答还是要做靠模型，偶尔会判错；判错时换个说法再说一次。
