# 势途 GEO 桌面端

桌面端使用 Electron 承载线上势途 GEO 工作台。登录、客户数据、积分、AI 调用、长任务和历史报告仍以 ECS 服务端为唯一数据源，因此网页版和桌面版会始终使用同一份结果。

对外默认使用主站提供的免费 PWA 安装方式。Electron 安装包在完成 Apple Developer ID、公证和 Windows 商业代码签名之前，只作为折叠展示的原生内测包，不能替代 PWA 成为普通用户的默认入口。

## 安全边界

- 远程页面始终使用 `nodeIntegration: false`、`contextIsolation: true` 和渲染进程沙箱。
- 桌面端只允许 `https://shitugeo.top` 与开发环境的 localhost 在主窗口内导航。
- 预加载脚本只暴露系统通知、桌面中心、网络诊断和页面导航等经过参数校验的小范围接口。
- API Key、支付密钥、数据库密码与队列凭证不打包进客户端。
- 外部付款或帮助链接使用系统浏览器打开，可执行协议与带账号密码的 URL 会被拒绝。

## 本地开发

先启动网页项目：

```bash
npm run dev
```

再启动桌面端：

```bash
npm --prefix desktop install
npm run desktop:dev
```

## 验证与打包

```bash
npm run desktop:test
npm run desktop:test:smoke
SHITU_DESKTOP_INTERNAL_UNSIGNED=1 CSC_IDENTITY_AUTO_DISCOVERY=false npm --prefix desktop run build:mac -- --publish never --config.forceCodeSigning=false --config.dmg.sign=false
SHITU_DESKTOP_INTERNAL_UNSIGNED=1 CSC_IDENTITY_AUTO_DISCOVERY=false npm --prefix desktop run build:win -- --publish never --config.forceCodeSigning=false --config.win.signExecutable=false
```

以上命令从仓库根目录执行，仅生成本地内测包，默认输出到 `desktop/dist/`；可用 `--config.directories.output=/绝对路径` 指定独立证据目录。Windows 目标为 x64 应用和 NSIS 安装器，`signExecutable=false` 保留图标、版本信息和安全 fuse 配置，同时跳过商业代码签名。首次构建需要下载锁定版本的 Electron 和打包工具。

Windows 包的生成和静态校验不等于 Windows 运行验收；安装、首次启动、麦克风权限、卸载与重装仍需在 Windows 客户机验证。当前本地构建记录见 [Windows 安装包验证](windows-build-verification.md)。对外分发前应配置 Windows 代码签名证书与 Apple Developer ID，内部测试可先使用未签名、未公证安装包。

## 官网授权与更新（1.0.1 候选）

- 网页从服务端获得已批准平台的官方授权地址后，主工作台可调用受限的 `openOfficialAuthorization`：仅允许已登记的授权地址、身份范围与本产品线上回调，使用用户系统浏览器。浏览器密码、验证码和登录会话不传给桌面端；绑定状态由工作台从服务端读取。没有获批应用时不显示绑定成功。
- 正式安装版启动约 15 秒后及每 6 小时检查版本。发现更新只提醒；点击下载后才取包，可稍后或在下载失败后重试。下载就绪不会自动重启；用户确认安装且桌面文件下载已完成才请求重启。下载失败时，按已发现版本从产品固定的 GitHub Releases 仓库取得对应平台安装包；版本未知时仅打开官方最新发布页。开发版不请求更新源。
- 旧版 1.0.0 二进制不会被网页代码改写。正式新版不提供旧版查找的 `latest.yml` / `latest-mac.yml`，不替换旧的 GitHub Latest。网页仅对 1.0.0 客户端显示经过签名构建清单核验的新版本提醒，由用户点下载完成一次手动升级。升级后客户端走独立的 `consent` 正式更新渠道，继续要求点击下载、确认安装。
- 新渠道是正式渠道，不是预发布；`consent.yml` 和 `consent-mac.yml` 由官网同源接口校验并转向同版的已签名资产。发布候选未验证之前，网页不显示新版，不会自动下载。

## 发布与放行

Git 根目录的 `.github/workflows/desktop-release.yml` 是现有构建工作流。不得以产出安装包、进入 Release 或通过本地单测代替签名、Apple 公证及 Windows/macOS 已安装旧版的真实升级验收。本地 `--publish never` 不会上传；不要发布未签名候选。

正式构建默认强制代码签名；从 Windows 实际安装器核对有效 Authenticode 证书指纹（SHITU_DESKTOP_WINDOWS_SIGNER_SHA256），macOS 从 DMG 及更新用 ZIP 内的 .app 核对 Developer ID 团队（SHITU_DESKTOP_APPLE_TEAM_ID）和签名；ZIP 内应用在构建时查验公证票据，不进入更新清单的 DMG 在草稿发布前单独公证、装订并验证。发布流水线须先以 --publish never 构建和核验，再分发；无签名例外只用于非 CI 的本地检查，不是可发布版本。

发布负责人核对 tag、安装包和更新清单版本一致，校验两平台签名及 macOS 公证；在独立环境提供更新清单和对应包，先从 1.0.0 真机升级，再验证新客户端对下一测试版本执行“发现通知 → 稍后／手动下载 → 失败重试 → 用户确认重启”；核对用户历史、绑定和任务归属。正式分发须在候选验证完毕后单独进行。先把双平台已签名的草稿标为正式 Release，但显式保持 `--latest=false`，不更改 GitHub 的公开旧 Latest；再核对 `official-desktop.json` 只有新的 consent 清单，没有任何旧版更新清单。然后在生产 Web 配置经核验的稳定版号。不得把凭据写入更新源、安装包或日志。

正式版上架后才设置 Web 环境的 `GEO_DESKTOP_STABLE_VERSION`。Web 核对同版公开稳定 Release、双平台安装包与更新源的签名构建清单及发布资产摘要，再将入口标为正式；校验失败不把旧版包冒充正式包，保留 PWA。
