// The main process owns the updater; renderers can only request named actions.
function createUpdateController({ updater, enabled, emit, notify }) {
  let state = { status: "idle", message: "尚未检查更新" }
  let version = "", lastNotified = "", confirming = false
  updater.autoDownload = false
  updater.autoInstallOnAppQuit = false
  const set = (status, message, extra = {}) => {
    state = { status, message, ...extra }
    emit(state)
    return state
  }
  function error(action) {
    if (action === "install") return set("error", "未能安装更新，请重试或打开官方下载。", { action: "install", version })
    if (action === "download") return set("error", "下载未完成，请检查网络后重试。", { action: "download", version })
    return set("error", "未能取得新版本信息，请检查网络后重试。", { action: "check" })
  }
  updater.on("checking-for-update", () => set("checking", "正在检查新版本"))
  updater.on("update-available", info => {
    version = String(info.version)
    set("available", `发现新版本 ${version}，可立即下载或稍后处理。`, { version })
    if (lastNotified !== version) { lastNotified = version; notify("available", version) }
  })
  updater.on("update-not-available", () => { version = ""; set("current", "当前已是最新版本") })
  updater.on("download-progress", p => {
    if (state.status !== "downloading") return
    const percent = Math.max(0, Math.min(100, Math.round(Number(p.percent) || 0)))
    set("downloading", `正在下载 ${version} · ${percent}%`, { version, percent })
  })
  updater.on("update-downloaded", info => {
    if (state.status !== "downloading") return
    version = String(info.version)
    set("ready", `${version} 已下载，可在方便时重启安装。`, { version })
    notify("ready", version)
  })
  updater.on("error", () => error(state.status === "installing" ? "install"
    : state.status === "downloading" ? "download" : state.action || "check"))
  return {
    get: () => state,
    async check({ background = false } = {}) {
      if (!enabled) return set("development", "开发版不检查在线更新")
      if (confirming || ["checking","downloading","ready","installing"].includes(state.status)) return state
      if (background && (state.status === "available" || state.action === "download" || state.action === "install")) return state
      set("checking", "正在检查新版本")
      try { await updater.checkForUpdates() } catch { error("check") }
      return state
    },
    later() {
      if (state.status === "available") return set("deferred", `已暂缓下载 ${version}，可随时在此继续。`, { version })
      return state
    },
    async download() {
      if (!enabled || (!["available","deferred"].includes(state.status) && state.action !== "download")) return state
      set("downloading", `准备下载 ${version}`, { version, percent: 0 })
      try { await updater.downloadUpdate() } catch { error("download") }
      return state
    },
    async install(ask, install) {
      if (!enabled || confirming || (state.status !== "ready" && state.action !== "install")) return state
      confirming = true
      try {
        if (await ask()) {
          set("installing", "正在重启并安装更新", { version })
          try { install() } catch { error("install") }
        }
      } finally { confirming = false }
      return state
    },
  }
}
module.exports = { createUpdateController }
