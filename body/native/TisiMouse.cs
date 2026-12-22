using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.Globalization;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

internal static class Program
{
    private const uint INPUT_MOUSE = 0;
    private const uint INPUT_KEYBOARD = 1;

    private const uint MOUSEEVENTF_LEFTDOWN = 0x0002;
    private const uint MOUSEEVENTF_LEFTUP = 0x0004;
    private const uint MOUSEEVENTF_RIGHTDOWN = 0x0008;
    private const uint MOUSEEVENTF_RIGHTUP = 0x0010;
    private const uint MOUSEEVENTF_MIDDLEDOWN = 0x0020;
    private const uint MOUSEEVENTF_MIDDLEUP = 0x0040;
    private const uint MOUSEEVENTF_WHEEL = 0x0800;
    private const uint MOUSEEVENTF_HWHEEL = 0x1000;

    private const uint KEYEVENTF_KEYUP = 0x0002;
    private const int SM_CXSCREEN = 0;
    private const int SM_CYSCREEN = 1;
    private const int SM_XVIRTUALSCREEN = 76;
    private const int SM_YVIRTUALSCREEN = 77;
    private const int SM_CXVIRTUALSCREEN = 78;
    private const int SM_CYVIRTUALSCREEN = 79;

    [StructLayout(LayoutKind.Sequential)]
    private struct POINT
    {
        public int X;
        public int Y;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct MOUSEINPUT
    {
        public int dx;
        public int dy;
        public uint mouseData;
        public uint dwFlags;
        public uint time;
        public UIntPtr dwExtraInfo;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct KEYBDINPUT
    {
        public ushort wVk;
        public ushort wScan;
        public uint dwFlags;
        public uint time;
        public UIntPtr dwExtraInfo;
    }

    [StructLayout(LayoutKind.Explicit)]
    private struct INPUTUNION
    {
        [FieldOffset(0)]
        public MOUSEINPUT mi;
        [FieldOffset(0)]
        public KEYBDINPUT ki;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct INPUT
    {
        public uint type;
        public INPUTUNION U;
    }

    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool SetProcessDpiAwarenessContext(IntPtr value);

    [DllImport("user32.dll")]
    private static extern bool SetProcessDPIAware();

    [DllImport("user32.dll")]
    private static extern int GetSystemMetrics(int index);

    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool GetCursorPos(out POINT point);

    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool SetCursorPos(int x, int y);

    [DllImport("user32.dll", SetLastError = true)]
    private static extern uint SendInput(uint count, INPUT[] inputs, int size);

    [DllImport("user32.dll")]
    private static extern uint MapVirtualKey(uint code, uint mapType);

    private static int Main(string[] args)
    {
        try
        {
            Console.OutputEncoding = new UTF8Encoding(false);
        }
        catch
        {
            // A redirected stdout can reject an encoding change; the UTF-8 default is still fine.
        }

        try
        {
            EnablePhysicalPixelCoordinates();
            if (args.Length == 0)
                throw new ArgumentException("缺少鼠标动作");

            string action = args[0].ToLowerInvariant();
            switch (action)
            {
                case "move":
                    DoMove(args);
                    break;
                case "click":
                    DoClick(args);
                    break;
                case "drag":
                    DoDrag(args);
                    break;
                case "scroll":
                    DoScroll(args);
                    break;
                case "position":
                    RequireLength(args, 1, "position");
                    DoPosition();
                    break;
                case "screen":
                    RequireLength(args, 1, "screen");
                    DoScreen();
                    break;
                case "release":
                    RequireLength(args, 1, "release");
                    ReleaseEverything();
                    Console.WriteLine("{\"ok\":true,\"action\":\"release\"}");
                    break;
                default:
                    throw new ArgumentException("未知鼠标动作: " + action);
            }

            return 0;
        }
        catch (Exception ex)
        {
            Console.Error.WriteLine(ex.ToString());
            Console.WriteLine("{\"ok\":false,\"error\":" + Quote(ex.Message) + "}");
            return 1;
        }
    }

    private static void EnablePhysicalPixelCoordinates()
    {
        try
        {
            if (!SetProcessDpiAwarenessContext(new IntPtr(-4)))
                SetProcessDPIAware();
        }
        catch (EntryPointNotFoundException)
        {
            SetProcessDPIAware();
        }
    }

    private static void RequireLength(string[] args, int length, string action)
    {
        if (args.Length != length)
            throw new ArgumentException(action + " 的参数数量不正确");
    }

    private static int ParseInt(string text, string label)
    {
        int value;
        if (!int.TryParse(text, NumberStyles.Integer, CultureInfo.InvariantCulture, out value))
            throw new ArgumentException(label + " 必须是整数");
        return value;
    }

    private static bool TryParseOptionalPoint(string sx, string sy, out int x, out int y)
    {
        bool xMissing = sx == "-" || string.IsNullOrEmpty(sx);
        bool yMissing = sy == "-" || string.IsNullOrEmpty(sy);
        if (xMissing != yMissing)
            throw new ArgumentException("x 和 y 必须同时提供，或同时省略");
        if (xMissing)
        {
            x = 0;
            y = 0;
            return false;
        }
        x = ParseInt(sx, "x");
        y = ParseInt(sy, "y");
        ValidatePoint(x, y, "目标坐标");
        return true;
    }

    private static int VirtualLeft { get { return GetSystemMetrics(SM_XVIRTUALSCREEN); } }
    private static int VirtualTop { get { return GetSystemMetrics(SM_YVIRTUALSCREEN); } }
    private static int VirtualWidth { get { return GetSystemMetrics(SM_CXVIRTUALSCREEN); } }
    private static int VirtualHeight { get { return GetSystemMetrics(SM_CYVIRTUALSCREEN); } }

    private static void ValidatePoint(int x, int y, string label)
    {
        int left = VirtualLeft;
        int top = VirtualTop;
        int width = VirtualWidth;
        int height = VirtualHeight;
        if (x < left || y < top || x >= left + width || y >= top + height)
            throw new ArgumentOutOfRangeException(
                label,
                string.Format(
                    CultureInfo.InvariantCulture,
                    "{0} ({1},{2}) 在虚拟桌面之外；当前虚拟桌面是 x={3}, y={4}, width={5}, height={6}",
                    label, x, y, left, top, width, height));
    }

    private static void GetCursorChecked(out int x, out int y)
    {
        POINT p;
        if (!GetCursorPos(out p))
            throw new Win32Exception(Marshal.GetLastWin32Error(), "无法读取鼠标位置（桌面可能已锁定）");
        x = p.X;
        y = p.Y;
    }

    private static void SetCursorChecked(int x, int y)
    {
        ValidatePoint(x, y, "目标坐标");
        if (!SetCursorPos(x, y))
            throw new Win32Exception(Marshal.GetLastWin32Error(), "无法移动鼠标（桌面可能已锁定或没有交互式桌面权限）");
    }

    private static void MoveTo(int x, int y, int durationMs)
    {
        ValidatePoint(x, y, "目标坐标");
        if (durationMs < 0 || durationMs > 10000)
            throw new ArgumentOutOfRangeException("duration_ms", "duration_ms 必须在 0 到 10000 之间");

        int startX;
        int startY;
        GetCursorChecked(out startX, out startY);
        if (durationMs == 0)
        {
            SetCursorChecked(x, y);
            return;
        }

        Stopwatch watch = Stopwatch.StartNew();
        while (true)
        {
            double t = watch.Elapsed.TotalMilliseconds / (double)durationMs;
            if (t >= 1.0)
                break;
            int currentX = (int)Math.Round(startX + (x - startX) * t);
            int currentY = (int)Math.Round(startY + (y - startY) * t);
            SetCursorChecked(currentX, currentY);
            int remaining = durationMs - (int)watch.Elapsed.TotalMilliseconds;
            if (remaining <= 0)
                break;
            Thread.Sleep(Math.Min(12, remaining));
        }
        SetCursorChecked(x, y);
    }

    private static void SendMouse(uint flags, uint data)
    {
        INPUT input = new INPUT();
        input.type = INPUT_MOUSE;
        input.U.mi.dwFlags = flags;
        input.U.mi.mouseData = data;
        INPUT[] inputs = new INPUT[] { input };
        uint sent = SendInput(1, inputs, Marshal.SizeOf(typeof(INPUT)));
        if (sent != 1)
            throw new Win32Exception(Marshal.GetLastWin32Error(), "Windows 拒绝了这次鼠标输入");
    }

    private static void SendKey(byte virtualKey, bool keyUp)
    {
        INPUT input = new INPUT();
        input.type = INPUT_KEYBOARD;
        input.U.ki.wVk = virtualKey;
        input.U.ki.wScan = (ushort)MapVirtualKey(virtualKey, 0);
        input.U.ki.dwFlags = keyUp ? KEYEVENTF_KEYUP : 0;
        INPUT[] inputs = new INPUT[] { input };
        uint sent = SendInput(1, inputs, Marshal.SizeOf(typeof(INPUT)));
        if (sent != 1)
            throw new Win32Exception(Marshal.GetLastWin32Error(), "Windows 拒绝了这次键盘修饰键输入");
    }

    private static List<byte> ParseModifiers(string text)
    {
        List<byte> modifiers = new List<byte>();
        if (text == "-" || string.IsNullOrEmpty(text))
            return modifiers;

        string[] parts = text.Split(new char[] { ',' }, StringSplitOptions.RemoveEmptyEntries);
        foreach (string raw in parts)
        {
            string name = raw.Trim().ToLowerInvariant();
            byte vk;
            switch (name)
            {
                case "ctrl":
                    vk = 0x11;
                    break;
                case "alt":
                    vk = 0x12;
                    break;
                case "shift":
                    vk = 0x10;
                    break;
                case "win":
                    vk = 0x5B;
                    break;
                default:
                    throw new ArgumentException("未知修饰键: " + name);
            }
            if (!modifiers.Contains(vk))
                modifiers.Add(vk);
        }
        return modifiers;
    }

    private static void PressModifiers(List<byte> modifiers)
    {
        for (int i = 0; i < modifiers.Count; i++)
        {
            try
            {
                SendKey(modifiers[i], false);
            }
            catch
            {
                for (int j = i - 1; j >= 0; j--)
                {
                    try { SendKey(modifiers[j], true); } catch { }
                }
                throw;
            }
        }
    }

    private static void ReleaseModifiers(List<byte> modifiers)
    {
        for (int i = modifiers.Count - 1; i >= 0; i--)
        {
            try { SendKey(modifiers[i], true); } catch { }
        }
    }

    private static void ReleaseMouseButtons()
    {
        SendMouse(MOUSEEVENTF_LEFTUP, 0);
        SendMouse(MOUSEEVENTF_RIGHTUP, 0);
        SendMouse(MOUSEEVENTF_MIDDLEUP, 0);
    }

    private static void ReleaseEverything()
    {
        ReleaseMouseButtons();
        byte[] modifierKeys = new byte[] { 0x11, 0x12, 0x10, 0x5B };
        for (int i = 0; i < modifierKeys.Length; i++)
            SendKey(modifierKeys[i], true);
    }

    private static string KeyName(string button, out uint downFlag, out uint upFlag)
    {
        switch (button)
        {
            case "left":
                downFlag = MOUSEEVENTF_LEFTDOWN;
                upFlag = MOUSEEVENTF_LEFTUP;
                return button;
            case "right":
                downFlag = MOUSEEVENTF_RIGHTDOWN;
                upFlag = MOUSEEVENTF_RIGHTUP;
                return button;
            case "middle":
                downFlag = MOUSEEVENTF_MIDDLEDOWN;
                upFlag = MOUSEEVENTF_MIDDLEUP;
                return button;
            default:
                throw new ArgumentException("button 必须是 left、right 或 middle");
        }
    }

    private static void DoMove(string[] args)
    {
        RequireLength(args, 4, "move");
        int x = ParseInt(args[1], "x");
        int y = ParseInt(args[2], "y");
        int duration = ParseInt(args[3], "duration_ms");
        MoveTo(x, y, duration);
        int currentX;
        int currentY;
        GetCursorChecked(out currentX, out currentY);
        Console.WriteLine(string.Format(
            CultureInfo.InvariantCulture,
            "{{\"ok\":true,\"action\":\"move\",\"x\":{0},\"y\":{1},\"duration_ms\":{2}}}",
            currentX, currentY, duration));
    }

    private static void DoClick(string[] args)
    {
        RequireLength(args, 7, "click");

        int x;
        int y;
        bool hasPoint = TryParseOptionalPoint(args[1], args[2], out x, out y);
        string button = args[3].ToLowerInvariant();
        uint downFlag;
        uint upFlag;
        KeyName(button, out downFlag, out upFlag);
        int count = ParseInt(args[4], "count");
        int interval = ParseInt(args[5], "interval_ms");
        List<byte> modifiers = ParseModifiers(args[6]);
        if (count < 1 || count > 5)
            throw new ArgumentOutOfRangeException("count", "count 必须在 1 到 5 之间");
        if (interval < 0 || interval > 2000)
            throw new ArgumentOutOfRangeException("interval_ms", "interval_ms 必须在 0 到 2000 之间");

        if (hasPoint)
        {
            SetCursorChecked(x, y);
            Thread.Sleep(25);
        }

        PressModifiers(modifiers);
        try
        {
            for (int i = 0; i < count; i++)
            {
                if (i > 0 && interval > 0)
                    Thread.Sleep(interval);
                SendMouse(downFlag, 0);
                SendMouse(upFlag, 0);
            }
        }
        finally
        {
            ReleaseModifiers(modifiers);
        }

        int currentX;
        int currentY;
        GetCursorChecked(out currentX, out currentY);
        Console.WriteLine(string.Format(
            CultureInfo.InvariantCulture,
            "{{\"ok\":true,\"action\":\"click\",\"button\":\"{0}\",\"count\":{1},\"interval_ms\":{2},\"x\":{3},\"y\":{4}}}",
            button, count, interval, currentX, currentY));
    }

    private static void DoDrag(string[] args)
    {
        RequireLength(args, 9, "drag");

        int fromX;
        int fromY;
        bool hasStart = TryParseOptionalPoint(args[1], args[2], out fromX, out fromY);
        int toX = ParseInt(args[3], "to_x");
        int toY = ParseInt(args[4], "to_y");
        ValidatePoint(toX, toY, "终点坐标");
        string button = args[5].ToLowerInvariant();
        uint downFlag;
        uint upFlag;
        KeyName(button, out downFlag, out upFlag);
        int duration = ParseInt(args[6], "duration_ms");
        int hold = ParseInt(args[7], "hold_ms");
        List<byte> modifiers = ParseModifiers(args[8]);
        if (duration < 0 || duration > 10000)
            throw new ArgumentOutOfRangeException("duration_ms", "duration_ms 必须在 0 到 10000 之间");
        if (hold < 0 || hold > 2000)
            throw new ArgumentOutOfRangeException("hold_ms", "hold_ms 必须在 0 到 2000 之间");

        if (hasStart)
            SetCursorChecked(fromX, fromY);
        else
            GetCursorChecked(out fromX, out fromY);
        Thread.Sleep(40);

        bool buttonIsDown = false;
        PressModifiers(modifiers);
        try
        {
            SendMouse(downFlag, 0);
            buttonIsDown = true;
            try
            {
                MoveTo(toX, toY, duration);
                if (hold > 0)
                    Thread.Sleep(hold);
            }
            finally
            {
                if (buttonIsDown)
                {
                    try { SendMouse(upFlag, 0); } catch { }
                    buttonIsDown = false;
                }
            }
        }
        finally
        {
            ReleaseModifiers(modifiers);
        }

        int currentX;
        int currentY;
        GetCursorChecked(out currentX, out currentY);
        Console.WriteLine(string.Format(
            CultureInfo.InvariantCulture,
            "{{\"ok\":true,\"action\":\"drag\",\"button\":\"{0}\",\"from_x\":{1},\"from_y\":{2},\"to_x\":{3},\"to_y\":{4},\"cursor_x\":{5},\"cursor_y\":{6},\"duration_ms\":{7},\"hold_ms\":{8}}}",
            button, fromX, fromY, toX, toY, currentX, currentY, duration, hold));
    }

    private static void DoScroll(string[] args)
    {
        RequireLength(args, 5, "scroll");

        int x;
        int y;
        bool hasPoint = TryParseOptionalPoint(args[1], args[2], out x, out y);
        int deltaY = ParseInt(args[3], "delta_y");
        int deltaX = ParseInt(args[4], "delta_x");
        if (deltaY < -50 || deltaY > 50)
            throw new ArgumentOutOfRangeException("delta_y", "delta_y 必须在 -50 到 50 之间");
        if (deltaX < -50 || deltaX > 50)
            throw new ArgumentOutOfRangeException("delta_x", "delta_x 必须在 -50 到 50 之间");
        if (deltaY == 0 && deltaX == 0)
            throw new ArgumentException("delta_y 和 delta_x 不能同时为 0");

        if (hasPoint)
        {
            SetCursorChecked(x, y);
            Thread.Sleep(25);
        }

        if (deltaY != 0)
        {
            int step = deltaY > 0 ? 1 : -1;
            for (int i = 0; i < Math.Abs(deltaY); i++)
            {
                SendMouse(MOUSEEVENTF_WHEEL, unchecked((uint)(120 * step)));
                if (i + 1 < Math.Abs(deltaY))
                    Thread.Sleep(20);
            }
        }
        if (deltaX != 0)
        {
            int step = deltaX > 0 ? 1 : -1;
            for (int i = 0; i < Math.Abs(deltaX); i++)
            {
                SendMouse(MOUSEEVENTF_HWHEEL, unchecked((uint)(120 * step)));
                if (i + 1 < Math.Abs(deltaX))
                    Thread.Sleep(20);
            }
        }

        int currentX;
        int currentY;
        GetCursorChecked(out currentX, out currentY);
        Console.WriteLine(string.Format(
            CultureInfo.InvariantCulture,
            "{{\"ok\":true,\"action\":\"scroll\",\"delta_x\":{0},\"delta_y\":{1},\"x\":{2},\"y\":{3}}}",
            deltaX, deltaY, currentX, currentY));
    }

    private static void DoPosition()
    {
        int x;
        int y;
        GetCursorChecked(out x, out y);
        Console.WriteLine(string.Format(CultureInfo.InvariantCulture, "{{\"ok\":true,\"action\":\"position\",\"x\":{0},\"y\":{1}}}", x, y));
    }

    private static void DoScreen()
    {
        int cursorX;
        int cursorY;
        GetCursorChecked(out cursorX, out cursorY);
        int primaryWidth = GetSystemMetrics(SM_CXSCREEN);
        int primaryHeight = GetSystemMetrics(SM_CYSCREEN);
        Console.WriteLine(string.Format(
            CultureInfo.InvariantCulture,
            "{{\"ok\":true,\"action\":\"screen\",\"primary\":{{\"x\":0,\"y\":0,\"width\":{0},\"height\":{1}}},\"virtual\":{{\"x\":{2},\"y\":{3},\"width\":{4},\"height\":{5}}},\"cursor\":{{\"x\":{6},\"y\":{7}}},\"coordinate_space\":\"physical_pixels\"}}",
            primaryWidth, primaryHeight, VirtualLeft, VirtualTop, VirtualWidth, VirtualHeight, cursorX, cursorY));
    }

    private static string Quote(string text)
    {
        if (text == null)
            text = "";
        StringBuilder builder = new StringBuilder();
        builder.Append('"');
        foreach (char c in text)
        {
            switch (c)
            {
                case '\\':
                    builder.Append("\\\\");
                    break;
                case '"':
                    builder.Append("\\\"");
                    break;
                case '\n':
                    builder.Append("\\n");
                    break;
                case '\r':
                    builder.Append("\\r");
                    break;
                case '\t':
                    builder.Append("\\t");
                    break;
                default:
                    if (c < 32)
                        builder.Append("\\u").Append(((int)c).ToString("x4", CultureInfo.InvariantCulture));
                    else
                        builder.Append(c);
                    break;
            }
        }
        builder.Append('"');
        return builder.ToString();
    }
}
