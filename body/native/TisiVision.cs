using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Windows.Forms;

internal static class TisiVision
{
    private const int DWMWA_EXTENDED_FRAME_BOUNDS = 9;
    private const int DWMWA_CLOAKED = 14;
    private const int GWL_EXSTYLE = -20;
    private const int WS_EX_TOOLWINDOW = 0x00000080;
    private const uint MONITOR_DEFAULTTONEAREST = 2;

    [StructLayout(LayoutKind.Sequential)]
    private struct RECT
    {
        public int Left;
        public int Top;
        public int Right;
        public int Bottom;
    }

    private delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool SetProcessDpiAwarenessContext(IntPtr value);

    [DllImport("user32.dll")]
    private static extern bool SetProcessDPIAware();

    [DllImport("user32.dll")]
    private static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);

    [DllImport("user32.dll")]
    private static extern bool IsWindow(IntPtr hWnd);

    [DllImport("user32.dll")]
    private static extern bool IsWindowVisible(IntPtr hWnd);

    [DllImport("user32.dll")]
    private static extern bool IsIconic(IntPtr hWnd);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int GetWindowTextLength(IntPtr hWnd);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);

    [DllImport("user32.dll")]
    private static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);

    [DllImport("user32.dll")]
    private static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint processId);

    [DllImport("user32.dll")]
    private static extern int GetWindowLong(IntPtr hWnd, int index);

    [DllImport("dwmapi.dll", EntryPoint = "DwmGetWindowAttribute")]
    private static extern int DwmGetWindowAttributeRect(IntPtr hWnd, int attribute, out RECT value, int size);

    [DllImport("dwmapi.dll", EntryPoint = "DwmGetWindowAttribute")]
    private static extern int DwmGetWindowAttributeInt(IntPtr hWnd, int attribute, out int value, int size);

    private static void EnableDpiAwareness()
    {
        try
        {
            if (SetProcessDpiAwarenessContext(new IntPtr(-4))) return;
        }
        catch (EntryPointNotFoundException)
        {
        }
        catch (DllNotFoundException)
        {
        }
        try
        {
            SetProcessDPIAware();
        }
        catch
        {
        }
    }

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

    private static bool IsCloaked(IntPtr hWnd)
    {
        try
        {
            int cloaked;
            int hr = DwmGetWindowAttributeInt(hWnd, DWMWA_CLOAKED, out cloaked, sizeof(int));
            return hr == 0 && cloaked != 0;
        }
        catch
        {
            return false;
        }
    }

    private static bool TryGetBounds(IntPtr hWnd, out RECT rect)
    {
        if (IsIconic(hWnd))
        {
            return GetWindowRect(hWnd, out rect);
        }
        try
        {
            if (DwmGetWindowAttributeRect(hWnd, DWMWA_EXTENDED_FRAME_BOUNDS, out rect, Marshal.SizeOf(typeof(RECT))) == 0 &&
                rect.Right > rect.Left && rect.Bottom > rect.Top)
            {
                return true;
            }
        }
        catch
        {
        }
        return GetWindowRect(hWnd, out rect);
    }

    private static string WindowTitle(IntPtr hWnd)
    {
        int length = GetWindowTextLength(hWnd);
        if (length <= 0) return string.Empty;
        if (length > 1024) length = 1024;
        StringBuilder buffer = new StringBuilder(length + 1);
        GetWindowText(hWnd, buffer, buffer.Capacity);
        string title = buffer.ToString().Trim();
        if (title.Length > 400) title = title.Substring(0, 400) + "…";
        return title;
    }

    private static string ProcessName(uint pid)
    {
        if (pid == 0) return string.Empty;
        try
        {
            using (Process process = Process.GetProcessById(unchecked((int)pid)))
            {
                return process.ProcessName;
            }
        }
        catch
        {
            return string.Empty;
        }
    }

    private static string ListWindows()
    {
        List<string> items = new List<string>();
        EnumWindows(delegate(IntPtr hWnd, IntPtr lParam)
        {
            if (items.Count >= 300) return true;
            if (!IsWindowVisible(hWnd)) return true;
            if (IsCloaked(hWnd)) return true;

            int exStyle = GetWindowLong(hWnd, GWL_EXSTYLE);
            if ((exStyle & WS_EX_TOOLWINDOW) != 0) return true;

            string title = WindowTitle(hWnd);
            if (title.Length == 0) return true;

            RECT rect;
            if (!TryGetBounds(hWnd, out rect)) return true;
            int width = rect.Right - rect.Left;
            int height = rect.Bottom - rect.Top;
            if (width <= 0 || height <= 0) return true;

            uint pid;
            GetWindowThreadProcessId(hWnd, out pid);
            bool minimized = IsIconic(hWnd);
            string item = "{\"hwnd\":" + hWnd.ToInt64() +
                ",\"title\":" + Q(title) +
                ",\"process\":" + Q(ProcessName(pid)) +
                ",\"pid\":" + pid +
                ",\"rect\":{\"x\":" + rect.Left + ",\"y\":" + rect.Top +
                ",\"width\":" + width + ",\"height\":" + height + "}" +
                ",\"minimized\":" + (minimized ? "true" : "false") + "}";
            items.Add(item);
            return true;
        }, IntPtr.Zero);

        return "{\"ok\":true,\"action\":\"windows\",\"count\":" + items.Count +
            ",\"windows\":[" + string.Join(",", items.ToArray()) + "]}";
    }

    private static int ParseInt(string text, string name, out int value)
    {
        if (!int.TryParse(text, System.Globalization.NumberStyles.Integer,
                System.Globalization.CultureInfo.InvariantCulture, out value))
        {
            return Fail("参数 " + name + " 必须是整数");
        }
        return 0;
    }

    private static int Capture(string[] args)
    {
        if (args.Length < 2) return Fail("用法：capture <png路径> [window <hwnd> | <x> <y> <width> <height>]");

        string outputFile = Path.GetFullPath(args[1]);
        string source;
        IntPtr targetWindow = IntPtr.Zero;
        bool hasWindow = false;
        int x, y, width, height;

        if (args.Length == 2)
        {
            source = "desktop";
            Rectangle virtualScreen = SystemInformation.VirtualScreen;
            x = virtualScreen.X;
            y = virtualScreen.Y;
            width = virtualScreen.Width;
            height = virtualScreen.Height;
        }
        else if (args.Length == 4 && args[2] == "window")
        {
            long handleValue;
            if (!long.TryParse(args[3], System.Globalization.NumberStyles.Integer,
                    System.Globalization.CultureInfo.InvariantCulture, out handleValue))
            {
                return Fail("参数 window 必须是窗口句柄（hwnd）整数");
            }
            targetWindow = new IntPtr(handleValue);
            if (!IsWindow(targetWindow)) return Fail("该窗口已不存在（hwnd=" + handleValue + "）");
            if (!IsWindowVisible(targetWindow)) return Fail("该窗口当前不可见，无法截图");
            if (IsIconic(targetWindow)) return Fail("该窗口已最小化，请先恢复窗口再截图");
            RECT rect;
            if (!TryGetBounds(targetWindow, out rect)) return Fail("无法读取该窗口的边界");
            x = rect.Left;
            y = rect.Top;
            width = rect.Right - rect.Left;
            height = rect.Bottom - rect.Top;
            hasWindow = true;
            source = "window";
        }
        else if (args.Length == 6)
        {
            int rc;
            rc = ParseInt(args[2], "x", out x); if (rc != 0) return rc;
            rc = ParseInt(args[3], "y", out y); if (rc != 0) return rc;
            rc = ParseInt(args[4], "width", out width); if (rc != 0) return rc;
            rc = ParseInt(args[5], "height", out height); if (rc != 0) return rc;
            if (width <= 0 || height <= 0) return Fail("截图区域的 width 和 height 必须大于 0");
            source = "region";
        }
        else
        {
            return Fail("用法：capture <png路径> [window <hwnd> | <x> <y> <width> <height>]");
        }

        if (width <= 0 || height <= 0) return Fail("截图区域宽高无效");
        Rectangle desktop = SystemInformation.VirtualScreen;
        if (x < desktop.Left || y < desktop.Top ||
            (long)x + width > (long)desktop.Right || (long)y + height > (long)desktop.Bottom)
        {
            return Fail("截图区域超出虚拟桌面范围（当前虚拟桌面 " + desktop.Left + "," + desktop.Top +
                " " + desktop.Width + "x" + desktop.Height + "）");
        }

        try
        {
            string directory = Path.GetDirectoryName(outputFile);
            if (!string.IsNullOrEmpty(directory)) Directory.CreateDirectory(directory);
            using (Bitmap bitmap = new Bitmap(width, height, PixelFormat.Format24bppRgb))
            {
                using (Graphics graphics = Graphics.FromImage(bitmap))
                {
                    graphics.CopyFromScreen(x, y, 0, 0, new Size(width, height), CopyPixelOperation.SourceCopy);
                }
                bitmap.Save(outputFile, ImageFormat.Png);
            }
        }
        catch (Exception ex)
        {
            return Fail("截图失败：" + ex.Message);
        }

        long bytes = 0;
        try { bytes = new FileInfo(outputFile).Length; } catch { }
        const string stampFormat = "yyyy-MM-ddTHH:mm:ss.fffZ";
        string stamp = DateTime.UtcNow.ToString(stampFormat, System.Globalization.CultureInfo.InvariantCulture);
        string result = "{\"ok\":true,\"action\":\"capture\",\"path\":" + Q(outputFile) +
            ",\"width\":" + width + ",\"height\":" + height +
            ",\"region\":{\"x\":" + x + ",\"y\":" + y + ",\"width\":" + width + ",\"height\":" + height + "}" +
            ",\"source\":" + Q(source) + ",\"bytes\":" + bytes +
            ",\"captured_at\":" + Q(stamp);
        if (hasWindow) result += ",\"window\":" + targetWindow.ToInt64();
        result += "}";
        Console.WriteLine(result);
        return 0;
    }

    private static int Main(string[] args)
    {
        EnableDpiAwareness();
        try
        {
            Console.OutputEncoding = new UTF8Encoding(false);
            if (args.Length == 0) return Fail("用法：TisiVision.exe windows | capture <png路径> [...]");
            if (args[0] == "windows") { Console.WriteLine(ListWindows()); return 0; }
            if (args[0] == "capture") return Capture(args);
            return Fail("未知命令：" + args[0]);
        }
        catch (Exception ex)
        {
            return Fail("视觉助手出错：" + ex.Message);
        }
    }
}
