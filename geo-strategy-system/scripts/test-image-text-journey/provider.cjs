/* eslint-disable @typescript-eslint/no-require-imports -- Offline preload for the copied Next process. */
const fs = require('node:fs')
const https = require('node:https')
const originalRequest = https.request
https.request = function(input) {
  const hostname = input instanceof URL ? input.hostname : input?.hostname || input?.host
  if (['127.0.0.1', 'localhost', '::1'].includes(hostname)) return originalRequest.apply(this, arguments)
  throw new Error('Unexpected HTTPS socket in offline image-text fixture')
}
const realFetch = globalThis.fetch
const log = value => fs.appendFileSync('image-text-provider.jsonl', JSON.stringify(value) + '\n')
globalThis.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : String(input))
  if (url.origin === process.env.GEO_INTERNAL_BASE_URL) return realFetch(input, init)
  if (url.hostname === 'image.fixture.invalid') {
    const whole = url.pathname.match(/^\/whole-(\d+)\.png$/)
    const file = whole ? `provider-whole-${whole[1]}.png` : url.pathname === '/qr.jpg' ? 'provider-qr.jpg' : 'provider-image.png'
    return new Response(fs.readFileSync(file), { headers: { 'Content-Type': url.pathname === '/qr.jpg' ? 'image/jpeg' : 'image/png' } })
  }
  if (url.hostname !== 'dashscope.aliyuncs.com') throw new Error('Unconfigured offline fixture request: ' + url.hostname)
  const body = await new Request(input, init).json()
  if (url.pathname.includes('multimodal-generation')) {
    const prompt = body.input.messages[0].content[0].text
    const whole = fs.existsSync('image-text-whole-phase')
    const number = whole ? fs.readFileSync('image-text-provider.jsonl', 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse).filter(call => call.kind === 'image' && call.generationMode === 'whole-image').length + 1 : 0
    log({ kind: 'image', prompt, size: body.parameters.size, model: body.model, generationMode: whole ? 'whole-image' : 'template', number })
    while (fs.existsSync('image-text-hold-image')) await new Promise(resolve => setTimeout(resolve, 20))
    if (whole && fs.existsSync('image-text-fail-next-whole-image')) {
      fs.unlinkSync('image-text-fail-next-whole-image')
      return Response.json({ code: 'DataInspectionFailed', message: 'offline whole-page failure' }, { status: 400 })
    }
    if (whole) return Response.json({ request_id: `offline-whole-${number}`, output: { choices: [{ message: { content: [{ image: `https://image.fixture.invalid/whole-${number}.png` }] } }] } })
    if (prompt.includes('失败配图')) return Response.json({ code: 'DataInspectionFailed', message: 'fixture image failure' }, { status: 400 })
    if (prompt.includes('二维码背景样本')) return Response.json({ output: { choices: [{ message: { content: [{ image: 'https://image.fixture.invalid/qr.jpg' }] } }] } })
    return Response.json({ output: { choices: [{ message: { content: [{ image: 'https://image.fixture.invalid/one.png' }] } }] } })
  }
  const system = body.messages?.find(message => message.role === 'system')?.content || ''
  // The shared transport appends the Beijing-time header after the JSON prompt.
  const inputBody = JSON.parse(body.messages.find(message => message.role === 'user').content.split('\n\n')[0])
  if (!system.includes('GEO 图文') && inputBody.generationMode !== 'whole-image') throw new Error('Unexpected model prompt in image-text fixture')
  log({ kind: 'text', topic: inputBody.topic, model: body.model, generationMode: inputBody.generationMode })
  const document = JSON.parse(fs.readFileSync('provider-document.json', 'utf8'))
  document.brandName = inputBody.brandName
  document.topic = inputBody.topic
  document.pages.forEach(page => { delete page.backgroundAssetId; page.brandName = inputBody.brandName })
  if (inputBody.generationMode === 'whole-image') {
    document.generationMode = 'whole-image'
    document.methodology = inputBody.methodology === 'auto' ? 'problemSolution' : inputBody.methodology
    document.pages = [
      { kind: 'cover', title: '交付范围怎么核验', summary: '先对齐清单再推进', bullets: ['需求边界', '责任分工'] },
      { kind: 'capability', title: '先明确交付清单', summary: '资料与成果一一对应', bullets: ['版本', '负责人'] },
      { kind: 'process', title: '按节点协调实施', summary: '记录接口与变更', bullets: ['谁负责', '何时核验'] },
      { kind: 'case', title: '演示一次交付核验', summary: '这是虚构流程示例', bullets: ['核对清单', '记录缺项'] },
      { kind: 'conclusion', title: '把验收依据留完整', summary: '清单与记录便于复核', bullets: ['归档版本', '确认签收'] },
    ].map((page, index) => ({ ...page, brandName: inputBody.brandName, id: `page-${index + 1}`,
      goal: `本页说明${page.title}`, backgroundBrief: `项目交付工作场景中，工作人员正在${page.summary}，以资料、清单与协作动作为主体，蓝灰色编辑设计，文字在左侧留白区域。` }))
  }
  if (inputBody.topic.includes('模型失败')) document.pages = []
  if (inputBody.topic.includes('排版恢复')) {
    document.pages[2].title = '文字'.repeat(48)
    document.pages[2].summary = '摘要'.repeat(120)
    document.pages[2].bullets = Array.from({ length: 4 }, () => '很多内容'.repeat(35))
  }
  return Response.json({ id: 'offline-image-text', choices: [{ message: { content: JSON.stringify(document) } }],
    usage: { prompt_tokens: 200, completion_tokens: 500, total_tokens: 700 } })
}
