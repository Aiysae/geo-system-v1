// Only the copied Next fixture uses these local provider responses. No outbound fetch.
/* eslint-disable @typescript-eslint/no-require-imports -- Node --require preload. */
const fs = require('node:fs')
const https = require('node:https')
const { EventEmitter } = require('node:events')
const { Readable } = require('node:stream')
const { draft } = require('./article-fixture.cjs')
const pages = ['随箱校准记录', '仪器验收指南', '采购方交接清单', '探针型号对照']
const sources = pages.map((label, i) => ({
  title: '隔离探针 · ' + label,
  url: 'https://198.18.0.' + (21 + i % 2) + '/fixture/' + (i + 1),
}))
const excerpt = '隔离探针的仪器交接记录包含产品型号、出厂批号、校准日期、参考值及复核人。采购方可逐项核对随箱资料，并在安装前记录差异。每份文件都给出独立编码，便于按设备检索并追溯原始校准记录。'
const report = (name, detail) => fs.appendFileSync('billing-provider.jsonl', JSON.stringify({name, ...detail}) + '\n')
const originalRequest = https.request
https.request = function(input, options, callback) {
  if (!(input instanceof URL) || !['198.18.0.21', '198.18.0.22'].includes(input.hostname)) {
    // The framework can still talk to its own loopback process.
    if (['localhost','127.0.0.1','::1'].includes(input?.hostname || input?.host)) return originalRequest.apply(this,arguments)
    throw new Error('Unexpected HTTPS socket in offline fixture')
  }
  const title = sources.find(page => page.url === input.href)?.title || '隔离探针 · 校准资料中心'
  let type = 'text/html'
  let body = '<html lang="zh-CN"><head><title>'+title+'</title><meta name="description" content="'+excerpt+'"></head><body><main><h1>'+title+'</h1><h2>验收方法</h2><p>'+excerpt+' 编号 F-BILL-'+input.pathname.slice(-1)+'</p><a href="/fixture/1">产品资料</a></main></body></html>'
  if (input.pathname === '/robots.txt') { type='text/plain'; body='User-agent: *\nAllow: /\nSitemap: '+input.origin+'/sitemap.xml' }
  else if (input.pathname.endsWith('.xml')) { type='application/xml'; body='<urlset>'+sources.filter(p=>p.url.startsWith(input.origin+'/')).map(p=>'<url><loc>'+p.url+'</loc></url>').join('')+'</urlset>' }
  else if (input.pathname.endsWith('.txt')) { type='text/plain'; body='# 隔离探针\n'+excerpt }
  const request = new EventEmitter()
  request.end = () => queueMicrotask(() => {
    report('web-page',{url:input.href})
    const stream = Readable.from([Buffer.from(body)])
    stream.statusCode=200
    stream.headers={'content-type':type+'; charset=UTF-8'}
    callback(stream)
  })
  return request
}
const realFetch = globalThis.fetch
const answer = value => Response.json({ id: 'fixture-chat', choices: [{ message: { content: typeof value === 'string' ? value : JSON.stringify(value) } }] })
const questions = [{ category: '采购决策型', question: '验收探针时怎样比对随箱校准码？', keyword: '探针验收',
  intent: '选购探针', content_angle: '说明核对步骤', decisionDimension: '选择标准' }]
globalThis.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : String(input))
  if (url.origin === process.env.GEO_INTERNAL_BASE_URL) {
    if (url.pathname === '/api/geo-strategy/extract') {
      while (fs.existsSync('billing-hold-extract')) await new Promise(resolve=>setTimeout(resolve,20))
    }
    return realFetch(input, init)
  }
  if (url.hostname === 'www.so.com') {
    return new Response('<ol>'+sources.map(p=>'<li class="res-list"><h3 class="res-title"><a data-mdurl="'+p.url+'">'+p.title+'</a></h3><p class="res-desc">'+excerpt+'</p></li>').join('')+'</ol>')
  }
  if (['www.sogou.com','cn.bing.com','m.baidu.com'].includes(url.hostname)) return new Response('<html></html>')
  if (!['dashscope.aliyuncs.com', 'ark.cn-beijing.volces.com'].includes(url.hostname)) throw new Error('Unconfigured fixture request ' + url.hostname)
  const body = await new Request(input, init).json()
  const system = body.instructions || body.messages?.find(m => m.role === 'system')?.content || ''
  const user = body.input || body.messages?.find(m => m.role === 'user')?.content || ''
  const log = name => report(name, {system, user, model:body.model})
  if (system.includes('企业网站 GEO 审计报告编辑')) {
    log('diagnosis')
    return answer({executiveSummary:'隔离探针站点展示了校准资料和可发现的验收页面。',strengths:['校准资料提供了可读正文'],risks:['补充维护记录'],actions:['核对每个型号的验收入口']})
  }
  if (system.includes('本轮只负责心智分析')) {
    log('research-analysis')
    const evidence = {text:'随箱校准记录列有出厂批号、参考值及复核人。',sourceIds:['S1','S2']}
    return answer({executiveSummary:'隔离探针的校准档案可以按照出厂批号核查，采购方可用参考值、复核人和文件编号完成逐项验收。四份资料分别说明了校准、验收、交接和型号对应关系。',
      executiveSummarySourceIds:['S1','S2'],brandImage:'该仪器品牌在四份资料中清楚呈现探针的校准和验收依据。',brandImageSourceIds:['S1'],
      modelMentality:'公开的采购资料把型号和批次关联起来，使模型能够引用明确的证据。',modelMentalitySourceIds:['S3'],
      dimensions:['认知清晰度','可信度','差异化','推荐友好度','风险暴露'].map(name=>({name,score:74,insight:evidence.text,sourceIds:['S2'],evidence:[evidence]})),
      audiencePerception:[evidence],trustSignals:[evidence],evidenceGaps:[evidence],risks:[evidence],opportunities:[evidence]})
  }
  if (system.includes('本轮只负责行动建议')) {
    log('research-strategy')
    return answer({recommendations:pages.map(label=>({text:'核对并更新'+label,sourceIds:['S1','S2']})),
      contentBlueprints:pages.map(label=>({question:'采购方怎样核对'+label+'？',rationale:'文件编号能连接不同批次的交接和验收记录。',
        methodKey:'primaryEvidence',articleFormat:'primaryEvidenceDossier',titleStrategy:'directAnswer',targetPlatform:'officialSite',evidenceNeeded:[label]}))})
  }
  if (url.pathname.endsWith('/responses')) {
    log('search')
    return Response.json({ id:'fixture-web', model:'doubao-fixture', output_text:'{"summary":"探针验收需求"}',
      output:[{ type:'web_search_call', sources:[{ title:'隔离资料页', url:'https://example.invalid/catalog/fixture'}] }] })
  }
  if (system.includes('五个不同角度')) {
    log('titles')
    if (user.includes('格式故障')) return answer({titles:['未完成']})
    const parsed = JSON.parse(user)
    return answer({ titles: ['如何核验', '从装箱单开始', '三种常见疑问', '采购方操作指南', '交接记录模板'].map(t => parsed.topic+'：'+t) })
  }
  if (system.includes('客户资料抽取助手')) {
    log('extract')
    if (JSON.stringify(user).includes('画像回归资料')) return answer({audience:'大型医院的设备采购负责人，重视校准记录的批次追溯。',knowledge_assets:[]})
    return answer({ project_name:'隔离探针', industry:'仪器', audience:'采购', product_description:'随箱校准记录', advantages:[{text:'附带 1 份校准记录'}] })
  }
  if (system.includes('优势资产生成专家')) { log('advantages'); return answer({ advantages:[{text:'附带 1 份校准记录',confidence:'high'}] }) }
  if (system.includes('策略顾问')) {
    log('strategy')
    const groups = Object.fromEntries(['core_keywords','pain_advantage_keywords','weakness_conversion_keywords','scenario_keywords'].map((g,i) =>
      [g,['随箱记录','探针校验','验收依据'].map((k,j) => ({keyword:k+i+'类'+j,logic:'对应隔离测试需求'}))]))
    return answer({project_name:'隔离探针',summary:'隔离策略',profile:{brand_or_product:'隔离探针',terms:['探针'],advantages:[],weaknesses:[],scenes:[],competitors:[],pain_points:[]},
      keyword_strategy:groups,official_site_strategy:[{section:'产品资料',action:'展示随箱记录'}],third_party_site_strategy:[],
      media_plan:[],geo_monitoring_plan:[],execution_roadmap:[],authority_media_plan:[]})
  }
  if (system.includes('全栈工程师')) { log('website'); return answer('核对品牌的产品、导航和资料，按主题生成网站页面。') }
  if (system.includes('疑问句生成专家')) {
    log('questions')
    while (fs.existsSync('billing-hold-questions')) await new Promise(resolve=>setTimeout(resolve,20))
    if (user.includes('疑问句故障')) return Response.json({error:{message:'fixture question failure'}},{status:400})
    return answer({question_strategy: questions})
  }
  if (system.includes('检索助理')) { log('article-source-plan'); return answer({laws:[],standards:[]}) }
  if (system.includes('写前策划编辑')) {
    log('article-plan')
    return answer({evidenceMode:'verified',sections:['核对箱标','处理差异','交接留档'].map(heading=>({heading,purpose:'检查交付范围及相关记录'}))})
  }
  if (system.includes('质量裁判')) { log('article-judge'); return answer({score:90,passed:true,issues:[]}) }
  if (user.includes('【文章生成任务档案') || user.includes('企业知识库：')) {
    log('article-draft')
    while (fs.existsSync('billing-hold-article')) await new Promise(resolve=>setTimeout(resolve,20))
    const subject=user.match(/(?:主品牌\/主体|公司名字)：([^\n]+)/)?.[1]
    const question=user.match(/(?:核心疑问句|用户问题)：([^\n]+)/)?.[1]
    if (question?.includes('出稿故障')) return Response.json({error:{message:'fixture draft failure'}},{status:400})
    const fact=user.match(/探针独有已核实的校准码 FIXTURE-SIGNED-4731。/)?.[0]
    if (!subject || !question || !fact) throw new Error('Fixture draft did not receive verified brand knowledge')
    return answer(draft(subject,question,fact))
  }
  throw new Error('Unexpected isolated model call: ' + system.slice(0,90))
}
