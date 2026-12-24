import { extractWeixinText } from './ilink-client.js'

const CARD_FIELDS = ['appmsg', 'app_msg', 'appmsg_item', 'app_msg_item', 'link', 'link_item']
export const MAX_UNKNOWN_ITEM_TYPES = 32

export function extractBilibiliLinks(value) {
  if (typeof value !== 'string') return []
  const candidates = value.replace(/&amp;/g, '&').match(/https?:\/\/[^\s<>"'\[\]，。！？；、（）]+/gi) ?? []
  return [...new Set(candidates.filter(candidate => {
    try {
      const url = new URL(candidate.replace(/[),.!?;]+$/, ''))
      if (url.username || url.password || url.port) return false
      if (url.hostname === 'b23.tv') return /^\/[A-Za-z0-9_-]+\/?$/.test(url.pathname)
      if (url.hostname !== 'bilibili.com' && !url.hostname.endsWith('.bilibili.com')) return false
      return /^\/video\/(?:BV[0-9A-Za-z]+|av\d+)\/?$/i.test(url.pathname)
        || /^\/bangumi\/play\/(?:ep|ss)\d+\/?$/i.test(url.pathname)
    } catch {
      return false
    }
  }).map(candidate => candidate.replace(/[),.!?;]+$/, '')))]
}

function object(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function cardText(value, depth = 0) {
  if (typeof value === 'string') return extractBilibiliLinks(value)
  if (!object(value) || depth > 2) return []
  const parts = []
  for (const key of ['title', 'description', 'des', 'desc', 'url']) {
    if (typeof value[key] === 'string' && value[key].trim() !== '') parts.push(value[key].trim())
  }
  for (const key of CARD_FIELDS) parts.push(...cardText(value[key], depth + 1))
  return parts
}

function itemType(item) {
  const raw = item?.type
  if (typeof raw !== 'number' && !(typeof raw === 'string' && /^\d+$/.test(raw))) return 'unknown'
  const type = Number(raw)
  return Number.isSafeInteger(type) && type >= 0 ? type : 'unknown'
}

export function extractWeixinShare(message) {
  const parts = []
  const unknownTypes = []
  const items = Array.isArray(message?.item_list) ? message.item_list : []
  for (const item of items) {
    const type = itemType(item)
    const text = extractWeixinText({ item_list: [item] })
    if (text !== '') parts.push(text)
    parts.push(...cardText(item))
    const hasPayload = object(item) && Object.entries(item)
      .some(([key, value]) => key !== 'type' && value !== null && value !== undefined && value !== '')
    if (![1, 2, 3, 5].includes(type) && hasPayload) unknownTypes.push(type)
  }
  parts.push(...cardText(message))
  const text = [...new Set(parts)].join('\n')
  return {
    text: text || (unknownTypes.length > 0
      ? '（这条微信包含暂未支持的消息类型，内容无法识别。请如实说明，并请用户补发文字或链接。）' : ''),
    unknownTypes,
  }
}
