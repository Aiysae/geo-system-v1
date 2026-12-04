# 抖音网站应用 · 官网账号绑定与视频投稿

这是独立的官网通道，不迁移老账号库会话，也不使用旧队列。身份绑定只保存公开昵称、账号指纹、最近核验时间和服务端判定的客户归属。视频投稿另需平台和用户授权。用户在官网完成验证，随后由原客户工作台的发起人确认绑定。移除只移除工作台记录；取消平台授权请在抖音官方账号授权管理中操作。

**开通条件**：抖音网站应用审核及 user_info 能力已经落实；正式 Web 进程运行显式固定的 Node 24 并提供 node:sqlite；单机或所有实例访问同一受支持的事务存储。此版本使用本机 SQLite，不能把多个主机各自的库当同一个服务。缺少配置、未开放客户或缺少运行时均不允许新建或重授。

| 服务端配置 | 要求 |
|---|---|
| GEO_DOUYIN_CLIENT_KEY / GEO_DOUYIN_CLIENT_SECRET | 平台核准的同一个网站应用。不要写在源码、前端或日志中。 |
| GEO_DOUYIN_REDIRECT_URI | 应用后台登记的完整 HTTPS 地址，固定路径 /api/publishing-official/callback，无查询字符串、片段。若已有 PUBLIC_APP_URL / NEXT_PUBLIC_APP_URL，域及端口须一致。 |
| GEO_OFFICIAL_ROLLOUT | 由部署端配置。默认关闭；按平台、数据归属人和客户组合试点。停止开放后仍可按照权限查看／移除旧记录，不会接受新的身份确认。 |
| GEO_OFFICIAL_AUTH_DATA_DIR | 可选持久数据根目录；否则使用 LOCAL_PUBLISHER_DATA_DIR，或生产默认根 /var/lib/geo-system/local-publishing。子目录 official-auth/identities.sqlite；目录仅供服务用户；备份使用一致性 SQLite 快照，不要只复制正在写入的主文件。 |

更新环境配置后重新加载 Web 进程。不得使用 NEXT_PUBLIC_ 命名授权密钥。**上线前**对 Web、反代、CDN、APM 禁止记录回调查询参数及外发凭证请求体。回调结果返回 303 至不含授权码和 state 的页面；确认和移除都要求 GEO 登录、执行反馈编辑和客户管理两种权限及同源请求。客户专属只读账号不能管理绑定。只在服务端向固定官网域名交换一次授权码并核对身份。身份绑定不保存 token；独立的 `video.create.bind` 同意后，服务端只在确认同一账号时加密保留可刷新凭据。绑定记录是历史核验结果，不等于实时在线状态。正式开关、操作和回滚见 [抖音部署手册](../../../scripts/official-auth/正式抖音Web发布.md)。

数据隔离：每个账号按应用＋平台身份去重，其他客户不能通过再绑定接管。未增加跨客户委托共享关系。待确认请求按操作者、客户和发起的团队空间隔离；账号列表按客户和实际反馈模块权限读取。授权请求 10 分钟内有效；一位操作者在同一客户工作区最多暂存 12 条请求，数据归属人最多 100 条官方身份记录。它们是系统容量限制，不是平台的账号数量承诺。

计量：official_attempts 每个有效发起请求一行，不包含第三方账号、客户、操作人、凭据。只有明确取消/拒绝标记为 cancelled/denied；失败或过期未确认不得从分母中排除。数据库打开及持续使用期间按访问惰性清理 90 天以前的计量数据。长期停用的库依运维保留策略单独清理。不以该表推断 7 天“掉号率”（身份绑定不持有持续授权凭据，视频授权另有到期和失效事件）。

本地复核（一次性临时库、固定上游替身，不连接真实账号）：
```sh
node --conditions=react-server --import tsx --test src/lib/publishing-official/official.test.ts
```

[获取授权码](https://developer.open-douyin.com/docs/resource/zh-CN/dop/develop/openapi/account-permission/) · [服务端获取访问令牌](https://developer.open-douyin.com/docs/resource/zh-CN/dop/develop/openapi/account-permission/get-access-token/) · [用户公开信息](https://developer.open-douyin.com/docs/resource/zh-CN/dop/develop/openapi/account-permission/get-account-open-info)
