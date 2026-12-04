# 官网账号绑定：上线与恢复

官方通道包括微信公众号图文与抖音网站应用。抖音的账号身份、独立发视频授权、平台提交回执、平台审核是不同结果。没有把旧浏览器的会话转成新授权；新记录不进入旧队列。

## 开关
- 正式 Web 使用明确指定的 Node 24（node:sqlite），单一持久化数据库或具有可靠共享事务的部署。多副本不能各自使用独立本地库。备份、加密卷、服务账户文件权限与回调路径的访问日志脱敏须实测。
- 开放平台审批和精确回调地址就绪后，才在部署的机密配置中设置 GEO_DOUYIN_CLIENT_KEY、GEO_DOUYIN_CLIENT_SECRET、GEO_DOUYIN_REDIRECT_URI；不得粘贴密钥到工单、截图或验收台账。GEO_OFFICIAL_AUTH_DATA_DIR 指定持久化根目录，实际子目录 official-auth。PUBLIC_APP_URL 可约束回调域。
- 默认、空、非法配置均关闭新增授权。示例 GEO_OFFICIAL_ROLLOUT：单客户试点 `{"douyin":{"mode":"pilot","clients":[{"ownerId":"OWNER","clientId":"CLIENT"}]}}`；正式切换 `{"douyin":{"mode":"all"}}`；紧急停止 `{}`。所有 Web 实例受控重载后检查生效。暂停不删除历史，不再交换/确认新的绑定。开关不能授予工作区或平台权限。
- 用户可先用官网人工入口，打开页面不写任何绑定。未有 HTTPS 入口的不显示跳转。既有分发功能、账号与历史保留，不以昵称合并记录。是否开放抖音官网 MP4 投稿由独立写入开关与正式预检决定；详见 [抖音运行手册](正式抖音Web发布.md)。

## 发布顺序
见 [ECS 隔离发版与回退](../../deploy/ecs/README.md)。缺审批、票据或运行时会留在隔离阶段；不以生产重启来试错。要先提供回跳地址，可用独立的 callback-bootstrap 模式，但它要求新增渠道未放量、也没有平台写入，不等于正式绑定/发布。

## 发版前后的可重放操作
在项目根执行，路径应替换为受控环境的文件。JSON 台账不得包含凭据或原始授权回调地址。
1. `node scripts/official-auth/release-check.mjs init release.json`：生成真实目录 44 个入口，无一预置“已获批”。锁定范围后保留带版本的审批件，不能以删行消除失败。
2. `node scripts/official-auth/reconcile.mjs snapshot /path/to/publishing.sqlite before.json`：只读一致性快照，对旧账号归属、原平台身份、任务目标及平台回执做指纹。**不是备份**；先按正式基础设施策略做一致性备份并在隔离区恢复。快照文件不存在时才创建，不读取 session 字段。
3. 发布后重复 snapshot 到 after.json，再执行 `node scripts/official-auth/reconcile.mjs compare before.json after.json`。缺记录、改目标、丢回执返回 2；允许新增及正常完成中的任务。异常须逐条确认，不自动改库。
4. `node scripts/official-auth/metrics.mjs /path/to/official-auth/identities.sqlite 2026-12-01T00:00:00Z`：读取授权生命周期计数，起点换成实际放量日，只报已经过确认时限的请求。高风险事件、实号平台成功和非主动重授率要从各自合规来源独立核验；不能从官网身份确认次数推算。
5. release.json 的 scopeEvidence / productionReceipt / 指标与全局签收项引用同目录中的脱敏证据，格式为 `{"file":"evidence/签收文件","sha256":"文件摘要"}`。每个 required 项含账号类型、内容类型和动作组合；identity 仅表示身份，不能替代草稿/发布。执行 `node scripts/official-auth/release-check.mjs check release.json`，缺证据、指标不够或使用未实现的能力返回 2。此命令是上线后治理和签收，不代替上线前各平台放行命令。抖音 `submit_video` 只代表收到平台的 MP4 投稿回执，不认证公开状态。通过仅代表可提交人工复核；脚本不签字、不开开关、不发布。低流量替代标准只认可全量前已约定的协议。
6. 桌面包单独发布；锁版本和签名，Windows 与 macOS 从已安装旧版用受控测试更新源验证，核对真实升级前后版本号、绑定及在途任务。没有证明前安装包只作内部候选，不更新公开下载入口或升级源。
7. 全量后逐平台观察完整窗口，核对关键事件与原始回执并留签收。出现错绑、越权、发错号或重复发布即暂停相应入口和写入，保留证据；不恢复已撤销的授权，不自动重做结果不明的提交。

## 离线回归
`node --test scripts/official-auth/*.test.mjs`（Node 24）；`node --conditions=react-server --import tsx --test src/lib/publishing-official/official.test.ts`；`node --test src/components/publishing/__tests__/official-account-ui.test.cjs`；`npm --prefix desktop test`。测试使用隔离数据。
