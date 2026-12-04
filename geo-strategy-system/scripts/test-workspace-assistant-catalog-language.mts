import assert from "node:assert/strict"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import type { CatalogContext, CatalogIntent } from "../src/lib/workspace-assistant/catalog-language"

const dir = await mkdtemp(path.join(tmpdir(), "tutu-catalog-language-"))
Object.assign(process.env,{DATABASE_URL:"",WORKSPACE_STORE:"file",TEAM_STORE:"file",KV_BACKEND:"file",LOCAL_KV_FILE:path.join(dir,"kv.json"),WORKSPACE_FILE:path.join(dir,"workspace.json"),TEAM_FILE:path.join(dir,"team.json")})
try {
  const { createWorkspaceClient } = await import("../src/lib/workspace-store")
  const { catalogDefinitions, localCatalogAction, shortCatalogTitle } = await import("../src/lib/workspace-assistant/catalog-routing")
  const { parseCatalogRequest, isCatalogSpecific } = await import("../src/lib/workspace-assistant/catalog-language")
  const { userId, clientId } = {userId:"catalog-qa",clientId:"tutu-language"}
  const scope = {userId, ownerId:userId, billingUserId:userId,clientId}
  await createWorkspaceClient(userId,{id:clientId, name:"验收设备",industry:"精密检测仪器",website:"https://brand.example.com"})
  for (const definition of catalogDefinitions) {
    assert.equal(localCatalogAction(shortCatalogTitle(definition.title)),definition.name,definition.title)
  }
  const offline = async () => ({})
  const parse = (text:string,context?:CatalogContext) => parseCatalogRequest(scope,text,context,offline)
  const plan = async (text:string,context?:CatalogContext) => {
    const parsed = await parse(text,context)
    assert.ok(parsed && !("question" in parsed),JSON.stringify({text,parsed}))
    return parsed as CatalogIntent
  }
  const question = async (text:string,context?:CatalogContext) => {
    const parsed = await parse(text,context)
    assert.ok(parsed && "question" in parsed,JSON.stringify({text,parsed}))
    return parsed
  }
  assert.equal((await plan("只给我们的官网做一次诊断")).input.website,"https://brand.example.com")
  assert.equal((await plan("给这个客户运行独立调研")).input.industry,"精密检测仪器")
  assert.equal((await plan("评估这个品牌的 GEO 优化难度")).input.targetBrand,"验收设备")
  assert.equal((await plan("官网诊断需要多少积分？")).estimateOnly,true)
  for (const m of ["你能不能给我做官网诊断？","暂时不要做官网诊断","如果生成诊断报告怎么样？"])
    assert.equal((await question(m)).action,undefined,m)
  for (const m of ["给采购负责人写两篇文章，把第一篇做成图文，再改短第二篇","写一篇关于诊断官网的文章","写一篇《官网诊断》","上一轮运营用了哪些检测问题","你是谁？"]) {
    assert.equal(isCatalogSpecific(m),false,m)
    assert.equal(await parse(m),undefined,m)
  }
  const p = await question("给我做一个PPT")
  assert.equal(p.action,"office.presentation.create")
  assert.equal(p.field,"title")
  const contentPrompt = await question("实验室采购指南",{pending:{action:p.action!,input:p.input!,field:p.field}})
  assert.equal(contentPrompt.field,"brief")
  const deck = await plan("面向采购主管，说明校准和验收流程，共六页",{pending:{action:p.action!,input:contentPrompt.input!,field:contentPrompt.field}})
  assert.deepEqual(deck.input,{title:"实验室采购指南",brief:"面向采购主管，说明校准和验收流程，共六页"})
  const qs = await plan("生成三个检测问题")
  assert.equal(qs.input.brand,"验收设备")
  assert.equal(qs.input.count,3)
  assert.equal((await plan("生成上个月的月报")).input.type,"monthly")
  const video = await plan("给我写一条关于如何校准仪器的短视频脚本")
  assert.deepEqual(video.input.questions,[{question:"如何校准仪器"}])
  const candidates = [{id:"34d55a16-d2cb-414e-88a9-23dee7af1dda",label:"订单甲",field:"orderId"},{id:"1ab5ed36-9472-4852-ac0e-4d5e73c5f8cd",label:"订单乙",field:"orderId"}]
  const pick = await question("查看指定媒体订单")
  assert.equal(pick.field,"orderId")
  const pending = {action:pick.action!,input:pick.input!,field:pick.field}
  assert.equal((await plan("选第二个",{pending,choices:candidates})).input.orderId,candidates[1].id)
  assert.equal((await plan("订单甲",{pending,choices:candidates})).input.orderId,candidates[0].id)
  assert.equal((await question("选第二个",{pending,choices:candidates.map(c => ({...c,field:"planId"}))})).field,"orderId")
  const fake = await parseCatalogRequest(scope,"选第二个",{pending,choices:[]},async()=>({input:{orderId:candidates[0].id,clientId:"other"}}))
  assert.ok(fake && "question" in fake && fake.field==="orderId")
  const found = await plan("把官网域名绑定到 geo.example.com".replace("把官网域名绑定到","绑定官网域名"))
  assert.equal(found.input.hostname,"geo.example.com")
  const fresh = await parseCatalogRequest(scope,"帮我看看这家企业网站的 AI 可读性",{},async (sys) =>
    sys.includes("目录") ? {action:"diagnosis.run"} : {input:{clientId:"other",ownerUserId:"other",website:"https://invented.example.com"}})
  assert.ok(fresh && "question" in fresh) // A read-only question cannot turn into a new paid diagnostic.
  const upload = await plan("把新关键词导入品牌词库：精密测量、光谱仪")
  assert.equal(upload.input.text,"精密测量\n光谱仪")
  const at = await question("给我做一张员工名片")
  assert.equal(at.field,"name")
  const rn = await question("王丽",{pending:{action:at.action!,input:at.input!,field:at.field}})
  assert.equal(rn.field,"role")
  assert.equal((await plan("采购主管",{pending:{action:rn.action!,input:rn.input!,field:rn.field}})).input.role,"采购主管")
  const acc = {id:"acct_fixture_1",label:"品牌公众号",field:"accountId"}
  const grouping = await plan("给品牌公众号这个发布账号分组为自有媒体",{choices:[acc]})
  assert.deepEqual(grouping.input,{operation:"account.group",input:{id:acc.id,groupName:"自有媒体"}})
  const distribution = await plan("把第一篇文章发布到第二个账号",{choices:[{id:"article_one",label:"第一款仪器",field:"articleId"},{id:"acc_one",label:"一号店",field:"accountId"},{id:"acc_two",label:"二号店",field:"accountId"}]})
  assert.deepEqual(distribution.input,{operation:"batch.create",input:{articleIds:["article_one"],accountIds:["acc_two"],mode:"publish"}})
  console.log("PASS all "+catalogDefinitions.length+" registered Chinese action titles, enterprise defaults, quotes, clarification, bound ordinal selections and natural-language inputs")
} finally {await rm(dir,{recursive:true,force:true})}
