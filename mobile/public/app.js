const TOKEN_KEY = 'tisi.mobile.token'
const FILE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'video/mp4'])
const MAX_FILE = 32 * 1024 * 1024

export function validateDraft(text, file) {
  if (text.length > 2000) return '文字最多 2000 字，删掉一点再发吧。'
  if (file && !FILE_TYPES.has(file.type)) return '这个文件格式暂不支持，请选 PNG、JPEG、WebP 图片或 MP4 视频。'
  if (file && file.size > MAX_FILE) return '文件超过 32 MiB，换个小一点的吧。'
  if (!text.trim() && !file) return '先写点什么，或选一张图片、一段视频。'
  return ''
}

export function readIncomingShare(location, history) {
  const url = new URL(location.href)
  const code = new URLSearchParams(url.hash.slice(1)).get('code') || ''
  if (url.hash) history.replaceState(null, '', url.pathname + url.search)
  const parts = ['title', 'text', 'url'].map(key => url.searchParams.get(key)?.trim()).filter(Boolean)
  return { text: [...new Set(parts)].join('\n'), code }
}

export function createMobileClient({ storage, fetchImpl = globalThis.fetch, wait = ms => new Promise(resolve => setTimeout(resolve, ms)) }) {
  let token = ''
  try { token = storage.getItem(TOKEN_KEY) || '' } catch { /* In-memory pairing remains available. */ }
  function disconnect() {
    token = ''
    try { storage.removeItem(TOKEN_KEY) } catch { /* Storage can be disabled. */ }
  }
  async function request(path, options = {}, authorized = true) {
    if (authorized && !token) throw new Error('先用电脑上的配对码连接蒂西。')
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 120000)
    let result
    try {
      result = await fetchImpl(path, { ...options, signal: controller.signal, cache: 'no-store', credentials: 'omit', headers: { ...options.headers, ...(authorized ? { Authorization: `Bearer ${token}` } : {}) } })
    } catch {
      throw new Error('网络连接中断，请检查手机和电脑的连接后重试。')
    } finally { clearTimeout(timer) }
    let data
    try { data = await result.json() } catch { throw new Error('服务返回了无法读取的内容，请稍后再试。') }
    if (result.status === 401) disconnect()
    if (!result.ok) throw new Error(data.error || `请求失败（${result.status}），请稍后再试。`)
    return data
  }
  return {
    isPaired: () => Boolean(token),
    disconnect,
    async pair(code) {
      if (!code.trim()) throw new Error('填一下电脑上显示的配对码。')
      const data = await request('/pair', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: code.trim() }) }, false)
      if (typeof data.token !== 'string' || !data.token) throw new Error('没有收到有效的配对凭证，请重新配对。')
      token = data.token
      try { storage.setItem(TOKEN_KEY, token) } catch { /* Keep token in memory for this page. */ }
    },
    async send(text, file = null) {
      const error = validateDraft(text, file)
      if (error) throw new Error(error)
      const data = file
        ? await request('/upload', { method: 'POST', headers: { 'Content-Type': file.type, 'X-Tisi-Text': encodeURIComponent(text) }, body: file })
        : await request('/chat', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text }) })
      if (typeof data.id !== 'string' || !data.id) throw new Error('没有收到任务编号，请先检查电脑上的处理记录。')
      return data.id
    },
    async poll(id, onProgress = () => {}) {
      for (let attempt = 0; attempt < 400; attempt++) {
        const job = await request(`/jobs/${encodeURIComponent(id)}`)
        onProgress(job)
        if (job.status === 'done') return job.text || '蒂西已经处理完成。'
        if (job.status === 'error') {
          const error = new Error(job.error || '这次处理没有成功，稍后再试吧。')
          error.jobFailed = true
          throw error
        }
        if (!['queued', 'processing'].includes(job.status)) throw new Error('任务状态暂时无法识别，请稍后继续获取回复。')
        await wait(1500)
      }
      throw new Error('处理时间有点久，可以继续获取回复，不会重复发送。')
    },
  }
}

export function mountMobilePage(document, window) {
  const get = id => document.getElementById(id)
  let storage
  try { storage = window.sessionStorage } catch { storage = { getItem() {}, setItem() {}, removeItem() {} } }
  const client = createMobileClient({ storage })
  const incoming = readIncomingShare(window.location, window.history)
  get('message').value = incoming.text
  get('pair-code').value = incoming.code
  let file = null
  let previewUrl = null
  let busy = false
  let pendingJob = null

  function status(text, error = false) {
    get('status').textContent = text
    get('status').classList.toggle('error', error)
  }
  function refresh() {
    const paired = client.isPaired()
    get('connection').textContent = paired ? '已连接' : '等待配对'
    get('connection').classList.toggle('connected', paired)
    get('pair-panel').hidden = paired
    get('disconnect').hidden = !paired
    get('send').disabled = busy || !paired
    get('send').textContent = busy ? '正在处理…' : pendingJob ? '继续获取回复' : '发给蒂西'
    get('message').disabled = busy || Boolean(pendingJob)
    get('file').disabled = busy || Boolean(pendingJob)
    get('remove-file').disabled = busy || Boolean(pendingJob)
    get('disconnect').disabled = busy
    const count = get('message').value.length
    get('counter').textContent = `${count} / 2000`
    get('counter').classList.toggle('error', count > 2000)
  }
  function clearFile() {
    if (previewUrl) URL.revokeObjectURL(previewUrl)
    previewUrl = null
    file = null
    get('file').value = ''
    get('file-preview').hidden = true
    get('preview-image').removeAttribute('src')
    get('preview-video').removeAttribute('src')
    get('preview-video').load()
  }
  get('message').addEventListener('input', refresh)
  get('pair-form').addEventListener('submit', async event => {
    event.preventDefault()
    get('pair-button').disabled = true
    status('正在连接电脑…')
    try {
      await client.pair(get('pair-code').value)
      get('pair-code').value = ''
      status('连接好了，想说什么就发过来。')
    } catch (error) { status(error.message, true) }
    finally { get('pair-button').disabled = false; refresh() }
  })
  get('disconnect').addEventListener('click', () => {
    client.disconnect()
    pendingJob = null
    status('已断开连接，草稿还在。')
    refresh()
  })
  get('file').addEventListener('change', () => {
    const selected = get('file').files[0]
    clearFile()
    if (!selected) return
    const error = validateDraft('', selected)
    if (error) { status(error, true); return }
    file = selected
    previewUrl = URL.createObjectURL(file)
    const video = file.type === 'video/mp4'
    get('preview-image').hidden = video
    get('preview-video').hidden = !video
    get(video ? 'preview-video' : 'preview-image').src = previewUrl
    get('file-name').textContent = file.name
    get('file-size').textContent = `${(file.size / 1024 / 1024).toFixed(1)} MiB · ${video ? '视频' : '图片'}`
    get('file-preview').hidden = false
    status('附件选好了，点发送后才会上传。')
  })
  get('remove-file').addEventListener('click', () => { clearFile(); status('已移除附件。') })
  get('compose-form').addEventListener('submit', async event => {
    event.preventDefault()
    if (busy) return
    const error = pendingJob ? '' : validateDraft(get('message').value, file)
    if (error) { status(error, true); return }
    busy = true
    refresh()
    status(pendingJob ? '正在获取回复…' : file ? '正在上传附件，请先别关闭页面…' : '正在发送…')
    try {
      if (!pendingJob) pendingJob = await client.send(get('message').value, file)
      const reply = await client.poll(pendingJob, job => {
        if (job.status === 'queued') status('已经送到了，排队等蒂西看一眼。')
        if (job.status === 'processing') status('蒂西正在看，稍等一下…')
      })
      get('reply-text').textContent = reply
      get('reply').hidden = false
      pendingJob = null
      get('message').value = ''
      clearFile()
      status('回复到了。')
    } catch (error) {
      if (error.jobFailed || !client.isPaired()) pendingJob = null
      status(error.message, true)
    } finally { busy = false; refresh() }
  })
  window.addEventListener('beforeunload', event => { if (busy) { event.preventDefault(); event.returnValue = '' } })
  window.addEventListener('pagehide', () => { if (previewUrl) URL.revokeObjectURL(previewUrl) })
  status(incoming.text ? '分享内容放好了，确认后再发。' : client.isPaired() ? '连接好了，想说什么就发过来。' : '先用电脑上的配对码连一下。')
  refresh()
}

if (typeof document !== 'undefined') mountMobilePage(document, window)
