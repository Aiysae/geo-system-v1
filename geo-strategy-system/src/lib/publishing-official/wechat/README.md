# 势途官方公众号分发｜首个端到端通道

公众号图文通过微信开放平台的正式第三方平台能力接入；抖音原生身份绑定仍只核验账号，不携带代发。无第三方商业转接、不读浏览器登录状态、不使用逆向模块、不发送真实测试作品。老分发库、老任务和历史不重写，老账号可由管理员对相同公众号重新授权，也可继续已有流程；不凭昵称自动合并。支持单客户同平台多号；首次范围：单篇纯文本图文＋1 MB 内 PNG/JPEG 封面。视频号、小程序、多篇合集和内嵌图片未启用。

## 生效条件

- 生产 Web 的 Node 支持 node:sqlite（22.13+；候选用 Node 24）。所有 Web 实例须访问同一受控持久化目录（单机 SQLite WAL，非分离的多主副本）。`GEO_OFFICIAL_AUTH_DATA_DIR` 的子目录 `official-auth/wechat-delivery.sqlite` 保存绑定、任务、回执，凭证和待发送正文/封面用指定密钥在服务端加密。数据库和加密密钥按独立访问权限备份，不公开、不换成临时生成值。
- 注册微信**第三方平台**，不是消费用户的网站登录。控制台配置正式域名、服务 IP、授权回调和事件接收的合法地址；测试或全网范围以平台审批和账号自身权限为准。正式写入需应用权限、账号管理员同意及势途客户权限同时满足。
- 以下变量通过受控部署的秘密配置提供，严禁填进源码、日志和前端：
  - `GEO_WECHAT_COMPONENT_APPID`、`GEO_WECHAT_COMPONENT_SECRET`、`GEO_WECHAT_WEBHOOK_TOKEN`、`GEO_WECHAT_ENCODING_AES_KEY`；后两者用于校验和解密平台事件。
  - `GEO_OFFICIAL_DELIVERY_KEY_HEX`：32 字节随机加密密钥（64 位十六进制）。部署进程如果误换密钥不能静默视为缺授权，应恢复密钥或按正式维护重新授权。
  - `GEO_WECHAT_CALLBACK_ORIGIN`：HTTPS 工作台 origin，匹配 PUBLIC_APP_URL；授权回调为 `/api/publishing-official/wechat/callback`，微信事件接收为 `/api/publishing-official/wechat/events`。
  - `GEO_WECHAT_APPROVED_CATEGORIES`：按**已批**权限配置逗号分隔 ID。素材和草稿需 11 或 100；正式发布还需 7。列表与实际授予集合取交集。微信事件接收签名正确并收到 component_verify_ticket 后，才有可用预授权链接。
  - `GEO_OFFICIAL_ROLLOUT` 示例仅试点：`{"wechat":{"mode":"pilot","clients":[{"ownerId":"OWNER","clientId":"CLIENT"}]}}`。`GEO_OFFICIAL_WECHAT_WRITES=1` 才启用平台写入及持久队列。默认关闭。用户必须再次明确确认发布的账号、内容和时间。
- 部署安装 Nginx 样例的回调脱敏规则，且 CDN、WAF、监控不得记录回调 query、平台令牌和请求体。移动扫码/网页回跳均由官方提供；若平台仍要求验证，不绕过。恢复新权限使用同号重授，不接力旧会话。旧客户端没有新增的原生桥路线时可点击已经核对过的外部链接；签名更新与网页上线独立。

## 排队与恢复

- 一项任务固定客户、具体公众号、内容快照、用途和时间。实际发出操作前再校验帐号运营人权限、平台能力以及当前授权版本。同号排队串行，关闭工作台并不影响服务器继续定时工作。
- 成功顺序：上传本次封面 → 新增平台草稿 →（仅正式发布）提交并保存 publish_id → 查询结果，只有平台确认成功并给出 article_id 才显示已发布。审核拒绝不是发布；草稿只显示草稿编号。使用官方协议保留返回编号，不把大数字变成 JS 舍入后的值。
- 明确拒绝/已过期令牌可刷新原号；丢回执、进程在平台调用中断或不能确认副作用的写入，进入「需要核对」，不会自动重发。已受理任务只查原编号。撤销只停相应账号；重新授权同号后，未提交且仍合法的任务才可恢复。点击停用会取消未执行任务、保留核对记录，不等于在微信侧解除第三方授权，后者由账号管理员在微信后台操作。
- 停止写入：撤去试点或 `GEO_OFFICIAL_WECHAT_WRITES=0`，在所有进程受控重载。已传给平台的请求不能从本地撤回；先核对其回执再处理。旧通道不接管这些任务、不补发、不改投。源码回退与数据库恢复分开，不能恢复已撤销授权或覆盖真实平台回执。

## 自检与实号边界

`npm run test:official-accounts`；预构建候选可执行 `node_modules/.bin/tsx scripts/official-auth/wechat-http-smoke.mts /绝对路径/隔离候选目录`。测试将上游替换为文件内的协议响应并禁止外部 DNS，实际势途 HTTP 服务、凭证存储、队列、重启及结果页均使用候选真实代码。另见 `scripts/official-auth` 的存量核对和正式生产清单。无实号可继续开发，实号、生产签名、全量稳定性不能用本地自检替代。

官方规范：[授权流程](https://developers.weixin.qq.com/doc/oplatform/Third-party_Platforms/2.0/Before_Develop/Authorization_Process_Technical_Description.html) · [事件票据](https://developers.weixin.qq.com/doc/oplatform/Third-party_Platforms/2.0/Before_Develop/component_verify_ticket.html) · [新增草稿](https://developers.weixin.qq.com/doc/service/api/draftbox/draftmanage/api_draft_add.html) · [发布草稿](https://developers.weixin.qq.com/doc/service/api/public/api_freepublish_submit.html) · [发布状态查询](https://developers.weixin.qq.com/doc/service/api/public/api_freepublish_get.html) · [全网发布门槛](https://developers.weixin.qq.com/doc/oplatform/Third-party_Platforms/2.0/operation/thirdparty/publish.html)
