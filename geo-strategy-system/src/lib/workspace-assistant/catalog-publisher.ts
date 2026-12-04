import "server-only"
import { publishingService } from "@/lib/local-publishing/service"
import type { PublishingSnapshot, PublishingTask } from "@/lib/local-publishing/types"
import type { AgentActionName } from "@/types/agent"
import type { AssistantScope } from "./store"
import { resultObject } from "./catalog-result"

type Input = Record<string, unknown>
const outside = () => Object.assign(new Error("所选对象不在本人的个人发布库或当前企业的可选记录中，请重新查询并选择。"),{name:"CLIENT_ACCESS_DENIED"})
const terminal = new Set(["published", "draft", "failed", "cancelled", "rejected"])
const operationNames: Record<string,string> = {
  state:"查看个人发布库", "article.get":"读取发布稿正文", "article.save":"保存发布稿", "account.add":"添加发布账号",
  "account.remove":"删除发布账号", "account.logout":"退出平台账号", "account.group":"修改账号分组", "login.close":"关闭登录界面",
  "login.verify":"验证平台登录", "batch.create":"提交分发批次", "batch.preflight":"检查分发条件", "batch.draft.save":"保存分发方案",
  "batch.draft.delete":"删除分发方案", "queue.pause":"修改个人队列状态", "task.action":"处理平台任务", "task.url":"登记任务链接",
}
export function isPublisherAction(action: AgentActionName, input: Input) {
  return action.startsWith("publishing.local.") || action === "publishing.production.import" && input.kind === "current"
}
function selected<T extends {id:string}>(items:T[], id:unknown) {
  const item = items.find(row => row.id === id)
  if (!item) throw outside()
  return item
}
async function geoAsset(scope:AssistantScope, id:string) {
  const {getOwnedArticleMediaAsset} = await import("@/lib/article-media/assets")
  const asset = await getOwnedArticleMediaAsset(id,scope.userId)
  if (!asset || asset.clientId !== scope.clientId) throw outside()
  if (asset.batchId) {
    const {getOwnedStoredArticleBatch} = await import("@/lib/article-batches/store")
    const batch = await getOwnedStoredArticleBatch(asset.batchId,scope.userId)
    if (!batch || batch.clientId !== scope.clientId || batch.teamId) throw outside()
  }
  return asset
}
function currentTask(scope:AssistantScope, task:PublishingTask) {
  return task.client_id === scope.clientId && (task.team_id || undefined) === scope.teamId
}
async function scopedArticles(scope:AssistantScope, snapshot:PublishingSnapshot) {
  const foreign = new Set(snapshot.tasks.filter(task => !currentTask(scope,task) && (task.client_id || task.team_id)).map(task => task.article_id))
  const candidates = snapshot.articles.filter(article => {
    const source = article.metadata?.source
    return !foreign.has(article.id) && (source?.clientId ? source.clientId === scope.clientId : snapshot.tasks.length < 500)
  })
  const valid = await Promise.all(candidates.map(async article => {
    const source = article.metadata?.source
    if (source?.batchId) {
      const {getOwnedStoredArticleBatch} = await import("@/lib/article-batches/store")
      const batch = await getOwnedStoredArticleBatch(source.batchId,scope.userId)
      return batch?.clientId === scope.clientId && !batch.teamId
    }
    if (source?.variant === "imageText" && source.itemId) {
      const {getImageTextItem} = await import("@/lib/image-text/store")
      const item = await getImageTextItem(source.itemId)
      return item?.dataOwnerUserId === scope.ownerId && item.clientId === scope.clientId && !item.teamId
    }
    return true
  }))
  return candidates.filter((_,index) => valid[index])
}

export async function preparePublisher(scope:AssistantScope, action:AgentActionName, parsed:Input):Promise<{
  payload:Input; summary:string; data?:Input
}> {
  const operation = String(parsed.operation || "")
  const payload = {...parsed}
  if (scope.teamId || scope.userId !== scope.ownerId) {
    if (action === "publishing.local.read" && operation === "state") {
      const {nativeReceipts} = await import("./native-receipts")
      return {payload,summary:"查看当前企业发布记录",data:{text:await nativeReceipts(scope,"owned")}}
    }
    throw new Error("个人发布库由本人账号管理。当前团队可在对话中查询本企业的发布回执，也可以选择本企业的生产作品进行导入。")
  }
  const service = publishingService()
  const snapshot = await service.request(scope.userId,"state") as PublishingSnapshot
  const articles = await scopedArticles(scope,snapshot)
  const articleIds = new Set(articles.map(row => row.id))
  const drafts = snapshot.drafts.filter(draft => draft.payload.articleIds.every(id => articleIds.has(id)))
  const tasks = snapshot.tasks.filter(task => currentTask(scope,task))
  if (action === "publishing.local.read" && operation === "state") {
    const {accounts,assets} = snapshot
    const choices = [
      ...accounts.map(row => ({id:row.id,label:row.label,field:"accountIds"})), ...articles.map(row => ({id:row.id,label:row.title,field:"articleIds"})),
      ...drafts.map(row => ({id:row.id,label:row.name,field:"draftId"})), ...tasks.map(row => ({id:row.id,label:row.title,field:"taskId"})),
      ...assets.map(row => ({id:row.id,label:row.name,field:"assetIds"})),
    ].slice(0,30)
    const lines = ["个人发布库 · 当前企业的稿件和发布任务", ...choices.map((row,i) => {
      const type = {accountIds:"账号",articleIds:"稿件",draftId:"方案",taskId:"任务",assetIds:"素材"}[row.field]
      const account = row.field === "accountIds" ? accounts.find(a => a.id === row.id) : undefined
      const task = row.field === "taskId" ? tasks.find(t => t.id === row.id) : undefined
      return `${i+1}. ${type} · ${row.label}${account ? ` · ${account.platform} · ${account.group_name || '未分组'} · ${account.state}` : task ? ` · ${task.state}` : ''} · ${row.id}`
    })]
    if (!choices.length) lines.push("目前没有可选记录。")
    return {payload,summary:lines[0],data:{text:lines.join("\n"),choices}}
  }
  const nested = {...resultObject(parsed.input)}
  if ((nested.clientId != null && scope.clientId !== nested.clientId) || nested.teamId) throw outside()
  const id = parsed.id ?? nested.id
  const summary = ["个人发布库", operationNames[operation] || (action === "publishing.production.import" ? "导入正文" : "导入发布素材")]
  if (action === "publishing.production.import" || operation === "article.save") {
    const source = operation === "article.save" ? nested : parsed
    const metadata = resultObject(source.metadata)
    const body = JSON.stringify([metadata,source.markdown])
    for (const [,assetId] of body.matchAll(/\/api\/article-generation\/assets\/(amia_[a-f0-9]{32})\/content/gu)) await geoAsset(scope,assetId)
    for (const [,assetId] of body.matchAll(/local-asset:([a-zA-Z0-9_-]+)/gu)) selected(snapshot.assets,assetId)
    if (metadata.coverAssetId) selected(snapshot.assets,metadata.coverAssetId)
    if (Array.isArray(metadata.assetIds)) for (const assetId of metadata.assetIds) selected(snapshot.assets,assetId)
    if (operation === "article.save") {
      if (id) summary.push(selected(articles,id).title)
      nested.metadata = {...metadata,source:{kind:"file",id:"tutu:" + parsed.requestId,version:String(parsed.requestId),name:nested.title,clientId:scope.clientId}}
    }
    if (source.title) summary.push(String(source.title))
  } else if (action === "publishing.local.asset.import") {
    summary.push((await geoAsset(scope,String(parsed.assetId))).originalName)
  } else if (operation === "article.get") {
    summary.push(selected(articles,id).title)
  } else if (operation === "account.add") {
    const platform = selected(snapshot.platforms,nested.platform)
    if (!platform.login) throw new Error("该平台尚未接入账号登录。")
    summary.push(platform.name, String(nested.label || ""))
  } else if (operation.startsWith("account.") || operation.startsWith("login.")) {
    const account = selected(snapshot.accounts,id)
    summary.push(account.label,account.platform)
    if (["login.open","login.interact","login.snapshot"].includes(operation)) throw new Error(`请在独立分发选择「${account.label}」，用平台登录窗口完成扫码、口令或验证码；完成后可以在这里验证账号登录。`)
    if (["account.remove","account.logout"].includes(operation) && (snapshot.tasks.length >= 500 || snapshot.tasks.some(t => t.account_id === id && !currentTask(scope,t) && !terminal.has(t.state))))
      throw new Error("该账号还关联其他企业任务或较早的发布记录。请在个人发布库核对账号的全部任务后处理。")
    if (operation === "account.group") summary.push("分组「" + String(nested.groupName || "未分组") + "」")
  } else if (operation.startsWith("batch.")) {
    if (operation === "batch.draft.delete" || id) summary.push(selected(drafts,id).name)
    if (operation !== "batch.draft.delete") {
      if (!Array.isArray(nested.accountIds) || !nested.accountIds.length || !Array.isArray(nested.articleIds) || !nested.articleIds.length)
        throw new Error("请先查询个人发布库，选择要分发的稿件和账号。")
      const accounts = nested.accountIds.map(id => selected(snapshot.accounts,id))
      const content = nested.articleIds.map(id => selected(articles,id))
      summary.push("稿件「" + content.map(a => a.title + "（第 " + a.version + " 版）").join("、") + "」", "账号「" + accounts.map(a => a.label).join("、") + "」")
      if (operation === "batch.create" || operation === "batch.preflight") {
        if (!["publish","draft"].includes(String(nested.mode))) throw new Error("请指定存为平台草稿或对外发布。")
        summary.push(nested.mode === "publish" ? "对外正式发布" : "存为平台草稿")
        if (operation === "batch.create") {
          const check = resultObject(await service.request(scope.userId,"batch.preflight",nested))
          if (!check.ok) throw new Error(String(resultObject(Array.isArray(check.errors) && check.errors[0]).message || "分发条件尚未通过。"))
          nested.requestKey = parsed.requestId
        }
      }
      nested.clientId = scope.clientId
      delete nested.teamId
    }
  } else if (operation.startsWith("task.")) {
    const task = selected(tasks,id)
    summary.push(task.title,task.account_name,task.mode === "publish" ? "对外发布任务" : "平台草稿任务",String(nested.action || nested.url || ""))
  } else if (operation === "queue.pause") {
    throw new Error("暂停或恢复会同时改变个人账号下所有企业的队列。请在独立分发的个人队列处理；在这里可以处理当前企业的单项任务。")
  }
  if (action === "publishing.local.run") payload.input = nested
  return {payload,summary:summary.filter(Boolean).join(" · ")}
}

export async function publisherBatch(scope:AssistantScope, requestId:string) {
  if (scope.teamId || scope.ownerId !== scope.userId) throw outside()
  const result = await publishingService().request(scope.userId,"batch.lookup",{requestKey:requestId}) as {tasks:PublishingTask[]}|null
  if (!result?.tasks.length || !result.tasks.every(t => currentTask(scope,t))) return {done:true,text:"当前企业没有这项分发任务。"}
  return {done:result.tasks.every(t => terminal.has(t.state)),text:result.tasks.map(t => [t.title,t.account_name,t.state,t.message,t.remote_url].filter(Boolean).join(" · ")).join("\n")}
}
