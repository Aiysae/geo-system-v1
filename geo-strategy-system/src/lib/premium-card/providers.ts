import "server-only"
import { z } from "zod"
import { getAiProviderRuntimeSetting, buildAiChatUrl } from "@/lib/ai-settings"
import { runCredentialPoolChat } from "@/lib/ai-credential-chat"
import { fail } from "./store"
import { shortSpeech } from "./media"
import type { Recap, Slide } from "./types"

export type Usage = { ownerUserId: string; operationId: string }
const line=(max:number)=>z.string().trim().min(1).max(max)
export const structure = z.object({ slides:z.array(z.object({title:line(45),bullets:z.array(line(80)).min(1).max(4)})).min(1).max(15) })
export const summary = z.object({summary:line(2000), decisions:z.array(line(360)).max(20), actions:z.array(line(360)).max(20)})
export type OfficeProvider = {
  transcribe: (wave:Buffer,usage:Usage)=>Promise<string>;
  slides: (title:string,brief:string,usage:Usage)=>Promise<Slide[]>;
  summarize: (title:string,text:string,usage:Usage)=>Promise<Recap>;
}
async function chat(system:string,user:string,usage:Usage) {
  const provider=await getAiProviderRuntimeSetting("qwen")
  return JSON.parse(await runCredentialPoolChat({vendor:"qwen",module:"question",model:process.env.PREMIUM_OFFICE_MODEL || "qwen-plus",
    legacy:{url:buildAiChatUrl(provider),apiKey:provider.apiKey,label:provider.label}, maxCredentialAttempts:1, waitTimeoutMs:2000, leaseSeconds:120,
    extraBody:{enable_search:false,enable_thinking:false},
    chat:{system,user,jsonMode:true,rawQuestionOnly:true,maxTokens:4000,timeoutSec:90,transportRetries:0,allowWebSearch:false,
      usageContext:{userId:usage.ownerUserId,task:"premium-office:"+usage.operationId}}}))
}
async function speechCall(path:string, init:RequestInit, usage:Usage) {
  const base=process.env.PREMIUM_SPEECH_BASE_URL?.replace(/\/+$/,""), key=process.env.PREMIUM_SPEECH_API_KEY
  if (!base || !key) fail(503,"尚未配置语音识别与播报服务。")
  const response=await fetch(base+path,{...init,method:"POST",redirect:"error",cache:"no-store",
    headers:{...init.headers,Authorization:"Bearer "+key,"X-Request-Id":usage.operationId},signal:AbortSignal.timeout(120_000)})
  if (!response.ok) fail(502,"语音供应商未完成本次处理。")
  return response
}
export async function transcribe(wave:Buffer,usage:Usage) {
  const form=new FormData()
  form.append("file",new Blob([new Uint8Array(wave)],{type:"audio/wav"}),"recording.wav")
  form.append("model",process.env.PREMIUM_ASR_MODEL || "whisper-1"); form.append("language","zh")
  const result=await (await speechCall("/audio/transcriptions",{body:form},usage)).json()
  if (typeof result.text!=="string" || result.text.length>64000 || result.text.includes("\0")) fail(502,"没有收到有效的转写结果。")
  return result.text.trim()
}
export async function synthesize(text:string,usage:Usage) {
  // Bound the spoken excerpt separately from the full written answer.
  const input=Array.from(text).slice(0,100).join("")
  const response=await speechCall("/audio/speech",{headers:{"Content-Type":"application/json"},
    body:JSON.stringify({model:process.env.PREMIUM_TTS_MODEL || "tts-1",voice:process.env.PREMIUM_TTS_VOICE || "alloy",input,response_format:"wav"})},usage)
  const r=response.body?.getReader()
  if (!r) fail(502,"没有收到可播放的答复。")
  const chunks:Buffer[]=[]; let size=0
  try { for (;;) {
    const {value,done}=await r.read(); if (done) break
    if ((size+=value.length)>4_000_000) { await r.cancel(); fail(502,"语音答复超出上限。") }
    chunks.push(Buffer.from(value))
  } } finally { r.releaseLock() }
  return shortSpeech(Buffer.concat(chunks,size),60)
}
export const officeProvider: OfficeProvider = { transcribe,
  slides:async(title,brief,u)=>structure.parse(await chat(
    '只用简报中明确的信息制作中文业务演示，按内容分为1至15页；每页标题最多45字、1至4条要点每条最多80字。不要虚构客户、数据或承诺。返回 JSON {"slides":[{"title":"标题","bullets":["要点"]}]}。',JSON.stringify({title,brief}),u)).slides,
  summarize:async(title,text,u)=>summary.parse(await chat(
    '仅按提供的转写或分段摘要制作会议复盘。不要补造决定、负责人或日期；没有明确决定和待办就返回空数组。摘要最多2000字。返回 JSON {"summary":"摘要","decisions":["明确的决定"],"actions":["待办、负责人及时间，未明确的留空"]}。',JSON.stringify({title,text}),u)),
}
