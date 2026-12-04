# 团队官网本地验收

从项目根目录运行 `bash scripts/test-premium-journey.sh --site-team`。可追加 `--api-only`、`--browser-only` 或 `--discover`；`PREMIUM_EVIDENCE_PARENT` 指向已有证据目录。

复用 `test-premium-site-builder` 的一次正式构建、独立 BullMQ Worker、离线模型和浏览器主流程，并保留原个人链路验收。只使用本机 Docker 中的临时 PostgreSQL / Redis，退出即清理；应用副本不读取 `.env.local`。依赖已缓存的 `postgres:16-alpine` / `redis:7-alpine`、本地 `node_modules`、Python Playwright 和 Chromium。

团队专项以真实 session HTTP 验证 owner/member/viewer 权限、客户编辑与文章执行组合、明确 teamId 的共享范围、同编号个人客户隔离、团队权益失效只读、品牌套餐过期、资料归属，以及高级额度 `60000 → 59998 → 59978 → 59973`。资料所属账号、团队默认付款账号、执行成员分别建模，普通余额均为零；成员与团队付款账号还有同编号的独立个人套餐，断言均未被扣费。20/5 分失败退款及重复请求不多扣，浏览器完成导入、公开授权、生成、编辑预览、发布，并核对只读成员页面。
