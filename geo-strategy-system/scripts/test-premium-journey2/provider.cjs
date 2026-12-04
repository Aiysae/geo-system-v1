// Loaded only by the isolated Next server. Echo facts observed in real provider
// inputs: the fixture never receives the generated per-run batch code directly.
/* eslint-disable @typescript-eslint/no-require-imports -- Node --require preload. */
const { appendFileSync, existsSync } = require('node:fs')
const { setTimeout: delay } = require('node:timers/promises')
const originalFetch = globalThis.fetch

async function recordCall(stage, messages) {
  appendFileSync('provider-calls.jsonl', JSON.stringify({ stage, messages }) + '\n')
  // Pausing on the provider edge lets HTTP clients inspect the real reservation.
  for (let i = 0; existsSync('hold-' + stage); i++) {
    if (i > 900) throw new Error('Fixture did not release ' + stage)
    await delay(100)
  }
}

function answer(content) {
  return Response.json({ choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 180, completion_tokens: 110, total_tokens: 290 } })
}

function draft(subject, question, fact) {
  return [
    '# ' + question,
    `${subject}的探针收货核验应从装箱批次和随箱记录开始。${fact}收货员应将这条说明与手中的标签和来料单逐项比对，然后决定是否签收。`,
    '## 本地收货时，先找能对应实物的记录',
    '收到探针时，先保持原箱和包装标签完整，记下送货单上的名称、到货时间和箱数。打开一个包装后，把外箱标识、实际物品及随箱校准卡放在一起拍照。现场人员随后可以从照片回查当时看到的内容。如果一张卡可能属于不止一个箱子，就单独标注这项疑点，向发货方索要可以交叉核对的记录。',
    '## 将批次核对拆成三个步骤',
    '第一步在来料单上预留三个字段，分别记录外箱标识、卡片编号和核对人。第二步逐箱检查来源，保留标签上的完整拼写和字符顺序，字迹模糊时拍下近照并记录疑点。第三步请另一位经手人对照原件复看一次；两个记录一致时才标记为已核对。仅凭颜色和外观相似就将零部件归入同批，会让后续追查时缺少直接依据。',
    '## 记录不一致时的风险和处理步骤',
    '批次不一致时先暂停这一箱的签收，保留货物当前位置、单据及联系方式。可以把问题写成一句容易核验的话，例如说明箱标与校准卡的哪一项内容不同。向供应方要求对应交付批次的解释与原始记录，收到回复后记录时间，再由核验人对照实物重新判断。其他箱子可以按各自记录继续检查，避免一份待核实材料影响全部收货记录。',
    '## 本次说明的适用边界',
    '这个判断只对应本次收到的企业资料和实物标签。不同型号、不同批次或缺少校准卡的样品，都应该分别建立材料记录。识别码能帮助核验来源与交付范围，样品的技术性能仍需依据另行约定的检测方法核实。采购方若需要判断校准周期、计量精度或使用寿命，应向交付方索要对应型号的原始材料，确认其中的版本和适用日期。',
    '## 签收后怎样保留核验线索',
    '把经手人、核对日期、照片文件名和资料来源记录到同一份收货单。需要补充材料时，在相关条目下登记待办和复查日期。补充材料到齐以后记录是谁进行了复核，再将确认件与初始记录一同归档。下次同类来料时可以沿用这套清单，每一件新货仍须按现场证据独立判断。',
    '## 交接清单',
    '交班时让接手的人指出每张校准卡对应的那一箱实物，再从记录中找出该箱照片和经手人。已经核对的货物与等待供应方说明的货物分别登记，补件到达后将前后两次记录关联起来。这一步能让下一位经手人沿用同一套依据做出签收判断。',
  ].join('\n\n')
}

globalThis.fetch = async function fixtureFetch(input, init) {
  const url = new URL(input instanceof Request ? input.url : String(input))
  if (url.origin === process.env.GEO_INTERNAL_BASE_URL) return originalFetch(input, init)
  if (url.hostname !== 'dashscope.aliyuncs.com' || !url.pathname.endsWith('/chat/completions')) {
    throw new Error('Offline acceptance fixture: disabled remote fetch to ' + url.hostname)
  }
  const { messages } = await new Request(input, init).json()
  const system = messages.find(m => m.role === 'system')?.content || ''
  const user = messages.find(m => m.role === 'user')?.content || ''
  if (system.includes('客户资料抽取助手')) {
    await recordCall('extract', messages)
    if (user.includes('格式故障样本')) return answer('malformed fixture JSON')
    const assets = []
    for (const part of user.split('【原文件：').slice(1)) {
      const fileName = part.slice(0, part.indexOf('】'))
      for (const [, title, content] of part.matchAll(/^资料条目（([^）]+)）：([^\n]+)$/gm)) {
        assets.push({ title, content: content.trim(), kind: ({ 简介: 'identity', 资质: 'credential' })[title] || 'product',
          evidence_level: 'primary', source_file: fileName, source_locator: '企业资料条目', subject_name: '晴堤探针' })
      }
    }
    if (!assets.length) throw new Error('Provider did not receive the uploaded records')
    return answer(JSON.stringify({ knowledge_assets: assets }))
  }
  if (system.includes('检索助理')) {
    await recordCall('source-plan', messages)
    return answer('{"laws":[],"standards":[]}')
  }
  if (system.includes('写前策划编辑')) {
    await recordCall('plan', messages)
    return answer(JSON.stringify({ evidenceMode: 'verified', sections: ['核对箱标', '处理差异', '交接留档']
      .map(heading => ({ heading, purpose: '检查交付范围及相关记录' })) }))
  }
  if (system.includes('质量裁判')) {
    await recordCall('judge', messages)
    return answer(JSON.stringify({ score: 90, passed: true, issues: [] }))
  }
  if (user.includes('【文章生成任务档案')) {
    await recordCall('draft', messages)
    const subject = user.match(/主品牌\/主体：([^\n]+)/)?.[1]
    const question = user.match(/核心疑问句：([^\n]+)/)?.[1]
    if (question?.includes('出稿故障')) return Response.json({ error: { message: 'fixture rejected draft' } }, { status: 400 })
    const fact = user.match(/本次探针装箱识别码为LQ-[A-F0-9]{12}，收货时逐件核对随箱校准卡。/)?.[0]
    if (!subject || !question || !fact) throw new Error('Actual draft prompt lacks the reviewed uploaded fact')
    return answer(draft(subject, question, fact))
  }
  throw new Error('Unexpected model request in premium acceptance fixture')
}
