using System;
using System.Collections.Generic;
using System.IO;
using System.Speech.Recognition;
using System.Text;

internal static class TisiTranscribe
{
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

    private static int Fail(string message)
    {
        Console.WriteLine("{\"ok\":false,\"error\":" + Q(message) + "}");
        return 1;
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
        if (!wavPath.EndsWith(".wav", StringComparison.OrdinalIgnoreCase))
        {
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
            if (args.Length == 2 && args[0] == "transcribe") return Transcribe(args);
            return Fail("用法：TisiTranscribe.exe transcribe <wav路径>");
        }
        catch (Exception ex)
        {
            return Fail("听写助手出错：" + ex.Message);
        }
    }
}
