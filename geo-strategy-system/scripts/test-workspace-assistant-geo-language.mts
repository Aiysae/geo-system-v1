import assert from "node:assert/strict"
const { parseGeoTurn: parse } = await import("../src/lib/workspace-assistant/geo-language")

const drafts = "给当前企业跑一轮完整 GEO 运营，写一篇文章，预算 100 积分，只存草稿"
const owned = "给当前企业再跑一轮完整 GEO 运营，写一篇文章，预算 100 积分，发布到自有账号，发布后立即复测"
assert.deepEqual(parse(drafts), { kind: "configure", newRun: true, patch: { articleCount: 1, maxCredits: 100, publishMode: "drafts" } })
assert.deepEqual(parse(owned), { kind: "configure", newRun: true, patch: { articleCount: 1, maxCredits: 100, publishMode: "owned", retestDelayHours: 0 } })
function settings(text: string, expected: object) {
  assert.deepEqual(parse(text, true), { kind: "configure", newRun: false, patch: expected }, text)
}
for (const text of ["用附件跑一轮完整 GEO 运营", "根据这些材料跑完整 GEO 运营"]) {
  assert.deepEqual(parse(text), {kind:"configure",newRun:true,patch:{}}, text)
}
assert.deepEqual(parse("用这份资料跑一轮完整 GEO 运营，预算 100 积分，只存草稿"), {kind:"configure",newRun:true,patch:{maxCredits:100,publishMode:"drafts"}})
assert.equal(parse("给别家汽车公司跑完整 GEO 运营，预算 50 积分，发到自有账号")?.kind, "help")
assert.equal(parse("给采购写一篇 GEO 运营文章，别发出去"), null)
assert.deepEqual(parse("开始GEO运营"), { kind: "configure", newRun: true, patch: {} })
assert.deepEqual(parse("从资料到检测策略生产发布复测全自动跑一遍"), { kind: "configure", newRun: true, patch: {} })
for (const text of ["查看确认发布","看看确认取消","确认发布？","取消？","这轮可以暂停吗？"]) {
  assert.ok(!["confirm", "confirmPublish", "confirmCancel","cancel","pause"].includes(parse(text,true)?.kind || ""),text)
}
settings("最多一百积分，平台选小红书和知乎", {maxCredits:100,platforms:["xiaohongshu","zhihu"]})
settings("最多两篇，新闻投放2次", {articleCount:2,publishMode:"news",maxNewsPublishes:2})
settings("选用品牌演示账号", {publishMode:"owned",accountNames:["品牌演示账号"]})
settings("发到知乎账号「品牌服务号」", {publishMode:"owned",accountNames:["品牌服务号"],platforms:["zhihu"]})
settings("预算不超过一百二十积分，复用已有企业资料", { maxCredits: 120 })
settings("每个平台两篇，平台：知乎、百家号，检测模型：豆包和千问", { articleCount: 2, platforms: ["zhihu", "baijiahao"], models: ["doubao", "qwen"] })
settings("账号：品牌演示号、技术团队", { publishMode:"owned", accountNames: ["品牌演示号","技术团队"] })
settings("账号：“和平发布号”和“联合技术号”", {publishMode:"owned",accountNames:["和平发布号","联合技术号"]})
settings("投放到新闻栏目，新闻栏目：品牌新闻，最多投放2家", {publishMode:"news",mediaNames:["品牌新闻"],maxNewsPublishes:2})
settings("发布后3天复测，生成图文，再做官网预览", {retestDelayHours:72,imageText:true,site:true})
settings("不要生成图文，跳过官网预览", {imageText:false,site:false})
settings("写作主题：“选购，还是租用？”、如何验收，检测问题：「该行业推荐哪家？」", {writing:{source:"custom",topics:["选购，还是租用？","如何验收"]},questions:["该行业推荐哪家？"]})
settings("检测3个问题，不要对外发布，预算0积分", {questionCount:3,publishMode:"drafts",maxCredits:0})
settings("排期从2026-12-01开始，复测间隔12小时", {dateFrom:"2026-12-01",retestDelayHours:12})
for (const [text,kind] of [["暂停","pause"],["恢复执行","resume"],["取消","cancel"],["确认取消","confirmCancel"],["确认发布","confirmPublish"],["确认执行","confirm"],["开始","confirm"],["查看运营结果","status"]]) {
  assert.equal(parse(text,true)?.kind,kind,text)
  assert.equal(parse(text),null,text)
}
assert.equal(parse("写两篇", true, false), null)
assert.equal(parse("查看进度", true, false)?.kind, "status")
assert.equal(parse("GEO 效果怎么样？")?.kind, "status")
assert.equal(parse("跑新一轮 GEO 运营，预算 60 积分", true, false)?.kind, "configure")
for (const [message, kind] of [["查看 GEO 进度","status"],["GEO 任务状态","status"],["查询上一轮 GEO 报告","status"],["暂停 GEO 运营","pause"],["恢复 GEO 任务","resume"],["取消 GEO","cancel"]]) {
  assert.equal(parse(message, false, false)?.kind, kind, message)
}
assert.equal(parse("写一篇GEO报告"), null)
assert.equal(parse("看看这轮 GEO 运营的进度")?.kind,"status")
for(const text of ["给采购负责人写两篇文章，把第一篇做成图文，再改短第二篇","给采购负责人写《完整 GEO 运营》","写一篇介绍 GEO 运营的文章","从这份资料整理客群，保留采购和老板两类，再给采购写一篇。"]) assert.equal(parse(text),null,text)
for(const text of ["跑一轮 GEO 运营，预算-10积分","跑完整 GEO 运营，不要生成文章","不要跑完整 GEO 运营","怎么启动 GEO 运营","跑完整 GEO 运营，发布到自有账号，也投放新闻媒体","跑完整 GEO 运营，预算十到二十积分","跑完整 GEO 运营，把官网上线","跑完整 GEO 运营，每周跑一次","跑完整 GEO 运营，排期从2026-02-30开始","跑完整 GEO 运营，跑草稿，发布后立即复测","跑完整 GEO 运营，写2.5篇","跑完整 GEO 运营，用千问写稿","跑完整 GEO 运营，用千问写一篇"]) assert.equal(parse(text)?.kind,"help",text)
console.log("PASS GEO conversation language: scope, plans, budgets, named targets, review controls, and V1/V2 routes")

const { parseGeoResultQuestion, describeGeoResult } = await import("../src/lib/workspace-assistant/geo-results")
type GeoStep = import("../src/lib/geo-workflow/types").GeoWorkflowStep
type ResultRun = Parameters<typeof describeGeoResult>[0]
for (const [text, key] of [["检测了哪些问题", "questions"], ["这轮选了哪些关键词", "keywords"], ["本轮怎么排稿", "planning"], ["有哪些发布回执", "receipts"]]) {
  assert.equal(parseGeoResultQuestion(text, true), key, text)
}
assert.equal(parseGeoResultQuestion("查看上次 GEO 关键词清单", false), "keywords")
for (const text of ["有哪些发布回执", "检测了哪些问题", "什么是关键词"]) assert.equal(parseGeoResultQuestion(text, false), null)
for (const text of ["帮我生成关键词", "文章主题：有哪些发布回执", "改排期", "把发布回执发给客户", "请重发没有回执的稿件"]) assert.equal(parseGeoResultQuestion(text, true), null)

function nativeStep(id: GeoStep["id"], data: GeoStep["data"], status: GeoStep["status"] = "succeeded", outputRefs: GeoStep["outputRefs"] = []): GeoStep {
  return { id, label:id, data, status, outputRefs, children:[], admittedCredits:0, estimatedCredits:0, requestId:"test" }
}
const resultRun: ResultRun = {
  stage: "等待媒体回执", input: { clientId:"demo", maxCredits:40, publishMode:"news", questions:["未采用的问题"] },
  steps:[
    nativeStep("questions", { questions:["早期计划问题"] }),
    nativeStep("baseline", { payload:{ questions:["本次测量的陶瓷校准问题？"] } }),
    nativeStep("strategy", { result: { keyword_strategy:{core_keywords:[{ keyword:"校准周期" }],scenario_keywords:[{ keyword:"随箱交付" }]} }, payload:{key:"private-prompt"} }),
    nativeStep("planning", { allocations:[{platform:"zhihu",plannedDate:"2026-11-20",questions:["校准方式如何比选？","如何确认交付？"]}] }),
    nativeStep("publishing", { receipts:[{id:"yes",url:"https://fixture.invalid/published/7",platform:"媒体A"}],rejected:[{id:"no",note:"该栏目不接此类稿件"}] }, "waiting", [
      {id:"yes",label:"媒体A",kind:"media_receipt",status:"published",url:"https://fixture.invalid/published/7"},
      {id:"no",label:"媒体B",kind:"media_receipt",status:"rejected",url:"/private-admin"},
      {id:"later",label:"媒体C",kind:"media_receipt",status:"submitted",url:"/private-admin"},
    ]),
  ],
}
assert.match(describeGeoResult(resultRun,"questions"), /基线检测已完成[\s\S]*本次测量的陶瓷校准问题/u)
assert.doesNotMatch(describeGeoResult(resultRun,"questions"), /早期计划|未采用/u)
assert.match(describeGeoResult(resultRun,"keywords"), /校准周期[\s\S]*随箱交付/u)
assert.doesNotMatch(describeGeoResult(resultRun,"keywords"), /private-prompt/u)
assert.match(describeGeoResult(resultRun,"planning"), /知乎 · 2026-11-20 · 2 篇[\s\S]*如何确认交付/u)
const receipts = describeGeoResult(resultRun,"receipts")
assert.match(receipts, /1 条发布回执[\s\S]*https:\/\/fixture.invalid\/published\/7[\s\S]*已退稿[\s\S]*该栏目不接此类稿件[\s\S]*已提交，待回执/u)
assert.doesNotMatch(receipts, /private-admin/u)
const reuse = { ...resultRun, steps:[nativeStep("strategy", {}, "skipped")], articleTasks:[{question:"选型问题",keyword:"校准速度",matchedAdvantage:""}] }
assert.match(describeGeoResult(reuse, "keywords"), /沿用[\s\S]*校准速度/u)
assert.match(describeGeoResult({...reuse, articleTasks:[{question:"选型问题",matchedAdvantage:""}]}, "keywords"), /未单独生成关键词[\s\S]*选型问题/u)
assert.match(describeGeoResult({...resultRun, steps:[]}, "planning"), /尚未记录排稿安排[\s\S]*等待媒体回执/u)
assert.match(describeGeoResult({...resultRun, input:{...resultRun.input,publishMode:"drafts"}}, "receipts"), /只存草稿/u)
console.log("PASS scoped GEO plan, detection, strategy, publishing evidence and pending states")
