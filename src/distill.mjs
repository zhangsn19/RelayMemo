// Extract short, explicitly stated facts locally. The archive keeps the original text.
function safeText(text) {
  return text
    .replace(/```[\s\S]*?(?:```|$)/g, '\n')
    .replace(
      /-----BEGIN [^-\n]*PRIVATE KEY-----[\s\S]*?(?:-----END [^-\n]*PRIVATE KEY-----|$)/gi,
      '[redacted]',
    )
    .replace(
      /\b(?:gh[pousr]_[\w-]{16,}|github_pat_[\w-]{16,}|sk-[\w-]{16,}|AKIA[A-Z0-9]{16})\b/g,
      '[redacted]',
    )
    .replace(
      /(\b(?:password|passwd|api[_-]?key|secret|access[_-]?token|authorization)\b["']?\s*[:=]\s*)(?:bearer\s+)?(?:"[^"\n]*"|'[^'\n]*'|[^\s,;]+)/gi,
      '$1[redacted]',
    )
}

const uncertain =
  /[?？]|(?:什么|如何|怎么|为什么|能不能)|(?:呢|吗)[。.!！\s]*$|^(?:如果|假如|举例|例如|比如|能否|能不能|为什么|怎么|是否|假设|if\b|for example\b|suppose\b|maybe\b|should we\b|we could\b)/i
const example = /例如|比如|举个例子|举例|for example|for instance|e\.g\./i
const introduction =
  /^(?:请(?:你)?(?:记住|记下)|记住|请牢记|remember(?: that)?\b|decision\b|决定|约定|偏好|preference\b)\s*[：:,，]?\s*/i
const preference =
  /我(?:更|比较)?(?:喜欢|习惯|倾向|偏好)|(?:^|[，,])(?:以后|今后)(?:都|请|要|用|按|使用|希望)|默认|每次都|一律|\b(?:i prefer|we prefer|always use|by default|default to)\b/i
const decision =
  /决定|确定采用|统一(?:使用|用|导出|采用)|(?:项目|系统|架构图).{0,18}(?:使用|采用|交付)|^(?:使用|采用|保留).{2,60}(?:作为|用于)|\b(?:we (?:decided|agreed|chose|use)|the project uses|decision is|decided to)\b/i
const result =
  /^(?:已(?:采用|确定|决定|切换到)|最终(?:采用|确定)|(?:we )?(?:adopted|settled on|decided on)\b)/i
const statement = /^(?:(?:本|这个|该)项目的?|the project(?:'s)?\s+).{1,35}(?:为|是|定为|\bis\b)/i

export function distill(prompt, answer = '') {
  const facts = new Map()
  function extract(text, isUser) {
    for (const line of safeText(text).split(/\r?\n/)) {
      if (example.test(line) || /^\s*(?:>|#|\|)/.test(line)) continue
      for (const raw of line.split(/(?<=[。！？!?；;])|(?<=[.])\s+/)) {
        let body = raw
          .trim()
          .replace(/^[-*\s`「“]+|[`」”]+$/g, '')
          .trim()
        if (!body || uncertain.test(body)) continue
        body = body
          .replace(
            /[，,。.]?\s*(?:请(?:只)?回复收到|请回复确认|please (?:just )?(?:acknowledge|confirm))\s*[。.!！]?$/i,
            '',
          )
          .trim()
        const explicit = introduction.test(body)
        body = body
          .replace(introduction, '')
          .replace(/^[：:,，\s]+|[。.!！；;\s]+$/g, '')
          .trim()
        if (body.length < 3 || body.length > 300 || body.includes('[redacted]')) continue
        const code = body.match(
          /^(?:(?:(?:这个|本|该)?项目的?)?(?:测试)?代号\s*(?:改为|改成|定为|是|为|[：:])\s*|(?:the |our )?(?:project(?:'s)? )?(?:test )?codename\s*(?:is now|is|changed to|:)\s*)([^，,。;；]{1,70})$/i,
        )
        let title, key
        if (code && isUser) {
          const zh = /代号/.test(body)
          title = zh ? '项目代号' : 'Project codename'
          body = code[1].replace(/^[“「"]|[”」"]$/g, '')
          key = 'project-codename'
        } else if (
          isUser &&
          /^(?:这个|本|该)项目的/.test(body) &&
          /^.{1,48}(?:是|定为|改为|改成)/.test(body)
        ) {
          const match = body.match(
            /^(?:这个|本|该)项目的([^，。:：]{1,24}?)(?:定为|改为|改成|是)(.{1,180})$/,
          )
          if (!match) continue
          title = match[1]
          body = match[2]
          key = 'property:' + title.normalize('NFKC').toLowerCase()
        } else {
          if (!isUser && !(explicit || result.test(body))) continue
          if (
            !explicit &&
            !preference.test(body) &&
            !decision.test(body) &&
            !result.test(body) &&
            !statement.test(body)
          )
            continue
          const zh = /\p{Script=Han}/u.test(body)
          title = preference.test(raw)
            ? zh
              ? '偏好'
              : 'Preference'
            : statement.test(body)
              ? zh
                ? '项目事实'
                : 'Project fact'
              : zh
                ? '决定'
                : 'Decision'
          key =
            'statement:' +
            body
              .normalize('NFKC')
              .toLowerCase()
              .replace(/[\p{P}\p{Z}\s]+/gu, '')
        }
        facts.set(key, { key, title, body })
        if (facts.size >= 4) return
      }
    }
  }
  const request = prompt.split(/(?:^|\n)## My request:\s*/).at(-1)
  extract(request, true)
  if (
    facts.size < 4 &&
    !uncertain.test(request) &&
    !/^(?:how|what|why|can|could|should|为什么|怎么|如何|能否|能不能)/i.test(request.trim())
  )
    extract(answer, false)
  return [...facts.values()]
}
