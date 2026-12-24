# 微信桥（可选）

`wechat/index.js` 注册 `tisi_wechat` 并创建微信桥。`wechat.enabled` 默认关闭；关闭时仍会注册只读状态工具，但不会轮询、发送消息或读取机器人令牌。这个模块不向包内写死任何账号、令牌或维护者路径。

启用后，桥通过 HTTPS 长轮询微信 iLink 机器人接口，只接受配置的 `ownerUserId` 私聊中的文字、图片与视频。每收到一条真实用户消息，会在指定 `workspaceDir` 中创建或复用一个绑定的 DSH 会话，将回复按微信短文本方式发回。同一机器人的同一账号只能有一个消费者；启用本桥前应停用其他正在轮询它的桥，否则会互抢更新。它不处理群聊、好友请求、文件、审批、付款或任意指令型卡片，不读取浏览器 Cookie，也不绕过微信限制。

## 配置

```yaml
wechat:
  enabled: true
  botId: your-bot-id
  tokenRef: YOUR_DSH_CREDENTIAL_NAME
  ownerUserId: your-owner-user-id
  workspaceDir: D:\your-workspace
  stateFile: D:\your-data\tisi\wechat-state.json
  inboxDir: D:\your-data\tisi\inbox
```

- `tokenRef` 指向 DSH credentials 中的机器人令牌名称，不是令牌本身。未提供令牌名、用户标识或解析不到凭据时不会假装已连接。
- `ownerUserId` 是唯一可信发送者与回复对象。其他人的消息会被忽略。公开仓库里的示例是占位符，实际的机器人 ID 和用户 ID 属于私人配置。
- `baseUrl` 默认 `https://ilinkai.weixin.qq.com/`，客户端只接受官方 HTTPS 主机，防止令牌被发往任意地址。
- `workspaceDir` 默认是当前进程工作目录，建议明确指定；`stateFile` 默认在插件目录的 `wechat/data/state.json`，实际部署建议改到独立可写目录以免升级覆盖；`inboxDir` 默认在工作区的 `微信收件箱/`。
- 超时、回复长度、媒体大小、重试次数、等待提示等可由 `wechat/lib/config.js` 的字段调整；限制值是安全上界，不建议为排障而放宽。

## 数据与媒体

桥的状态是私人运行数据：包含机器人/用户关联、会话 ID、轮询游标、已见消息窗口、未完成回复的分段进度、未知消息计数及临时媒体元数据。`stateFile` 缺失时从空状态开始，损坏时会保留坏文件副本并重置。公开分发包从不包含维护者实际状态。

收到的图片和视频按协议提供的媒体信息解密到 `inboxDir`，文件名随机生成；只允许官方 CDN 主机、受信任路径、HTTPS、有限大小与重定向。下载失败的标题或内容不会被当作已看见的媒体。媒体地址与解密参数可能过期，桥会在有限次数内重试；最终失败时会如实说明没收到。图片、视频与转录文字一旦进入模型会话，就适用模型服务商的隐私与计费政策。使用后应根据自己的数据保留规则清理收件箱。

## 工具与已知边界

`tisi_wechat` 的 `status` 返回 `enabled`、`running`、`phase`、`connected`、队列、上次错误和媒体统计，用于检查故障。`send` 只用于维护测试，在启用且已连接时给所有者发一条纯文字；不要用它重复发送一轮正式回复。若主动发送返回 `ret=-2 prepare failed`，先让所有者从微信发来一条消息以建立会话上下文，不要循环重试或把提示当成登录失效。

协议请求形状参考了 `@xmanrui/dsh-im` 的公开实现，但本模块没有运行时依赖它，也不兼容它的私有状态格式作为公共接口；`wechat/scripts/import-xmanrui-state.mjs` 是迁移助手，只应在明确知道旧状态位置时使用，且旧状态绝不提交到仓库。
