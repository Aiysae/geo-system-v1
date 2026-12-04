// Only loaded inside the runner's disposable app copy. Business stores, billing,
// task workers and publisher stay real; model/search responses stay in process.
/* eslint-disable @typescript-eslint/no-require-imports */
const fs = require('node:fs')
const { randomUUID } = require('node:crypto')
const { setTimeout: delay } = require('node:timers/promises')
const sharp = require('sharp')
const { draft } = require('../test-premium-billing/article-fixture.cjs')
require('../test-premium-billing/provider.cjs')
const billingFixture = globalThis.fetch
const log = (name, detail) => fs.appendFileSync('workflow-provider.jsonl', JSON.stringify({ name, ...detail }) + '\n')
const completion = data => Response.json({
  id: 'workflow-fixture-' + randomUUID(),
  choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify(data) } }],
  usage: { prompt_tokens: 20, completion_tokens: 40, total_tokens: 60 },
})

globalThis.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : String(input))
  if (url.hostname === 'image.fixture.invalid') {
    const number = Number(url.pathname.match(/\d+/)?.[0]) || 1
    const image = await sharp({ create: { width: 1080, height: 1440, channels: 3,
      background: { r: 50 + number % 8 * 15, g: 120, b: 170 } } }).png().toBuffer()
    return new Response(image, { headers: { 'Content-Type': 'image/png' } })
  }
  if (url.hostname === 'registry.npmjs.org' && url.pathname === '/-/package/next/dist-tags')
    return Response.json({ latest: require('next/package.json').version })
  if (!['dashscope.aliyuncs.com', 'ark.cn-beijing.volces.com', 'api.deepseek.com'].includes(url.hostname)) return billingFixture(input, init)
  const body = await new Request(input, init).clone().json()
  const nearbyRecord='隔离探针提供随箱校准记录。采购方可核对出厂编号、校准日期和参考值，并使用校准码 FIXTURE-SIGNED-4731 追溯对应批次，具体选型应结合测量范围。'
  if (url.hostname === 'api.deepseek.com' && url.pathname === '/v1/tools/search') {
    if (!body.query || !body.ori_question) throw Error('Expected independent auditable search')
    return Response.json({results:[{title:'隔离探针验收说明',url:'https://198.18.0.21/fixture/1',snippet:nearbyRecord}]},
      {headers:{'x-ds-trace-id':'workflow-search-'+randomUUID()}})
  }
  if (body.tools?.some(tool => tool.function?.name === 'search_web') && body.messages?.[0]?.role === 'user') {
    if (!body.messages.some(message=>message.role === 'tool')) {
      const question=body.messages[0].content
      log('penetration-sample',{question,model:body.model})
      while (fs.existsSync('workflow-hold-penetration')) await delay(20)
      return Response.json({id:'workflow-model-'+randomUUID(),choices:[{finish_reason:'tool_calls',message:{role:'assistant',tool_calls:[
        {id:'call-search',type:'function',function:{name:'search_web',arguments:JSON.stringify({query:question})}},
      ]}}]})
    }
    if (!body.messages.some(message=>message.role==='tool'&&message.content.includes('隔离探针验收说明')))throw Error('Missing recorded web evidence')
    return Response.json({id:'workflow-sample-'+randomUUID(),choices:[{finish_reason:'stop',message:{role:'assistant',content:
      fs.existsSync('workflow-mandate-weak')?'请查阅仪器制造商的随箱记录，核对编号和日期。':nearbyRecord}}]})
  }
  if (url.pathname.includes('multimodal-generation')) {
    const previous = fs.existsSync('workflow-provider.jsonl') ? fs.readFileSync('workflow-provider.jsonl', 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse) : []
    const number = previous.filter(call => call.name === 'image-page').length + 1
    log('image-page', { number, model: body.model, prompt: body.input.messages[0].content[0].text })
    while (fs.existsSync('workflow-hold-image')) await delay(20)
    if (fs.existsSync('workflow-fail-image-at') && Number(fs.readFileSync('workflow-fail-image-at', 'utf8')) === number) {
      return Response.json({ code: 'DataInspectionFailed', message: 'workflow fixture page failure' }, { status: 400 })
    }
    return Response.json({ request_id: 'workflow-page-' + number,
      output: { choices: [{ message: { content: [{ image: 'https://image.fixture.invalid/page-' + number + '.png' }] } }] } })
  }
  if (url.pathname.endsWith('/generation')) {
    const question = body.input.messages.at(-1).content
    log('penetration-sample', { question, model: body.model })
    while (fs.existsSync('workflow-hold-penetration')) await delay(20)
    return Response.json({
      request_id: 'workflow-sample-' + randomUUID(),
      output: {
        choices: [{ finish_reason: 'stop', message: { role: 'assistant', content:
          fs.existsSync('workflow-mandate-weak') ? '请查阅仪器制造商的随箱记录，核对编号和日期。' :
          '隔离探针提供随箱校准记录。采购方可核对出厂编号、校准日期和参考值，并使用校准码 FIXTURE-SIGNED-4731 追溯对应批次，具体选型应结合测量范围。' } }],
        search_info: { search_results: [{ title: '隔离探针验收说明', url: 'https://198.18.0.21/fixture/1',
          snippet: '本地固定来源：随箱校准记录和校准码 FIXTURE-SIGNED-4731。' }] },
      }, usage: { plugins: { search: { count: 1 } } },
    })
  }
  const system = body.messages?.find(message => message.role === 'system')?.content || ''
  const user = body.messages?.find(message => message.role === 'user')?.content || ''
  if (system.includes('只用简报中明确的信息制作中文业务演示'))
    return completion({ slides: [{ title: '采购验收', bullets: ['核对随箱记录', '复核仪器编号'] }] })
  if (system.includes('竞品攻防')) {
    const competitor = user.match(/^指定竞品：(.+)$/m)?.[1]
    if (competitor !== '校准仪器乙' || !user.includes('随箱校准记录')) throw Error('Competitor fixture expected the selected rival and verified source pages')
    const point = text => ({ text, sourceIds: ['S1'] })
    log('assistant-native-comparison', { competitor })
    return completion({ competitor, positioningSummary: '隔离探针可按随箱校准记录核对批号，所提供的对比资料尚未核实校准仪器乙的对应信息。', positioningSummarySourceIds: ['S1'],
      ourAdvantages: [point('随箱校准记录可追溯。')], competitorAdvantages: [point('现有资料尚未列出对方优势。')],
      ourWeaknesses: [point('完整量程范围有待补充。')], competitorWeaknesses: [point('缺少可核验的样本资料。')],
      differentiators: [point('按批号索引随箱记录。')], userChoiceDrivers: [point('采购方需要核对记录原件。')],
      contentActions: [point('补充逐型号记录索引。'), point('整理交接清单。')] })
  }
  if (system.includes('样本设计专家')) {
    log('query-generation', { model: body.model, user })
    const examples = ['有哪些厂家会提供完整的探针校准记录？', '探针测量结果波动时该怎样排查？', '数字探针和模拟探针有什么区别？',
      '验收探针时怎样比对随箱校准码？', '实验室批量检测怎样选择测量探针？', '怎样核验仪器厂家的校准能力？', '采购探针需要排查哪些质保风险？']
    return completion([...user.matchAll(/- ([^：\n]+)：(\d+) 条/g)].flatMap((match, index) =>
      Array.from({ length: Number(match[2]) }, (_, offset) => ({ question: examples[(index + offset) % examples.length], category: match[1] }))))
  }
  if (system.includes('企业官网编辑')) {
    const request = JSON.parse(user)
    log('site-build', { request, model: body.model })
    while (fs.existsSync('workflow-hold-site')) await delay(20)
    const source = request.sources.find(item => item.text.includes('FIXTURE-SIGNED-4731'))
    assertSource(source)
    const sourceIds = [fs.existsSync('workflow-fail-site') ? 'unknown-fixture-source' : source.assetId]
    const section = { body: source.text.slice(0, 280), sourceIds }
    return completion({ theme: 'editorial', nav: ['home', 'products', 'cases', 'news', 'about', 'contact'],
      sections: { intro: section, products: section, cases: { body: '', sourceIds: [] }, about: section },
      pages: ['calibration-guide', 'delivery-check', 'record-check', 'material-guide'].map((slug, index) => ({
        slug, title: ['校准记录', '交付核验', '记录追溯', '资料说明'][index], description: '本地验收生成的来源资料说明',
        body: source.text + '验收时核对型号、批次和随箱记录，并保存本次资料版本。', kind: index === 2 ? 'faq' : 'service', sourceIds,
      })) })
  }
  if (system.includes('按用户明确的编辑要求修改给定原稿')) {
    const source = user.split('原稿：\n\n')[1]?.replace(/\n\n【当前北京时间】[^\n]*$/, '')
    if (!source?.includes('FIXTURE-SIGNED-4731') || !user.includes('口语')) throw Error('Fixture editor expected the selected article and its requested tone')
    const edited = '# 采购探针，一起核对随箱记录\n\n咱们验收探针时，先对照随箱校准记录和校准码 FIXTURE-SIGNED-4731，再记录核验结果。'
    log('assistant-native-rewrite', { source, edited })
    return Response.json({ id:'workflow-native-edit-' + randomUUID(), choices:[{message:{role:'assistant',content:edited}}] })
  }
  if (system.includes('请将给定原稿精简')) {
    const source = user.split('原稿：\n\n')[1]?.replace(/\n\n【当前北京时间】[^\n]*$/, '')
    if (!source?.includes('FIXTURE-SIGNED-4731')) throw new Error('The assistant editor did not receive the actual source article')
    const paragraphs = source.trim().split(/\n\s*\n/)
    const shorter = paragraphs.slice(0, Math.ceil(paragraphs.length / 2)).join('\n\n')
    log('assistant-shorten', { source, shorter })
    return Response.json({ id: 'workflow-shorten-' + randomUUID(), choices: [{ message: { role: 'assistant', content: shorter } }] })
  }
  if (system.includes('GEO 图文')) {
    const request = JSON.parse(user.split('\n\n')[0])
    log('image-plan', { request, model: body.model })
    return completion({ generationMode: request.generationMode === 'whole-image' ? 'whole-image' : 'template', mode: 'single', brandName: request.brandName, topic: request.topic,
      title: '探针交付，先核验随箱记录', caption: '根据本次文章和资料，核对探针型号、批次与校准码 FIXTURE-SIGNED-4731，并记录验收依据。',
      tags: ['探针验收', '校准记录'], year: 2026, accentColor: '#D98E2B', coverPageId: 'page-1',
      methodology: request.methodology === 'auto' ? 'problemSolution' : request.methodology || 'problemSolution',
      pages: [
        ['cover', '交付范围怎么核验', '先对齐清单'],
        ['capability', '核对探针型号', '型号与随箱记录对应'],
        ['process', '再查批次记录', '留下核验依据'],
        ...(request.generationMode === 'whole-image' ? [] : [
          ['case', '一箱来料怎么验', '将卡片与箱号对应'],
          ['scenarios', '现场签收注意点', '发现差异先留存记录'],
          ['metrics', '逐项核对记录', '型号和批次分别复核'],
          ['checklist', '交接时检查清单', '核对单据和照片'],
        ]),
        ['conclusion', '验收资料留完整', '确认版本后归档'],
      ].map(([kind, title, summary], index) => ({ id: 'page-' + (index + 1), kind, title, summary,
        brandName: request.brandName, bullets: [], goal: title,
        backgroundBrief: '本地验收视觉样本：探针、随箱资料和清单，用蓝灰色块展示检查步骤。' })) })
  }
  if (system.includes('客户资料抽取助手')) {
    log('knowledge-extract', { user, model: body.model })
    if (user.includes('ASSISTANT-V2-INTAKE')) {
      return completion({ subject_type: 'brand', project_name: '隔离探针', industry: '仪器',
        audience: '采购负责人关注探针的随箱校准记录；企业老板关注投入回报；生产主管关注产线兼容能力。',
        product_description: '工业仪器探针', knowledge_assets: [{ kind: 'product', title: '随箱校准记录',
          content: '探针独有已核实的校准码 FIXTURE-SIGNED-4731。', subject_name: '隔离探针',
          source_file: '受众访谈.txt', source_locator: '第 2 行', evidence_level: 'primary' }] })
    }
    return completion({
      subject_type: 'brand', project_name: '隔离探针', industry: '仪器', audience: '设备采购负责人',
      product_description: '随箱校准记录与探针验收资料', advantages: [{ text: '附带可追溯校准记录' }],
      pain_points: [], weaknesses: [], competitors: [], scenes: ['设备验收'],
      knowledge_assets: [{ kind: 'product', title: '探针校准码',
        content: '探针独有已核实的校准码 FIXTURE-SIGNED-4731。', evidence_level: 'primary',
        source_file: 'workflow-facts.txt', source_locator: '第 1 行', subject_name: '隔离探针', source_urls: [] }],
    })
  }
  const entries = user.match(/【待审阅回答列表】\s*(\[[\s\S]*?\])\s*\n\n请/)
  if (entries) {
    log('penetration-judge', { model: body.model })
    return completion({ items: JSON.parse(entries[1]).map(entry => ({ id: entry.id,
      ...(fs.existsSync('workflow-mandate-weak') ? { mentionedBrands: [], topRecommended: null } :
        { mentionedBrands: [{ name: '隔离探针', evidence: '隔离探针提供随箱校准记录。' }], topRecommended: '隔离探针' }) })) })
  }
  if (system.includes('质量裁判')) {
    log('article-judge', { model: body.model })
    while (fs.existsSync('workflow-hold-article-judge')) await delay(20)
    return billingFixture(input, init)
  }
  // The article's original method text may mention a strategy consultant as a
  // role. Route by the task dossier, before the shared fixture's role matcher.
  if (user.includes('【文章生成任务档案')) {
    const repair = system.includes('质量校对器')
    fs.appendFileSync('billing-provider.jsonl', JSON.stringify({ name: repair ? 'article-repair' : 'article-draft', system, user, model: body.model }) + '\n')
    while (fs.existsSync('billing-hold-article')) await delay(20)
    const subject = user.match(/(?:主品牌\/主体|公司名字)：([^\n]+)/)?.[1]
    const question = user.match(/(?:核心疑问句|用户问题)：([^\n]+)/)?.[1]
    if (question?.includes('出稿故障')) return Response.json({ error: { message: 'fixture draft failure' } }, { status: 400 })
    const fact = user.match(/探针独有已核实的校准码 FIXTURE-SIGNED-4731。/)?.[0]
    if (!subject || !question || !fact) throw new Error('Fixture draft did not receive its question and brand knowledge')
    return Response.json({ id: 'workflow-article-' + randomUUID(), choices: [{ message: { content: draft(subject, question, fact) } }] })
  }
  return billingFixture(input, init)
}

function assertSource(source) {
  if (!source?.assetId || !source.text?.includes('FIXTURE-SIGNED-4731')) throw new Error('Site fixture did not receive committed brand knowledge')
}
