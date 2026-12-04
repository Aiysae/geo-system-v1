# AI 建站本地验收

从项目根目录执行：

```sh
PREMIUM_EVIDENCE_PARENT=/Users/shitu/.codex/visualizations/2026/11/04/geo-site-builder bash scripts/test-premium-journey.sh --site-builder
```

`--api-only` 只跑接口和账本；`--browser-only` 只跑浏览器流程；`--discover` 在浏览器中保存当前 UI 的 DOM、可访问标签和截图供选择器核对。

沿用隔离验收 runner：临时本机 PostgreSQL / Redis、复制应用输入、禁止读取 `.env.local`、离线模型响应，并在退出时删除临时数据库与应用。执行隔离的 `next build --webpack` 与 `next start`，资料导入由同环境独立 BullMQ Worker 处理。浏览器使用原生 Python Playwright，所有外部请求被拦截。没有真实模型调用、客户数据库写入、域名或 HTTPS 变更。

验收覆盖普通余额为 0 的资料上传提炼、审核入库、公开授权、整站生成、单栏重生成、草稿编辑、预览、免费发布；同时检查金额、失败返还、幂等并发、过期任务、版本冲突、资料撤回及品牌/账号隔离。证据写入 runner 输出的独立目录。
