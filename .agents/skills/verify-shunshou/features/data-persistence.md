# 数据持久化、多标签协同与数据库升级（Data Persistence）

## 子功能

- 小工具内 `localStorage` 被 `sandbox.ts` 代理并经 `data-keeper.ts` 同步到服务端 `/api/projects/[id]/data`，单项目 UTF-8 上限 `200 KB`。
- 乐观锁 `revision` 与 `writer`/`seq` 防乱序覆盖：即使内容未变也推进 `seq`；两个标签页同时修改时，旧标签被服务端拒绝并自动拉取最新数据与 `.data-state` 提示。
- SQLite 启动时检测版本落后先生成 `.bak` 备份再事务升级，中途失败回滚原样并拒绝服务。

## 用户入口（如何到达）

1. 在 `/p/[id]` 生成小工具后操作界面（如点击 `#add` 写入 `localStorage`），刷新页面或用第二个标签页打开同一项目 URL 交叉修改。

## 使用测试脚手架驱动

```bash
npm run test:data
node tests/e2e-mock.mjs 两个标签页
```

- 验证点：正常停服与 `SIGKILL` 断电重启后数据与版本仍在；超大载荷返回 `413`；多标签交替写入后数据最终收敛为最新值且后台不可见标签不覆盖前台数据。

## 注意事项与已知坑

- `tests/e2e-mock.mjs` 的 `两个标签页` 场景覆写了 `visibilityState` 以模拟前后台切换，切勿在无头环境中依赖系统自动失焦事件。
- 手动备份生产库前须先停服务，不要在服务写入期间直接复制运行中的数据库文件。
