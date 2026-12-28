# 单文件下载、移动端排版与主页光之手（Download & UI Layout）

## 子功能

- 生成完成后可点击 `.ready button` 或 `.tools button` 中的“下载”，输出独立单文件 `<标题>.html`：完全剥离沙箱注入脚本与 CSP，补全编码与移动端 viewport，双击 `file://` 可独立运行并走浏览器原生 `localStorage`。
- 桌面宽度预览切换（`手机宽度` 切至 `390px` 不重新加载 iframe）与真实移动端宽度（`390px` / `320px`）零横向溢出，底部显示 `.revise-bar`（“接着改”）。
- 首页“光之手”柔圆版交互与工作台响应式排版。

## 用户入口（如何到达）

1. 打开首页 `/` 查看主视觉与示例区；
2. 进入 `/p/[id]` 生成小工具后，在顶部或就绪栏点击“下载”，或切换手机宽度 / 用手机视口访问验证排版与 `.revise-bar`。

## 使用测试脚手架驱动

```bash
node tests/e2e-mock.mjs 下载
node tests/e2e-mock.mjs 版面
VIEW=phone npm run test:e2e
```

- 验证点：下载文件源码不含 `shunshou` 与 `Content-Security-Policy`；`file://` 打开点击后刷新数据保留；`390px` 与 `320px` 视口下按钮右边界不超出屏幕宽度，`document.documentElement.scrollWidth - innerWidth <= 0`。

## 注意事项与已知坑

- 手机视口下测试请使用 `VIEW=phone npm run test:e2e`（脚本内部使用独立假模型端口 `4394` 和服务端口 `4317`/`4318`，不会与桌面端口冲突）。
- 确认下载文件行为时只向临时下载目录 `shunshou-download-*` 写入，不向桌面或用户下载目录写测试产物。
