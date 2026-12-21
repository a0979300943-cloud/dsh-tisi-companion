# 蒂西-Tisi

![蒂西](assets/icon-180.png)

一个独立的 DSH 中文聊天预设，附带一个本地视频工具箱。蒂西有点嘴快，适合聊日常、听你吐槽，也能陪你理一理思路。它不会替换默认预设。

0.2.0 提供：`tisi_local_video`，用来查看本地视频信息、抽取画面、读取字幕或用 Windows 离线听写转录音轨。仅支持 Windows；不上传视频，也不下载网址。

## 安装与启用

1. 在支持插件和会话预设的 DeepSeek Harness 中配置好模型。
2. 下载 **GitHub Release 里的安装包**并解压。Release 包内含 `bin/` 下的 FFmpeg 和听写程序；直接克隆源码仓库不含 FFmpeg。
3. 在插件页添加包含 `package.json` 的解压目录并启用，或安装 Release 里的 `.tgz`。若宿主提示重启，按提示操作。
4. 新建会话，选择“蒂西-Tisi”。可以试试：“今天先别给建议，听我吐槽一下。”

当前公开包按 DSH `^0.3.0-rc.4` 校验，实际验证版本为 `0.3.0-rc.4`。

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

没有图片编辑或通用图片处理工具；看图使用宿主自带的图片读取能力。没有桌宠窗口、跨会话记忆、微信、后台消息、桌面控制、鼠标或浏览器操作。0.1.0 的纯聊天预设仍可使用。

## 开发与测试

需要 Node.js、Windows 和仓库 `bin/` 中的三个运行程序：`ffmpeg.exe`、`ffprobe.exe`、`TisiTranscribe.exe`。前两个是体积较大的第三方程序，只在 Release 包中分发；`TisiTranscribe.exe` 由 `native/TisiTranscribe.cs` 编译，并已随仓库提供。可在 Windows 上运行 `npm test`，测试在临时目录生成视频夹具，不读取个人视频或微信数据，结束后自动清理。

## English

An opt-in Chinese roommate persona for DeepSeek Harness, with a local Windows video toolbox. Enable the release package, select 蒂西-Tisi in a new session, and use your configured model under its billing and data policies.

Tool `tisi_local_video` inspects local videos, extracts up to 24 PNG frames, and transcribes embedded or sidecar subtitles or speech. Speech transcription uses the installed Windows recognizer and is limited to 15 minutes per call, with chunk-level timestamps. Outputs go to `%LOCALAPPDATA%\Tisi\video` (override with `TISI_VIDEO_OUTPUT_DIR`). The tool does not fetch online videos or upload media itself; frames or text shown to a model become model inputs. Chat and video only: no desktop pet, persistent memory, messaging integration, desktop control, or general image editing. Install the GitHub Release package, which bundles the FFmpeg executables; a source checkout does not.
