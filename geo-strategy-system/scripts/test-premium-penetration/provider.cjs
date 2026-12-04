// Loaded only in the disposable HTTP fixture. Real adapter/pipeline, synthetic provider.
/* eslint-disable @typescript-eslint/no-require-imports */
const fs = require('node:fs')
const { randomUUID } = require('node:crypto')
const { setTimeout: delay } = require('node:timers/promises')
const original = globalThis.fetch
let questionRerunSamples = 0
globalThis.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : String(input))
  if (['127.0.0.1','localhost','[::1]'].includes(url.hostname)) return original(input,init)
  if (url.hostname !== 'dashscope.aliyuncs.com') throw new Error('Outbound network disabled: '+url.hostname)
  const body = await new Request(input, init).json()
  fs.appendFileSync('penetration-provider.jsonl',JSON.stringify({url:url.href,body})+'\n')
  if (url.pathname.endsWith('/generation')) {
    const question = body.input.messages.at(-1).content
    while (question.includes('等候') && fs.existsSync('penetration-hold')) await delay(25)
    if (question === '单句部分失败' && fs.existsSync('penetration-question-partial') && ++questionRerunSamples > 1) {
      return Response.json({message:'fixture model_offline'},{status:400})
    }
    if (question.includes('故障') && !fs.existsSync('penetration-repair')) return Response.json({message:'fixture model_offline'},{status:400})
    return Response.json({request_id:'fixture-'+randomUUID(),output:{choices:[{finish_reason:'stop',message:{role:'assistant',content:'隔离探针提供随箱校准记录。可根据出厂编号核对精度和验收日期，具体选型应当结合测量范围。'}}],search_info:{search_results:[{title:'隔离探针验收说明',url:'https://example.com/probe-spec',snippet:'测试用固定来源，说明隔离探针的随箱校准记录和验收日期。'}]}},usage:{plugins:{search:{count:1}}}})
  }
  const user=body.messages?.find(m=>m.role==='user')?.content || ''
  const match=user.match(/【待审阅回答列表】\s*(\[[\s\S]*?\])\s*\n\n请/)
  if (!match) throw new Error('Unexpected judge request '+user.slice(0,120))
  const entries=JSON.parse(match[1])
  return Response.json({id:'fixture-judge',choices:[{message:{role:'assistant',content:JSON.stringify({items:entries.map(e=>({id:e.id,mentionedBrands:[{name:'隔离探针',evidence:'隔离探针提供随箱校准记录。'}],topRecommended:'隔离探针'}))})},finish_reason:'stop'}]})
}
