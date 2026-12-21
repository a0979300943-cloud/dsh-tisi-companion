# Third-party notices

The release package includes the following unmodified FFmpeg executables for video inspection and frame extraction:

- `bin/ffmpeg.exe`
- `bin/ffprobe.exe`

## FFmpeg

- Version: 9.1-essentials_build (www.gyan.dev).
- Project: [FFmpeg](https://ffmpeg.org/).
- Binary build: [Gyan's FFmpeg builds](https://www.gyan.dev/ffmpeg/builds/).
- License: GNU General Public License version 3. The full license text is included at `bin/FFMPEG-LICENSE.txt`. The reported build configuration includes `--enable-gpl --enable-version3`.
- Corresponding source: FFmpeg source and the build information are available from the FFmpeg project and from the binary provider's build and source links at the URLs above.

FFmpeg is a separate program invoked by this plugin as a subprocess. The plugin's other source files are not part of FFmpeg.

## TisiTranscribe

`bin/TisiTranscribe.exe` is built from `native/TisiTranscribe.cs` in this repository. It uses the speech recognition component supplied by Windows through the system .NET Framework and does not bundle a separate speech engine. No microphone recording commands are included in this public helper.
