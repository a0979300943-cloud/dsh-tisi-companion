# 蒂西-Tisi

![蒂西](assets/icon-180.png)

一个独立的 DSH 中文聊天预设，附带一只会动、能聊天的 Windows 桌宠和一个本地视频工具箱。蒂西有点嘴快，适合聊日常、听你吐槽，也能陪你理一理思路。它不会替换默认预设。

0.4.0 给散步加了四张随机立绘：每次开始走动，蒂西会从四张透明贴纸里随机选一张，这次走完前不会换图。原来的眨眼、拖动、摸头、睡觉、托盘和文字聊天没有改动。0.3.0 补上了桌宠，原有的 `tisi_local_video` 继续保留，用来查看本地视频信息、抽取画面、读取字幕或用 Windows 离线听写转录音轨。仅支持 Windows；视频工具不上传视频，也不下载网址。

## 安装与启用

1. 在支持插件和会话预设的 DeepSeek Harness 中配置好模型。
2. 下载 **GitHub Release 里的安装包**并解压。Release 包内含 `bin/` 下的 FFmpeg 和听写程序；直接克隆源码仓库不含 FFmpeg。
3. 在插件页添加包含 `package.json` 的解压目录并启用，或安装 Release 里的 `.tgz`。若宿主提示重启，按提示操作。
4. 新建会话，选择“蒂西-Tisi”。可以试试：“今天先别给建议，听我吐槽一下。”

当前公开包按 DSH `^0.3.0-rc.4` 校验，实际验证版本为 `0.3.0-rc.4`。

## 桌宠

为了让桌宠窗口显示在桌面上，本机还需要 Windows 版 Python 3 和 PySide6。安装依赖：

```powershell
python -m pip install -r pet\requirements.txt
```

插件启用时会从 `PATH` 里寻找第一个能导入 PySide6 的 `pythonw.exe` 或 `python.exe`，然后启动桌宠。也可以用环境变量 `TISI_PET_PYTHON` 指定解释器的完整路径。没装 Python 或 PySide6 时，桌宠不会启动，聊天预设和视频工具仍可使用。

桌宠是一个透明的置顶小窗口，左键拖动，单击或双击摸摸头；右键可以聊天、让它说句话、散步、睡觉、叫醒、切换置顶或自动散步、调整到 100% / 125% / 150%，也可以退出。每次开始散步会从四张走路立绘中随机挑一张，这次散步期间保持同一张；站着、眨眼和睡觉仍是原来的两张表情。托盘图标可显示或隐藏它。桌宠关闭后，从托盘重新显示或右键菜单都能接着用。

右键“和蒂西聊天…”会打开普通聊天窗口。第一次发送时，插件会在 DSH 默认工作区里新建一个绑定“蒂西-Tisi”预设的会话；之后的聊天继续用这一个会话，连续发送按整轮排队。回复显示在桌宠聊天窗口里，长回复不会被截断；发送后窗口保留，可以接着打草稿。聊天记录属于 DSH 会话，窗口里的显示记录在同一次运行中保留。

桌宠的设置、单实例锁、临时本机聊天入口和上次使用的会话编号放在 `%LOCALAPPDATA%\Tisi\pet`，不会写进插件源码目录。临时聊天入口只监听 `127.0.0.1`，需要每次运行随机生成的令牌；DSH 退出或插件停用后会删除。源码仓库不包含本机的设置、会话编号或聊天记录。

## 视频工具箱

工具由模型在需要时调用，你也可以直接说明本地视频路径和想做的事。界面里不用敲命令。

- `info`：用 ffprobe 返回时长、分辨率、编码、音轨和内嵌字幕信息。只读，不创建输出目录。
- `frames`：用 ffmpeg 把指定时间点或均匀抽取的画面保存成 PNG。支持 `times_ms` 或 `count`，每次最多 24 帧；返回图片路径、时间和 `manifest.json`。让模型看图时会使用宿主的 `read_image`。
- `transcribe`：`mode="auto"` 先读取内嵌字幕或同名的 `.srt`、`.vtt`、`.ass`、`.ssa` 字幕，找不到再用音轨离线听写。也可指定 `mode="subtitle"` 或 `mode="audio"`。结果包含带时间戳的文本、SRT 和 JSON。

限制：

- 只处理本机常见视频文件，不接受 URL；没有 B 站或其他在线导入功能，没有 cookies 参数。
- 音轨听写每次最多 15 分钟，`chunk_seconds` 为 4–30 秒，默认 10 秒。时间戳是分段级范围，不是逐字对齐；识别质量取决于 Windows 已安装的语音识别器，中文环境优先用 `zh-CN`，人名和专名可能出错。
- 没有可用字幕或语音识别器时会明确报错，不会把猜测当转录结果。
- 转写、抽帧可能较慢，工具最多运行 300 秒；取消会停止正在运行的子进程并清理临时音频。

### 输出与隐私

抽帧和转写会写入用户数据目录，默认是 `%LOCALAPPDATA%\Tisi\video`，每次操作一个独立文件夹。需要换位置时，在启动 DSH 前设置环境变量 `TISI_VIDEO_OUTPUT_DIR`。工具插件不读取你的 DSH 配置，也不需要 API key。

视频和音频只交给本机的 ffmpeg、ffprobe 和听写程序。工具本身不上传；但如果你让模型读取抽出的画面或转录文本，这些内容会作为会话输入发给你选定的模型服务商，并适用其计费与数据政策。音轨临时 WAV 会在任务结束后删除，输出文件夹会保留，需自行清理。

## 不包含

没有图片编辑或通用图片处理工具；看图使用宿主自带的图片读取能力。没有微信、群聊、后台消息、屏幕读取、鼠标操作、桌面自动化或浏览器操作。桌宠的聊天绑定一个新建的普通会话，不会在后台额外联系其他会话。0.1.0 的纯聊天预设仍可使用。

## 开发与测试

需要 Node.js、Windows 和仓库 `bin/` 中的三个运行程序：`ffmpeg.exe`、`ffprobe.exe`、`TisiTranscribe.exe`。前两个是体积较大的第三方程序，只在 Release 包中分发；`TisiTranscribe.exe` 由 `native/TisiTranscribe.cs` 编译，并已随仓库提供。可在 Windows 上运行 `npm test`：它会生成临时的视频夹具和模拟 DSH 会话，测试视频、启动器、聊天串行和本机入口，不读取个人视频、配置或聊天记录，结束后自动清理。

桌宠界面另有一组使用 PySide6 的离线测试，需要在 Windows 上设置 `QT_QPA_PLATFORM=offscreen` 后运行 `python -m unittest discover -s pet\tests -p "test_*.py" -v`。测试只使用临时目录和回环 HTTP 模拟，不开真正的聊天会话。

## English

An opt-in Chinese roommate persona for DeepSeek Harness, with a draggable Windows desktop pet and a local video toolbox. Enable the release package, select 蒂西-Tisi in a new session, and use your configured model under its billing and data policies.

Tool `tisi_local_video` inspects local videos, extracts up to 24 PNG frames, and transcribes embedded or sidecar subtitles or speech. Speech transcription uses the installed Windows recognizer and is limited to 15 minutes per call, with chunk-level timestamps. Outputs go to `%LOCALAPPDATA%\Tisi\video` (override with `TISI_VIDEO_OUTPUT_DIR`). The tool does not fetch online videos or upload media itself; frames or text shown to a model become model inputs. Install the GitHub Release package, which bundles the FFmpeg executables; a source checkout does not.

The desktop pet is a frameless, transparent window with animation, dragging, reactions, walking, sleeping, a tray menu and text chat. It needs Python 3 with PySide6 (`pip install -r pet\requirements.txt`); optional override: `TISI_PET_PYTHON`. The launcher checks interpreters on `PATH` for PySide6. Chat creates or reuses one DSH session with the 蒂西-Tisi preset and displays replies in the pet's normal chat window. Settings, a session ID and a loopback endpoint token live under `%LOCALAPPDATA%\Tisi\pet`; source archives contain no local history or credentials. There is no WeChat, messaging bridge, screen capture, mouse control or desktop automation.
