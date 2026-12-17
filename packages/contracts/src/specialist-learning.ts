// Only complete owner instructions can match. Outputs used for automatic
// learning and extraction come from this vocabulary, never a captured span.
const styles: [RegExp, string][] = [
  [/^(?:开头|开篇|第一段)?(?:要|请)?(?:直接|先|一上来|就){0,2}(?:说|讲|写|给|给出|点出|突出)(?:出|明)?(?:结论|重点|要点|核心观点)$/, '开头先说结论'],
  [/^(?:开头|开篇)(?:再|更)?(?:短|简洁|简短)(?:一点|些)?$/, '开头简明扼要'],
  [/^(?:以|用)?(?:故事|案例|例子)开(?:头|篇)$/, '用具体案例开篇'],
  [/^(?:正文|段落|内容)?(?:加上?|使用|多用|分成|加几个)小标题$/, '用小标题划分层次'],
  [/^(?:正文|段落|内容)?(?:多用|用|加上?|补充)(?:具体的?|真实的?)?(?:例子|案例|实例)$/, '用具体案例解释观点'],
  [/^(?:结尾|最后)(?:加上?|给出|列出|写)(?:一个|一条)?(?:行动建议|下一步|具体建议)$/, '结尾给出下一步建议'],
  [/^(?:不要|别|不用|不加|避免|去掉|去除|删掉|我不喜欢|禁止|不)(?:再)?(?:加|用|使用|放|出现)?(?:表情(?:符号|包)?|emoji)(?:符号)?$/i, '不用表情'],
  [/^(?:多用|加上?|适当用|可以用|用)(?:一点|一些)?(?:表情(?:符号|包)?|emoji)$/i, '适当使用表情'],
  [/^(?:语气|语言|文风|风格|表达|用词|措辞|写得|写法)?(?:要|再|更|尽量|保持)?(?:简洁|简短|精炼|精简|精练)(?:一点|些|的表达|的语言)?$/, '表达简洁'],
  [/^(?:语气|语言|文风|风格|表达|用词|措辞|写得)?(?:要|再|更|尽量|保持)?(?:口语化?|自然|亲切)(?:一点|些)?$/, '语气自然，像和读者聊天'],
  [/^(?:多用|使用|用|改用)短句$/, '多用短句'],
  [/^(?:别|避免|不要|不用)(?:用|写|使用)?(?:套话|空话|废话|口号|广告腔)$/, '避免套话和空泛口号'],
  [/^(?:标明|注明|标注|核对|核实)(?:数据|引用|信息|事实)(?:的?来源|出处)?$/, '核对事实并注明来源'],
]
const alternatives = [
  ['开头先说结论','用具体案例开篇'],
  ['不用表情','适当使用表情'],
]

export function mergeStyle(methods: readonly string[], method: string) {
  const group = alternatives.find(items => items.includes(method))
  return [...methods.filter(item => item !== method && !group?.includes(item)), method]
}

const temporary = /今天|明天|这[篇次回个一份段版周期]|本[次篇期周稿]|临时|暂时|刚才|一次性|目前|仅限|只需|最近|这两天|下周/
const ambiguous = /[?？“”"「」『』‘’'《》\n:：>]|转述|引用原话|转发|他说|她说|别人|同事说|朋友说|客户说|原话|举例|例如|比如|假如|如果|假设|也许|可能|不要记|别记|不用记|不必记|不要保存|别保存|别存|不存|不要存|不想记|忘掉|忘记|(?:吗|呢|吧|么)[。！!]*$/
const blocked = /密码|密钥|口令|验证码|身份证|护照|银行卡|令牌|微信号|@|https?:|www\.|\d{7}|api[ _-]?key|token|secret|password|bearer|sk-/iu
const enduring = /^(?:请)?(?:以后|今后|每次|一直|总是|平时|长期|请记住|记住|我(?:不|更|通常|平时|比较)?(?:喜欢|习惯|偏好|希望))/
export type StyleDecision = {sensitive: boolean; method?: string};

function candidate(input: string): StyleDecision | undefined {
  const text = input.trim().normalize('NFKC')
  if (blocked.test(text)) return {sensitive:true}
  if (!text || text.length > 180 || temporary.test(text) || ambiguous.test(text)) return
  if (/写一[篇份条段封个]|帮我写|给我写|帮我改|生成一|起草一|代发|转发|发给|发到|发布/u.test(text)) return
  const phrase = text.replace(/[\s,。.!]/gu, '')
    .replace(/^(?:请|帮我|麻烦|你|以后|今后|一直|每次|平时|总是|长期|记住|我(?:更|通常|平时|比较)?(?:希望|喜欢|习惯|偏好)|都|写作|写(?!得|法)|在|的|发|上|公众号|小红书|文章|笔记|文案|时|里|中|尽量|最好|一律){0,15}/u, '')
  const method = styles.find(([pattern]) => pattern.test(phrase))?.[1]
  if (method) return {sensitive:false,method}
  // Unknown instructions may contain personal context. Never learn them
  // silently, even on repetition. Do not treat general tasks as candidates.
  if (enduring.test(text) || /^(?:开头|结尾|标题|语气|文风|写作|文章|笔记|排版|公众号|小红书)/u.test(text))
    return {sensitive:true,method:text}
}

export function learn(text: string, previousInputs: readonly string[] = []): StyleDecision {
  const current = candidate(text)
  if (current?.sensitive && !current.method) return current
  if (current?.method && (enduring.test(text.trim()) ||
    previousInputs.some(input => candidate(input)?.method === current.method))) return current
  return {sensitive:false}
}

export function extract(text: string, feedback: readonly string[] = []) {
  const content = text.slice(0, 20000)
  const domain = [content, ...feedback].join('\n')
  const name = /小红书/u.test(domain) ? '小红书笔记助手' :
    /公众号|微信推文/u.test(domain) ? '公众号写作助手' :
    /口播|视频脚本|分镜/u.test(domain) ? '短视频脚本助手' : '写作助手'
  const methods = new Set<string>()
  for (const input of feedback) {
    // Keep the approved vocabulary even when a correction is accompanied
    // by a one-off requirement. Never split quotations or opt-outs.
    if (ambiguous.test(input) || blocked.test(input)) continue
    for (const clause of input.split(/[，,。；;]/u)) {
      const rule = candidate(clause)
      if (rule?.method && !rule.sensitive) {
        methods.delete(rule.method)
        methods.add(rule.method)
      }
    }
  }
  if (/^(?:核心观点|结论|摘要|先说结论|一句话)/u.test(content.trim())) methods.add('开头先说结论')
  if (/^(?:#{1,4} |[一二三四五六七八九十\d]+[、.])/mu.test(content)) methods.add('用小标题划分层次')
  if (/(?:例如|比如|举个例子|案例)/u.test(content)) methods.add('用具体案例解释观点')
  if (/下一步|行动建议/u.test(content.slice(-250))) methods.add('结尾给出下一步建议')
  const sentences = content.split(/[。！？\n]/u).map(s => s.trim()).filter(Boolean)
  if (sentences.length >= 3 && sentences.every(s => s.length <= 30)) methods.add('多用短句')
  if (!methods.size) methods.add('围绕读者关心的问题组织内容')
  methods.add('核对事实并注明来源')
  return {name,description:'按约定的结构和文风起草、润色和校对' + name.replace(/(?:写作)?助手$/u,'') + '内容',methods:[...methods].reduce<string[]>(mergeStyle, [])}
}
