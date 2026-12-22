# Third-party notices

The release package includes unmodified third-party executables used as local subprocesses:

- `body/bin/ffmpeg.exe`, `body/bin/ffprobe.exe`: FFmpeg 9.1-essentials_build from [Gyan's FFmpeg builds](https://www.gyan.dev/ffmpeg/builds/). Project: [FFmpeg](https://ffmpeg.org/). License: GNU General Public License version 3; the included build reports `--enable-gpl --enable-version3`. The full license text is in `body/bin/FFMPEG-LICENSE.txt`. Corresponding source and build information are available from the linked project and binary provider. These executables are separate programs invoked as subprocesses; the plugin's other files are not part of FFmpeg.
- `body/bin/yt-dlp.exe`: yt-dlp 2026.12.12. Project: [yt-dlp](https://github.com/yt-dlp/yt-dlp). The included executable is distributed under the Unlicense; see `body/bin/YT-DLP-LICENSE.txt`. It is invoked only for an explicitly requested, supported public Bilibili URL.

The following small helpers are built from the C# sources in `body/native/` in this repository. They use Windows/.NET system APIs available through the installed .NET Framework and do not bundle a separate speech engine or third-party library: `TisiHearing.exe`, `TisiMouse.exe`, `TisiUia.exe`, `TisiVision.exe`, and `TisiVisionDrill.exe`. Source files are included for inspection and rebuilding.

The public DSH plugin uses DSH's own runtime for models and conversation. That runtime, user-selected model providers and the desktop pet dependency PySide6 have their own licenses and terms; they are not relicensed by this repository.
