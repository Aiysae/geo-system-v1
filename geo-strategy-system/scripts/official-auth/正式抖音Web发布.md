# 正式部署：抖音网站应用视频投稿

**范围**：用户在抖音官网完成验证并回工作台确认。一个客户可分别绑定多个同名或不同名抖音账号。身份绑定不写平台；账号主动补授发布能力后，操作者选定目标账号、MP4（当前产品上限 16 MB）、文案和可见范围，确认后才入队。已提交不代表已审核或已公开。未实现：抖音图文、分片大视频、自动审核结果读取、全平台自动分发；这不影响现有手动官网或旧队列。

## 生产放行顺序
1. 在抖音开放平台确认同一个正式网站应用已获官网登录和「代替用户发布内容到抖音」能力，登记生产 HTTPS 回跳路径 `/api/publishing-official/callback`。由获授权运维录入私有服务端密钥；不中转平台验证码、不保存平台口令、不导入旧会话。
2. 设置 Node 24 绝对路径、发布树外单实例持久化目录（`official-auth` 目录权限 0700）、独立发布密钥。先备份原库并隔离验证恢复；旧授权和调度数据保留。以 Node 和 PM2 同一服务用户执行。反代及 APM 禁止记录 OAuth code、state、token 及上传请求体；反代保持现有 32 MB 上限。
3. 准备只含脱敏审批证据的私有文件（0600）。结构：`schema:1`、`provider:"douyin"`、`status:"approved_for_website_app"`、`appFingerprint`（SHA-256：字符串 `douyin:` 拼接 Client Key）、`origin`（正式 HTTPS Origin）、`scopes:["user_info","video.create.bind"]`、`checkedAt`（30 天内）、`evidence`（授权运维可回查的平台审批记录标识）。设置 `GEO_DOUYIN_APPROVAL_RECORD_FILE`、`GEO_OFFICIAL_DOUYIN_WRITES=1`、`GEO_OFFICIAL_ROLLOUT` 中抖音模式 `all`（保留公众号自己的规则），先按目标服务器环境运行 `"$GEO_WEB_NODE" --import tsx scripts/official-auth/douyin-ga-readiness.mts`。`NO_GO` 不发布。文件不是平台颁发的证书，也不能产生额外权限。
4. 平台开关通过后按项目 CI 发布，并从正式域只读核对首页、回跳无参页、登录后的权限开关。没有实号时不要求客户进行人工验收，不产生假回执；只报告离线/生产构建的具体验证结果。平台授权的每个真实账号由实际使用者按官网操作。
5. macOS/Windows 客户端签名、macOS 公证、旧安装升级和公开稳定更新源独立于 Web。用同一个版本标签的两个已签名构建生成 GitHub draft，核对两个升级源，再批准稳定发布。不要把未签名开发包或不带升级证据的包替换到正式下载入口。

## 失效和恢复
- token 接近到期时尝试通过平台续期；平台撤权、刷新失效后须使用原账号重新授权。不能承诺永不掉号。
- 尚未创建前可取消。提交响应丢失或进程在提交中断时标为「结果待核对」，不自动重发；先在抖音核对目标账号。被平台接受后保留回执，不虚报已公开。解除绑定不删除抖音已有作品。
- 出现错绑、重复或安全问题时立即关闭 `GEO_OFFICIAL_DOUYIN_WRITES` 或对应渠道；保全数据库与受控日志，未核对的投稿不得批量补发。回滚只恢复受控代码版本，不撤销平台已接受的操作；回滚前备份数据，按平台回执逐笔人工核对。

验证参考：[官方投稿能力](https://developer.open-douyin.com/docs/resource/zh-CN/dop/develop/openapi/video-management/douyin/create-video/video-create) · [官方上传协议](https://developer.open-douyin.com/docs/resource/zh-CN/dop/develop/openapi/video-management/douyin/create-video/upload-video) · [促发与撤回授权](https://developer.open-douyin.com/docs/resource/zh-CN/dop/develop/sdk/web-app/web/permission/)
