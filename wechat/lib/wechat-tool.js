const PARAMETERS = {
  type: 'object',
  properties: {
    action: {
      type: 'string',
      enum: ['status', 'send'],
      description: 'status 查看微信桥状态；send 仅用于维护测试，给用户的微信发一条纯文字消息。',
    },
    text: {
      type: 'string',
      description: '仅 send 使用：要发给用户的测试文字。微信会话里的正式回复由桥自动发送，不要再调用这个工具发同样的内容。',
    },
  },
  required: ['action'],
  additionalProperties: false,
}

function fail(message) {
  throw new Error(`tisi_wechat: ${message}`)
}

export function createTisiWechatTool(bridge) {
  return {
    name: 'tisi_wechat',
    description: '查看蒂西官方 iLink 微信桥的连接、队列、错误、媒体及未知消息类型统计，或仅在维护测试时给用户发纯文字。仅接受用户的文字、语音转写、图片、视频及接口实际下发的分享字段；不处理文件、群聊、审批，不读取浏览器登录态。正式回复由桥发送，不要重复发送。',
    parameters: PARAMETERS,
    timeoutMs: 60000,
    isConcurrencySafe: false,
    output: {
      schema: { type: 'object', additionalProperties: true },
      render(_args, value) {
        return [{ type: 'text', text: JSON.stringify(value, null, 2) }]
      },
    },
    async execute(args) {
      if (!args || typeof args !== 'object' || Array.isArray(args)) fail('参数必须是对象')
      for (const key of Object.keys(args)) {
        if (key !== 'action' && key !== 'text') fail(`不认识的参数：${key}`)
      }
      if (args.action === 'status') {
        if (args.text !== undefined) fail('status 不接受 text')
        return { ok: true, action: 'status', bridge: bridge.status() }
      }
      if (args.action === 'send') {
        if (typeof args.text !== 'string' || args.text.trim() === '') fail('send 需要非空的 text')
        const result = await bridge.sendOwnerText(args.text)
        return { ok: true, action: 'send', ...result }
      }
      fail('action 只能是 status 或 send')
    },
  }
}
