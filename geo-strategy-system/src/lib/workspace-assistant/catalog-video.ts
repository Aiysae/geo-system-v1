import "server-only"
import { reconcileVideoItemWithJob } from "@/lib/video-production/access"
import { listVideoProductionItems, toPublicVideoProductionItem } from "@/lib/video-production/store"
import type { AssistantScope } from "./store"

export async function conversationVideos(scope:AssistantScope, batchId?:string) {
  const items = await listVideoProductionItems(scope.ownerId,scope.clientId,batchId)
  return Promise.all(items.filter(item => item.teamId === scope.teamId).map(async item => toPublicVideoProductionItem(await reconcileVideoItemWithJob(item))))
}
export async function videoBatchResult(scope:AssistantScope,batchId:string) {
  const items = await conversationVideos(scope,batchId)
  if (!items.length) return {done:true,text:"当前企业没有这项视频生产批次。"}
  const done = items.every(item => ["succeeded","failed","cancelled"].includes(item.status))
  const completed = items.filter(item => item.status === "succeeded").length
  const lines = ["视频文案与配图 · 已完成 " + completed + "/" + items.length + " 项"]
  for (const item of items) {
    lines.push([item.script?.title || item.question, item.stage || {queued:"排队中",running:"生成中",succeeded:"完成",cancelled:"已停止",failed:"生成失败"}[item.status], item.error,item.id].filter(Boolean).join(" · "))
    if (done && item.script) lines.push(...item.script.segments.map(segment => [segment.screenText,segment.voiceover].filter(Boolean).join(" · ")))
  }
  return {done,text:lines.join("\n").slice(0,14000)}
}
