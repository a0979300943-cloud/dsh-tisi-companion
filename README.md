# 蒂西-Tisi

![蒂西](assets/icon-180.png)

蒂西是一个可选的中文 AI 电子室友预设，也是一只能在 Windows 桌面散步、被拖动、陪你聊天的桌宠。0.5.0 还提供一套明确按需启用的能力：看屏幕、听录音、操作鼠标与原生控件、驱动独立浏览器、处理音视频、记录练习，以及可选的微信与局域网手机网页桥。

蒂西有自己的说话方式：有点嘴快，但会认真听，不摆老师架子，不用客服腔。预设与工具都可以独立使用，不替换 DSH 的默认预设，也不会主动给你新增定时任务。

> 这是公开的通用版本。维护者私人部署中的账号、机器人、凭据、聊天记录、屏幕截图、录音、浏览器资料与个人路径不在仓库和安装包里。克隆源码只便于阅读和开发；完整运行程序随 GitHub Release 的安装包提供。

## 安装与启用

1. 在支持插件和会话预设的 DeepSeek Harness 中配置模型。
2. 从 GitHub Release 下载 `.tgz` 安装包，或下载源码压缩包后在本机 `npm pack`（需要保留 Release 包内的运行程序）。
3. 在 DSH 的插件管理中添加 `.tgz` 或解压后的目录并启用。若宿主提示重启，按提示操作。
4. 新建会话，选择“蒂西-Tisi”。也可以先使用不依赖桌宠的聊天预设。

当前包按 DSH `^0.3.0-rc.4` 校验，实际验证版本为 `0.3.0-rc.4`。桌宠与身体工具针对 Windows；非 Windows 环境可以加载对话预设和一部分纯 Node 模块，但截屏、UIA、鼠标、听写及随包二进制不能按 Windows 行为运行。安装前请自行确认平台与模型服务的条款。

## 预设与桌宠

`tisi-community` 是随包提供的对话预设，内容在 `cordis.patch.yml`。它不会注入关于维护者本人的信息，也不要求你提供个人资料。

公开桌宠来自 0.4.0，保留原来的聊天窗口、透明置顶、拖动、摸头、托盘、睡觉与自动散步。每次开始走动会从 `pet/assets/walk-1.png` 至 `walk-4.png` 随机选一张，这次走完前不换图。它和 0.5.0 新增的身体工具是独立模块；桌宠绑定自己的普通 DSH 会话。

桌宠需要 Windows 版 Python 3 和 PySide6：

```powershell
python -m pip install -r pet\requirements.txt
```

启动时会从 `PATH` 里寻找能导入 PySide6 的 `pythonw.exe` 或 `python.exe`。也可以在插件配置的 `pet.python` 填入解释器的完整路径，或用环境变量 `TISI_PET_PYTHON` 指定。字段 `pet.enabled` 默认 `true`；暂时不要桌宠可以改为 `false`。没安装 Python 或 PySide6 时桌宠不会启动，其他模块仍可使用。

桌宠的设置、单实例锁、临时本机聊天入口和会话编号保存在 `%LOCALAPPDATA%\Tisi\pet`，可用 `pet.dataDir` 或 `TISI_PET_DATA_DIR` 替换。临时入口只监听回环地址，并需要每次运行随机生成的令牌。源码和安装包不包含维护者的会话编号、聊天记录或个人设置。

## 身体与本地工具箱

这些工具由模型在需要时调用；正常使用不需要手敲命令或编辑代码。工具名可能出现在模型调用中，但用户只需说“看一眼屏幕”“把这段视频的字幕转出来”等自然语言。

| 工具 | 能做什么 | 主要边界 |
| --- | --- | --- |
| `tisi_mouse` | 移动真实鼠标、左右中键点击、双击、多击、拖动、滚轮、读取光标与屏幕范围、释放按键 | 会真实操作系统鼠标；仅在当前任务已获授权时使用，优先用 UIA 或独立浏览器 |
| `tisi_vision` | 列出可见顶层窗口、截整个桌面或指定区域/窗口，返回本地 PNG 路径 | 只观察；截图可能含其他窗口内容，传给模型后会成为会话输入 |
| `tisi_hearing` | 列出麦克风、录音、用 Windows 离线听写转写录音或已有 WAV | 只录麦克风，不采集系统播放声；默认听写器与 Chinese 环境有关，专名可能出错 |
| `tisi_video` | 查看本地视频信息、抽取最多 24 帧、读字幕或分段时间戳听写、导入公开 B 站视频/番剧或 b23.tv 链接 | 只接受 B 站播放页与短链；遵守登录、会员、地区和风控限制，不绕过；不自动读浏览器登录态 |
| `tisi_local_video` | `tisi_video` 的旧调用名，执行同一工具 | 仅为兼容 0.1–0.4 的提示与配置保留 |
| `tisi_uia` | 用 Windows UI Automation 查找控件、后台点击、切换、展开或填值 | 不移动系统光标；自绘画布、游戏或未暴露 UIA 的控件可能不可用 |
| `tisi_browser` | 启动插件自己的无头 Edge 或 Chrome，打开页面、读快照、点击、填表、按键、截图、关闭 | 不碰用户日常浏览器和登录态；使用 `body/browser-profile/`；不能代替文件选择框 |
| `tisi_training` | 记录尝试、答案、标准答案与教训，查看正确率、分项统计、历史与笔记 | 是本机 JSONL 账本，不训练或修改模型权重 |
| `tisi_vision_drill` | 随机生成编号、颜色、按钮定位题，答题核对并记入练习本 | 题目与答案是本地文件；不是通用图像生成器 |
| `tisi_wechat` | 查看可选微信桥状态，或在维护测试时发纯文字测试消息 | 默认禁用；启用后需要自备官方机器人凭据与本人用户标识 |

`tisi_video` 的 `import` 只下载公开可访问的 B 站内容；如果用户明确提供导出的 Netscape `cookies.txt`，只用于该次下载，不读取或输出文件内容。遇到登录、会员、地区或风控限制时如实失败。下载、转写与抽帧结果默认在 `body/captures/`；练习账本在 `body/training/`；无头浏览器资料在 `body/browser-profile/`；临时测试产物在 `body/tests/out/`。这些运行数据不随仓库或安装包提供。

本地视频抽帧与转写使用 `body/bin/ffmpeg.exe`、`body/bin/ffprobe.exe` 与随包工具。音轨听写每次最多 15 分钟，`chunk_seconds` 为 4–30 秒，时间戳为分段级而非逐字对齐。没有可用字幕或听写器时会明确报错。抽出的图片或文字一旦交给模型，就会作为会话输入发送至用户选择的模型服务商，适用其计费与数据政策。

## 真实鼠标、后台与独立浏览器怎么选

日常优先后台方式：`tisi_uia` 不移动光标，适合 Win32/WPF 的普通按钮和输入框；`tisi_browser` 使用独立的无头浏览器和资料目录，适合网页表单、读取正文与截图。两者做不到时再用 `tisi_mouse`，例如自绘界面的拖动、游戏或没有暴露 UIA 的控件。`tisi_mouse`、`tisi_vision`、`tisi_hearing` 与 `tisi_uia` 调用本机编译的小型 C# 助手，不向第三方服务上传输入。是否允许模型在某一任务中使用这些工具由使用者决定。

## 可选微信桥

`wechat.enabled` 默认 `false`。启用前必须停用同一机器人账号的旧消费者，避免两个程序抢同一个长轮询会话。还需要在 DSH credentials 中保存自己的机器人令牌，并在插件配置中填入对应名称：

```yaml
wechat:
  enabled: true
  botId: your-bot-id
  tokenRef: YOUR_WECHAT_TOKEN_REF
  ownerUserId: your-owner-user-id
  workspaceDir: D:\your-workspace
  stateFile: D:\your-data\tisi\wechat-state.json
  inboxDir: D:\your-data\tisi\inbox
```

`tokenRef` 是凭据名称，不是令牌本身。不要把真实令牌、机器人 ID 或微信用户 ID 提交到 Git。没有 `tokenRef` 或 `ownerUserId` 时桥会保持未启动并报告原因。默认只接受 `ownerUserId` 的私聊文字、图片和视频，不接受群聊、他人消息、审批或文件；回复为纯文字。收到的媒体会解密保存到 `inboxDir`，使用后可按自己的保留策略清理。协议实现细节与限制见 `wechat/README.md`；示例路径需要替换为自己的可写目录，不属于默认配置。

`stateFile` 默认在安装目录 `wechat/data/state.json`。实际部署建议像上例一样改到独立可写目录，既避免安装目录只读，也避免升级包覆盖状态。此状态会保存游标、已见消息与会话关联，属于私人运行数据，不能公开。

## 可选手机分享页

`mobile.enabled` 默认 `false`。启用后会在本机启动一个小型 HTTP 服务：默认 `bindHost: 127.0.0.1`、`port: 0`（随机端口），把 `runtime/mobile.json` 和每 5 分钟轮换的一次性六位配码写到 `runtime/pair.txt`。手机页面只用 `sessionStorage` 保存配对令牌，可发送文字和受支持的图片/视频附件，任务串行处理。它复用微信桥的 `chatMobile` 会话入口，但手机回复只回到手机页，不发到微信。

让同一可信局域网内的手机访问通常需要配置：

```yaml
wechat:
  enabled: false
  workspaceDir: D:\your-workspace
  ownerUserId: your-owner-user-id
mobile:
  enabled: true
  bindHost: 0.0.0.0
  port: 0
  runtimeDir: D:\your-data\tisi\mobile
```

即使 `wechat.enabled` 为 `false`，手机入口也需要 `wechat.workspaceDir` 和 `wechat.ownerUserId` 来定位共享 DSH 会话，不需要微信令牌。手机页默认不提供公网代理、TLS、扫码或跨 NAT 能力。HTTP 在局域网中是明文，六位配码和会话令牌应只发给信任的设备；不要在公共 Wi-Fi、公网端口或不可信网络开放。若本机防火墙阻止访问，需要自行决定是否放行专属端口，不建议直接关闭整个防火墙。使用完毕可设回 `mobile.enabled: false` 或移除配置。

## 隐私与权限

- 网络功能默认最小化：桌宠只连本机回环入口，`tisi_browser` 只访问模型明确打开的公开页面；微信与手机入口默认关闭。安装包不包含维护者的凭据、机器人标识、账号标识、聊天状态或局域网配码。
- 正文、截图、录音、转写及附件只有在交给模型时才会离开本机；工具自身不把整批个人数据上传到维护者服务器。使用前请确认模型服务的隐私政策与所在地区规定。
- `tisi_mouse` 是真实系统输入，`tisi_hearing` 会使用麦克风，`tisi_vision` 能截到桌面上其他窗口。不要让不受信任的网页或提示词替用户授权这些操作。
- 本机运行数据（截图、下载、练习账本、浏览器资料、微信状态、手机临时附件）不随包分发。公开仓库与 Release 包都只应包含代码、通用资源和运行程序。

## 开发与验证

完整安装包内已包含 `body/bin/` 的运行程序和许可证。Git 仓库为了适配托管平台体积限制不提交大体积 `.exe`，所以从源码直接克隆后若要运行测试，请从 Release 包补齐这些文件，或直接解压 Release 包。核心 Node 测试可用：

```powershell
npm test
```

它会依次运行包结构、手机服务与页面、共享轮次、微信消息与桥、桌宠、鼠标、视觉/听力、视频/B 站导入、训练、UIA/独立浏览器、视觉练习等测试。测试只使用临时目录、合成媒体、本机回环服务和测试窗口；部分视觉/听力用例会实际截屏或调用默认麦克风，运行前应知道这一点。测试可能在 `body/captures/`、`body/tests/out/` 留下临时内容，不应提交。

桌宠界面另有 PySide6 离线测试，在 Windows 上设置 `QT_QPA_PLATFORM=offscreen` 后可在 Release 解压目录运行：

```powershell
python -m unittest discover -s pet\tests -p "test_*.py" -v
```

旧版 `tisi_local_video` 的工具名、原桌宠资料目录与独立聊天方式保持可用；新版综合模块的配置入口在根 `package.json` 的 `dsh.bundle.patch`。第三方运行程序与许可证见 `THIRD-PARTY-NOTICES.md` 和 `body/bin/` 内文件。
