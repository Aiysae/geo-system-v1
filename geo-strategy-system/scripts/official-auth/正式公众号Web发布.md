# 公众号图文正式 Web 开放

这份执行说明只覆盖有批准能力的微信公众号图文。抖音之前的接入只核验身份，不因为本项通过而具备代发；桌面签名发布另走双端流程。没有批准时不要把候选当正式版。核验在后台进行，不要求用户提供测试号或见证。

## 顺序不能颠倒

1. **先准备，不开放写入。** 用同一基准构建 Web：GitHub Actions Node 24；ECS 的 GEO_WEB_NODE 指向经过确认的本机 Node 24 绝对 bin/node。现有独立分发进程的 LOCAL_PUBLISHER_NODE 不代替 Web 的运行时。留存旧版本、数据一致性备份和回退点。先在独立发布目录运行构建和生产型自检；工作区源码包默认不带任何生产环境、队列或签名。
2. **只开后台配置。** 微信开放平台核实同一第三方应用完成全网发布，已开素材/草稿和发布相关权限。持久目录和加密密钥与发布目录分开，专用子目录仅部署帐号可读写。先保留写入关闭，接通 HTTPS 回跳和事件接收，检查已收到对应应用的真实签名票据。旧版对原客户照常运行，未获授权的媒体账号仍不能发。
3. **正式放行，不走试点名单。** 运营/运维根据微信控制台在受保护路径写入审批核对记录，字段 schema=1、provider=wechat、appId、status=full_network_approved、origin、categories、checkedAt、evidence（控制台核对记录引用；不得含密钥）。预检中的生产候选配置用 GEO_OFFICIAL_ROLLOUT 的 wechat:all、GEO_OFFICIAL_WECHAT_WRITES=1。发布树以外的审批文件不得组或全局可写。
4. **同一目标机器执行只读预检，再切面向所有符合条件的客户。** 用 GEO_WEB_NODE 对应二进制运行 `"$GEO_WEB_NODE" --import tsx scripts/official-auth/wechat-ga-readiness.mts`。NO_GO 则不上正式路径；PROMOTABLE 是现有配置、审批记录和票据齐备，不是实号发布认证，不自动更改环境或推送版本。真实应用的管理员仍按官方流程授权其账号。
5. **发布后复核状态，不安排测试号验收。** 从公网核对正确入口、匿名权限边界与 Web/桌面更新状态。作为日常使用持续记录提交和回执；遭遇跨客户、错发、重复发、伪回执即停新写入，保留原提交核对记录。不要用非本人的真实账号做演示。回退不能撤销已经被平台受理的提交，也不转到旧通道补发。

本项与 `release-check.mjs` 所做全项目、平台和桌面版本的签收核对分开。生产签名与旧版本真实升级不因为 Web 通过而自动完成。原有传统 ECS 工作流的 rsync 不是原子发布；正式切换请使用独立发布目录及已验证的恢复路径，再切换进程。

[微信第三方平台全网发布规则](https://developers.weixin.qq.com/doc/oplatform/Third-party_Platforms/2.0/operation/thirdparty/publish.html) · [Node.js SQLite](https://nodejs.org/docs/latest-v24.x/api/sqlite.html)
