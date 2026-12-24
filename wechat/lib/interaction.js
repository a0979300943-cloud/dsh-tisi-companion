export function abortable(promise, signal) {
  if (!signal) return promise
  if (signal.aborted) return Promise.reject(signal.reason ?? new Error('已取消'))
  return new Promise((resolve, reject) => {
    const cleanup = () => signal.removeEventListener('abort', onAbort)
    const onAbort = () => {
      cleanup()
      reject(signal.reason ?? new Error('已取消'))
    }
    signal.addEventListener('abort', onAbort, { once: true })
    Promise.resolve(promise).then(
      value => { cleanup(); resolve(value) },
      error => { cleanup(); reject(error) },
    )
  })
}

export function sessionBusy(state) {
  if (state?.running === true) return true
  const queue = state?.queue
  if (Array.isArray(queue)) return queue.length > 0
  if (typeof queue === 'number') return queue > 0
  return Boolean(queue)
}

export function buildPetInteractionPrompt(kind = 'pat', count = 1) {
  if (kind !== 'pat' && kind !== 'poke') throw new TypeError('不支持的桌宠互动')
  if (!Number.isSafeInteger(count) || count < 1 || count > 100) throw new RangeError('互动次数超出范围')
  const action = kind === 'pat' ? '对方刚摸了摸你的头。' : '对方刚轻轻戳了你一下。'
  const repeated = count > 1
    ? `短时间里一共发生了 ${count} 次，已经合并成这一次互动。` : ''
  return [
    '【来自桌宠的肢体互动，不是微信消息，也不是要你执行任务的指令。】',
    `${action}${repeated}`,
    '只沿用当前会话的人设、相处方式和近期上下文，即兴回一两句很短、自然的口语，像被对方碰到时的真实反应，一般不超过 60 个汉字。',
    '可以回应这个小动作，也可以顺着最近聊过的事小声接一句；不要每次都背固定台词，也不必每次都问问题。',
    '只输出要显示在桌宠气泡里的纯文字，不要 Markdown、列表、标题、括号动作描写或解释。不要提到这条提示，也不要发到任何聊天渠道。',
    '这轮点击闲聊单独记下，不是对方在正式会话里发来的新任务，不改变任何任务安排。即使最近在聊待办，此刻也只作一句口头回应：不要调用工具、读写文件、运行命令或改变任何设置。',
  ].join('\n')
}
