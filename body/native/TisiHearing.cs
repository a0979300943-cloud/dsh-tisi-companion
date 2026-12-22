using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Speech.Recognition;
using System.Text;
using System.Threading;

internal static class TisiHearing
{
    private const ushort WAVE_FORMAT_PCM = 1;
    private const int SAMPLE_RATE = 16000;
    private const ushort CHANNELS = 1;
    private const ushort BITS = 16;
    private const int BYTES_PER_FRAME = CHANNELS * BITS / 8;
    private const uint WHDR_DONE = 0x00000001;
    private const int WAVE_MAPPER_VALUE = -1;

    [StructLayout(LayoutKind.Sequential, Pack = 1)]
    private struct WAVEFORMATEX
    {
        public ushort wFormatTag;
        public ushort nChannels;
        public uint nSamplesPerSec;
        public uint nAvgBytesPerSec;
        public ushort nBlockAlign;
        public ushort wBitsPerSample;
        public ushort cbSize;
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct WAVEINCAPSW
    {
        public ushort wMid;
        public ushort wPid;
        public uint vDriverVersion;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)]
        public string szPname;
        public uint dwFormats;
        public ushort wChannels;
        public ushort wReserved1;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct WAVEHDR
    {
        public IntPtr lpData;
        public uint dwBufferLength;
        public uint dwBytesRecorded;
        public IntPtr dwUser;
        public uint dwFlags;
        public uint dwLoops;
        public IntPtr lpNext;
        public IntPtr reserved;
    }

    [DllImport("winmm.dll")]
    private static extern uint waveInGetNumDevs();

    [DllImport("winmm.dll", CharSet = CharSet.Unicode)]
    private static extern uint waveInGetDevCapsW(UIntPtr deviceId, out WAVEINCAPSW caps, uint size);

    [DllImport("winmm.dll")]
    private static extern uint waveInOpen(out IntPtr handle, UIntPtr deviceId, ref WAVEFORMATEX format,
        IntPtr callback, IntPtr instance, uint flags);

    [DllImport("winmm.dll")]
    private static extern uint waveInPrepareHeader(IntPtr handle, IntPtr header, uint size);

    [DllImport("winmm.dll")]
    private static extern uint waveInUnprepareHeader(IntPtr handle, IntPtr header, uint size);

    [DllImport("winmm.dll")]
    private static extern uint waveInAddBuffer(IntPtr handle, IntPtr header, uint size);

    [DllImport("winmm.dll")]
    private static extern uint waveInStart(IntPtr handle);

    [DllImport("winmm.dll")]
    private static extern uint waveInStop(IntPtr handle);

    [DllImport("winmm.dll")]
    private static extern uint waveInReset(IntPtr handle);

    [DllImport("winmm.dll")]
    private static extern uint waveInClose(IntPtr handle);

    private static string Q(string value)
    {
        if (value == null) return "null";
        StringBuilder sb = new StringBuilder(value.Length + 8);
        sb.Append('"');
        foreach (char c in value)
        {
            switch (c)
            {
                case '"': sb.Append("\\\""); break;
                case '\\': sb.Append("\\\\"); break;
                case '\b': sb.Append("\\b"); break;
                case '\f': sb.Append("\\f"); break;
                case '\n': sb.Append("\\n"); break;
                case '\r': sb.Append("\\r"); break;
                case '\t': sb.Append("\\t"); break;
                default:
                    if (c < 0x20)
                    {
                        sb.Append("\\u");
                        sb.Append(((int)c).ToString("x4"));
                    }
                    else
                    {
                        sb.Append(c);
                    }
                    break;
            }
        }
        sb.Append('"');
        return sb.ToString();
    }

    private static string Num(double value)
    {
        return value.ToString("0.##", CultureInfo.InvariantCulture);
    }

    private static int Fail(string message)
    {
        Console.WriteLine("{\"ok\":false,\"error\":" + Q(message) + "}");
        return 1;
    }

    private static string WaveError(uint code)
    {
        switch (code)
        {
            case 2: return "设备 ID 无效（winmm 错误码 2）";
            case 4: return "没有可用的音频输入驱动（winmm 错误码 4）";
            case 5: return "无法打开麦克风（winmm 错误码 5；可能没有设备或被占用）";
            case 6: return "没有可用的音频输入设备（winmm 错误码 6）";
            case 11: return "音频输入设备正被占用（winmm 错误码 11）";
            case 32: return "麦克风不支持 16kHz 单声道 16 位 PCM 录音（WAVERR_BADFORMAT）";
            case 33: return "录音设备仍在播放缓冲（WAVERR_STILLPLAYING）";
            case 34: return "录音缓冲区尚未准备（WAVERR_UNPREPARED）";
            default: return "winmm 录音错误码 " + code;
        }
    }

    private static string DevicesJson()
    {
        uint count = waveInGetNumDevs();
        List<string> items = new List<string>();
        uint capsSize = (uint)Marshal.SizeOf(typeof(WAVEINCAPSW));
        for (uint i = 0; i < count; i++)
        {
            WAVEINCAPSW caps;
            if (waveInGetDevCapsW(new UIntPtr(i), out caps, capsSize) != 0) continue;
            string name = (caps.szPname ?? string.Empty).Trim();
            if (name.Length == 0) name = "未命名输入设备";
            items.Add("{\"index\":" + i + ",\"name\":" + Q(name) +
                ",\"channels\":" + caps.wChannels + "}");
        }
        return "{\"ok\":true,\"action\":\"devices\",\"count\":" + items.Count +
            ",\"devices\":[" + string.Join(",", items.ToArray()) + "]}";
    }

    private static void WriteWav(string wavPath, byte[] pcm)
    {
        string directory = Path.GetDirectoryName(wavPath);
        if (!string.IsNullOrEmpty(directory)) Directory.CreateDirectory(directory);
        using (FileStream stream = new FileStream(wavPath, FileMode.Create, FileAccess.Write))
        using (BinaryWriter writer = new BinaryWriter(stream))
        {
            writer.Write(Encoding.ASCII.GetBytes("RIFF"));
            writer.Write((uint)(36 + pcm.Length));
            writer.Write(Encoding.ASCII.GetBytes("WAVE"));
            writer.Write(Encoding.ASCII.GetBytes("fmt "));
            writer.Write((uint)16);
            writer.Write(WAVE_FORMAT_PCM);
            writer.Write(CHANNELS);
            writer.Write((uint)SAMPLE_RATE);
            writer.Write((uint)(SAMPLE_RATE * BYTES_PER_FRAME));
            writer.Write((ushort)BYTES_PER_FRAME);
            writer.Write(BITS);
            writer.Write(Encoding.ASCII.GetBytes("data"));
            writer.Write((uint)pcm.Length);
            writer.Write(pcm);
        }
    }

    private static int Record(string[] args)
    {
        if (args.Length != 4) return Fail("用法：record <wav路径> <durationMs> <deviceIndex（-1=默认设备）>");
        string wavPath = Path.GetFullPath(args[1]);
        int durationMs;
        int deviceIndex;
        if (!int.TryParse(args[2], NumberStyles.Integer, CultureInfo.InvariantCulture, out durationMs) ||
            durationMs < 500 || durationMs > 30000)
        {
            return Fail("durationMs 必须是 500 到 30000 之间的整数");
        }
        if (!int.TryParse(args[3], NumberStyles.Integer, CultureInfo.InvariantCulture, out deviceIndex))
        {
            return Fail("deviceIndex 必须是整数");
        }

        int deviceCount = (int)waveInGetNumDevs();
        if (deviceCount == 0) return Fail("未检测到音频输入设备；请先连接并启用麦克风");
        if (deviceIndex < WAVE_MAPPER_VALUE || deviceIndex >= deviceCount)
        {
            return Fail("deviceIndex 超出范围（可用 0 到 " + (deviceCount - 1) + "，或 -1 使用默认设备）");
        }

        WAVEFORMATEX format = new WAVEFORMATEX();
        format.wFormatTag = WAVE_FORMAT_PCM;
        format.nChannels = CHANNELS;
        format.nSamplesPerSec = SAMPLE_RATE;
        format.nAvgBytesPerSec = (uint)(SAMPLE_RATE * BYTES_PER_FRAME);
        format.nBlockAlign = BYTES_PER_FRAME;
        format.wBitsPerSample = BITS;
        format.cbSize = 0;

        int bufferSize = (int)((long)SAMPLE_RATE * BYTES_PER_FRAME * durationMs / 1000);
        IntPtr handle = IntPtr.Zero;
        IntPtr bufferPtr = IntPtr.Zero;
        IntPtr headerPtr = IntPtr.Zero;
        bool opened = false;
        bool prepared = false;
        bool started = false;
        byte[] pcm = null;

        try
        {
            UIntPtr waveDevice = deviceIndex == WAVE_MAPPER_VALUE
                ? new UIntPtr(0xFFFFFFFFu)
                : new UIntPtr((uint)deviceIndex);
            uint openResult = waveInOpen(out handle, waveDevice, ref format, IntPtr.Zero, IntPtr.Zero, 0);
            if (openResult != 0) return Fail("无法打开录音设备：" + WaveError(openResult));
            opened = true;

            bufferPtr = Marshal.AllocHGlobal(bufferSize);
            int headerSize = Marshal.SizeOf(typeof(WAVEHDR));
            headerPtr = Marshal.AllocHGlobal(headerSize);
            WAVEHDR header = new WAVEHDR();
            header.lpData = bufferPtr;
            header.dwBufferLength = (uint)bufferSize;
            header.dwBytesRecorded = 0;
            header.dwFlags = 0;
            header.dwLoops = 0;
            Marshal.StructureToPtr(header, headerPtr, false);

            uint prepResult = waveInPrepareHeader(handle, headerPtr, (uint)headerSize);
            if (prepResult != 0) return Fail("无法准备录音缓冲区：" + WaveError(prepResult));
            prepared = true;
            uint addResult = waveInAddBuffer(handle, headerPtr, (uint)headerSize);
            if (addResult != 0) return Fail("无法添加录音缓冲区：" + WaveError(addResult));
            uint startResult = waveInStart(handle);
            if (startResult != 0) return Fail("无法开始录音：" + WaveError(startResult));
            started = true;

            int startedAt = Environment.TickCount;
            while (true)
            {
                Thread.Sleep(20);
                WAVEHDR current = (WAVEHDR)Marshal.PtrToStructure(headerPtr, typeof(WAVEHDR));
                if ((current.dwFlags & WHDR_DONE) != 0) break;
                if (unchecked(Environment.TickCount - startedAt) >= durationMs + 2000) break;
            }

            waveInStop(handle);
            waveInReset(handle);
            started = false;
            WAVEHDR done = (WAVEHDR)Marshal.PtrToStructure(headerPtr, typeof(WAVEHDR));
            uint actualBytes = done.dwBytesRecorded;
            if (actualBytes > (uint)bufferSize) actualBytes = (uint)bufferSize;
            actualBytes -= actualBytes % (uint)BYTES_PER_FRAME;
            pcm = new byte[(int)actualBytes];
            if (actualBytes > 0) Marshal.Copy(bufferPtr, pcm, 0, (int)actualBytes);
        }
        finally
        {
            if (opened)
            {
                if (started) waveInReset(handle);
                if (prepared) waveInUnprepareHeader(handle, headerPtr, (uint)Marshal.SizeOf(typeof(WAVEHDR)));
                waveInClose(handle);
            }
            if (bufferPtr != IntPtr.Zero) Marshal.FreeHGlobal(bufferPtr);
            if (headerPtr != IntPtr.Zero) Marshal.FreeHGlobal(headerPtr);
        }

        if (pcm == null) return Fail("录音没有返回数据");
        WriteWav(wavPath, pcm);

        double peak = 0;
        double sumSquares = 0;
        int sampleCount = pcm.Length / 2;
        for (int i = 0; i + 1 < pcm.Length; i += 2)
        {
            short sample = BitConverter.ToInt16(pcm, i);
            double value = sample / 32768.0;
            double abs = Math.Abs(value);
            if (abs > peak) peak = abs;
            sumSquares += value * value;
        }
        double peakDb = peak > 0 ? 20.0 * Math.Log10(peak) : -96.0;
        double rms = sampleCount > 0 ? Math.Sqrt(sumSquares / sampleCount) : 0;
        double rmsDb = rms > 0 ? 20.0 * Math.Log10(rms) : -96.0;
        if (peakDb < -96.0) peakDb = -96.0;
        if (rmsDb < -96.0) rmsDb = -96.0;
        long recordedMs = (long)pcm.Length * 1000L / (SAMPLE_RATE * BYTES_PER_FRAME);
        long wavBytes = 0;
        try { wavBytes = new FileInfo(wavPath).Length; } catch { }
        string result = "{\"ok\":true,\"action\":\"record\",\"path\":" + Q(wavPath) +
            ",\"duration_ms\":" + durationMs +
            ",\"recorded_ms\":" + recordedMs +
            ",\"sample_rate\":" + SAMPLE_RATE +
            ",\"channels\":" + CHANNELS +
            ",\"bits\":" + BITS +
            ",\"bytes\":" + wavBytes +
            ",\"peak_dbfs\":" + Num(peakDb) +
            ",\"rms_dbfs\":" + Num(rmsDb) +
            ",\"device_index\":" + deviceIndex + "}";
        Console.WriteLine(result);
        return 0;
    }

    private static RecognizerInfo ChooseRecognizer()
    {
        RecognizerInfo fallback = null;
        foreach (RecognizerInfo info in SpeechRecognitionEngine.InstalledRecognizers())
        {
            if (fallback == null) fallback = info;
            if (string.Equals(info.Culture.Name, "zh-CN", StringComparison.OrdinalIgnoreCase)) return info;
        }
        return fallback;
    }

    private static bool IsCjkOrPunctuation(char c)
    {
        return (c >= '\u3400' && c <= '\u9FFF') ||
               (c >= '\uF900' && c <= '\uFAFF') ||
               (c >= '\u3000' && c <= '\u303F') ||
               (c >= '\uFF00' && c <= '\uFFEF');
    }

    private static string NormalizeSpacing(string text)
    {
        if (string.IsNullOrEmpty(text)) return string.Empty;
        StringBuilder output = new StringBuilder(text.Length);
        for (int i = 0; i < text.Length; i++)
        {
            char c = text[i];
            if (char.IsWhiteSpace(c))
            {
                int previous = i - 1;
                while (previous >= 0 && char.IsWhiteSpace(text[previous])) previous--;
                int next = i + 1;
                while (next < text.Length && char.IsWhiteSpace(text[next])) next++;
                if (previous >= 0 && next < text.Length &&
                    IsCjkOrPunctuation(text[previous]) && IsCjkOrPunctuation(text[next]))
                {
                    i = next - 1;
                    continue;
                }
                if (output.Length == 0 || output[output.Length - 1] == ' ') continue;
                output.Append(' ');
            }
            else
            {
                output.Append(c);
            }
        }
        return output.ToString().Trim();
    }

    private static int Transcribe(string[] args)
    {
        if (args.Length != 2) return Fail("用法：transcribe <wav路径>");
        string wavPath = Path.GetFullPath(args[1]);
        if (!File.Exists(wavPath)) return Fail("找不到音频文件：" + wavPath);
        if (!wavPath.EndsWith(".wav", StringComparison.OrdinalIgnoreCase)) {
            return Fail("目前只支持 WAV 音频文件（16kHz 单声道 16 位 PCM 最稳妥）");
        }

        RecognizerInfo info = ChooseRecognizer();
        if (info == null)
        {
            return Fail("Windows 没有安装可用的语音识别器；请在系统设置的语音/语言选项里安装识别语言");
        }

        try
        {
            using (SpeechRecognitionEngine recognizer = new SpeechRecognitionEngine(info))
            {
                recognizer.LoadGrammar(new DictationGrammar());
                recognizer.SetInputToWaveFile(wavPath);
                recognizer.InitialSilenceTimeout = TimeSpan.FromSeconds(5);
                List<string> parts = new List<string>();
                InvalidOperationException inputEnded = null;
                for (int i = 0; i < 64; i++)
                {
                    RecognitionResult result;
                    try
                    {
                        result = recognizer.Recognize();
                    }
                    catch (InvalidOperationException ex)
                    {
                        // SAPI clears its input source after the WAV reaches EOF.
                        inputEnded = ex;
                        break;
                    }
                    if (result == null) break;
                    string text = (result.Text ?? string.Empty).Trim();
                    if (text.Length > 0) parts.Add(text);
                }
                if (parts.Count == 0 && inputEnded != null) throw inputEnded;
                string transcript = NormalizeSpacing(string.Join(" ", parts.ToArray()));
                string resultJson = "{\"ok\":true,\"action\":\"transcribe\",\"path\":" + Q(wavPath) +
                    ",\"transcript\":" + Q(transcript) +
                    ",\"language\":" + Q(info.Culture.Name) +
                    ",\"recognizer\":" + Q(info.Description) +
                    ",\"segments\":" + parts.Count + "}";
                Console.WriteLine(resultJson);
                return 0;
            }
        }
        catch (Exception ex)
        {
            return Fail("语音识别失败：" + ex.Message);
        }
    }

    [STAThread]
    private static int Main(string[] args)
    {
        try
        {
            Console.OutputEncoding = new UTF8Encoding(false);
            if (args.Length == 0) return Fail("用法：TisiHearing.exe devices | record <wav> <ms> <device> | transcribe <wav>");
            if (args[0] == "devices") { Console.WriteLine(DevicesJson()); return 0; }
            if (args[0] == "record") return Record(args);
            if (args[0] == "transcribe") return Transcribe(args);
            return Fail("未知命令：" + args[0]);
        }
        catch (Exception ex)
        {
            return Fail("听觉助手出错：" + ex.Message);
        }
    }
}
