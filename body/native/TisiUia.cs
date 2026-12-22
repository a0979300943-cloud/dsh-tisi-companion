using System;
using System.Collections.Generic;
using System.Globalization;
using System.Runtime.InteropServices;
using System.Text;
using System.Windows.Automation;

internal static class TisiUia
{
    private const int MaxDepth = 48;
    private const string NoFilter = "-";

    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool SetProcessDpiAwarenessContext(IntPtr value);

    [DllImport("user32.dll")]
    private static extern bool SetProcessDPIAware();

    [DllImport("user32.dll")]
    private static extern bool IsWindow(IntPtr hWnd);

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

    private static string B(bool value)
    {
        return value ? "true" : "false";
    }

    private static int Fail(string message)
    {
        Console.WriteLine("{\"ok\":false,\"error\":" + Q(message) + "}");
        return 1;
    }

    private static string Trim(string value, int maximum)
    {
        if (string.IsNullOrEmpty(value)) return string.Empty;
        value = value.Trim();
        if (value.Length <= maximum) return value;
        return value.Substring(0, maximum) + "…";
    }

    private static string NoFilterIfDash(string value)
    {
        return value == NoFilter ? string.Empty : value;
    }

    private static string SafeName(AutomationElement element)
    {
        try { return Trim(element.Current.Name, 200); } catch { return string.Empty; }
    }

    private static string SafeAutomationId(AutomationElement element)
    {
        try { return Trim(element.Current.AutomationId, 120); } catch { return string.Empty; }
    }

    private static string SafeClassName(AutomationElement element)
    {
        try { return Trim(element.Current.ClassName, 120); } catch { return string.Empty; }
    }

    private static string ControlTypeName(AutomationElement element)
    {
        try
        {
            string name = element.Current.ControlType.ProgrammaticName;
            if (name != null && name.StartsWith("ControlType.", StringComparison.Ordinal))
                name = name.Substring("ControlType.".Length);
            return (name ?? string.Empty).ToLowerInvariant();
        }
        catch
        {
            return string.Empty;
        }
    }

    private static void AddPattern(AutomationElement element, AutomationPattern pattern, string label, List<string> result)
    {
        try
        {
            object patternObject;
            if (element.TryGetCurrentPattern(pattern, out patternObject)) result.Add(label);
        }
        catch
        {
        }
    }

    private static List<string> SupportedPatterns(AutomationElement element)
    {
        List<string> result = new List<string>();
        AddPattern(element, InvokePattern.Pattern, "invoke", result);
        AddPattern(element, TogglePattern.Pattern, "toggle", result);
        AddPattern(element, SelectionItemPattern.Pattern, "select", result);
        AddPattern(element, ExpandCollapsePattern.Pattern, "expand", result);
        AddPattern(element, ValuePattern.Pattern, "value", result);
        return result;
    }

    private static string Describe(AutomationElement element, string path)
    {
        List<string> patterns = SupportedPatterns(element);
        string name = SafeName(element);
        string automationId = SafeAutomationId(element);
        string className = SafeClassName(element);
        string controlType = ControlTypeName(element);
        bool enabled = false;
        bool offscreen = false;
        bool keyboardFocusable = false;
        try { enabled = element.Current.IsEnabled; } catch { }
        try { offscreen = element.Current.IsOffscreen; } catch { }
        try { keyboardFocusable = element.Current.IsKeyboardFocusable; } catch { }
        int x = 0, y = 0, width = 0, height = 0;
        try
        {
            System.Windows.Rect rect = element.Current.BoundingRectangle;
            if (!rect.IsEmpty)
            {
                x = (int)Math.Round(rect.X);
                y = (int)Math.Round(rect.Y);
                width = (int)Math.Round(rect.Width);
                height = (int)Math.Round(rect.Height);
            }
        }
        catch
        {
        }

        List<string> patternJson = new List<string>();
        foreach (string pattern in patterns) patternJson.Add(Q(pattern));
        return "{\"path\":" + Q(path) +
            ",\"name\":" + Q(name) +
            ",\"control_type\":" + Q(controlType) +
            ",\"automation_id\":" + Q(automationId) +
            ",\"class_name\":" + Q(className) +
            ",\"enabled\":" + B(enabled) +
            ",\"offscreen\":" + B(offscreen) +
            ",\"keyboard_focusable\":" + B(keyboardFocusable) +
            ",\"patterns\":[" + string.Join(",", patternJson.ToArray()) + "]" +
            ",\"rect\":{\"x\":" + x + ",\"y\":" + y + ",\"width\":" + width + ",\"height\":" + height + "}}";
    }

    private sealed class SearchContext
    {
        public string NameFilter;
        public string RoleFilter;
        public string AutomationIdFilter;
        public int Limit;
        public int MaxNodes;
        public int Scanned;
        public bool Truncated;
        public bool LimitReached;
        public List<string> Matches = new List<string>();
    }

    private static bool Matches(SearchContext context, AutomationElement element)
    {
        if (context.NameFilter.Length > 0)
        {
            string name = SafeName(element);
            if (name.IndexOf(context.NameFilter, StringComparison.OrdinalIgnoreCase) < 0) return false;
        }
        if (context.RoleFilter.Length > 0)
        {
            string controlType = ControlTypeName(element);
            if (!string.Equals(controlType, context.RoleFilter, StringComparison.OrdinalIgnoreCase)) return false;
        }
        if (context.AutomationIdFilter.Length > 0)
        {
            string automationId = SafeAutomationId(element);
            if (automationId.IndexOf(context.AutomationIdFilter, StringComparison.OrdinalIgnoreCase) < 0) return false;
        }
        return true;
    }

    private static void WalkChildren(SearchContext context, AutomationElement parent, string parentPath, int depth)
    {
        if (context.Truncated || context.LimitReached || depth > MaxDepth) return;

        AutomationElement child;
        try { child = TreeWalker.ControlViewWalker.GetFirstChild(parent); }
        catch { return; }

        int index = 0;
        while (child != null)
        {
            if (context.Truncated || context.LimitReached) return;
            string segment = index.ToString(CultureInfo.InvariantCulture);
            string path = parentPath.Length == 0 ? segment : parentPath + "." + segment;
            context.Scanned++;
            if (context.Scanned > context.MaxNodes)
            {
                context.Truncated = true;
                return;
            }

            AutomationElement next = null;
            try { next = TreeWalker.ControlViewWalker.GetNextSibling(child); } catch { }
            try
            {
                if (Matches(context, child))
                {
                    context.Matches.Add(Describe(child, path));
                    if (context.Matches.Count >= context.Limit)
                    {
                        context.LimitReached = true;
                        return;
                    }
                }
            }
            catch
            {
            }

            try { WalkChildren(context, child, path, depth + 1); } catch { }
            child = next;
            index++;
        }
    }

    private static bool TryRoot(string handleText, out AutomationElement root)
    {
        root = null;
        long handleValue;
        if (!long.TryParse(handleText, NumberStyles.Integer, CultureInfo.InvariantCulture, out handleValue) || handleValue <= 0)
        {
            Fail("参数 window 必须是正的窗口句柄整数（来自 tisi_vision windows）");
            return false;
        }
        IntPtr handle = new IntPtr(handleValue);
        if (!IsWindow(handle))
        {
            Fail("该窗口已不存在（hwnd=" + handleValue + "）");
            return false;
        }
        try
        {
            root = AutomationElement.FromHandle(handle);
        }
        catch (Exception ex)
        {
            Fail("无法访问该窗口的 UI 自动化树：" + ex.Message);
            return false;
        }
        if (root == null)
        {
            Fail("该窗口没有可用的 UI 自动化树");
            return false;
        }
        return true;
    }

    private static AutomationElement Resolve(AutomationElement root, string path, out string error)
    {
        error = null;
        if (string.IsNullOrEmpty(path))
        {
            error = "path 不能为空，请先用 action=\"find\" 找到控件";
            return null;
        }
        string[] segments = path.Split('.');
        AutomationElement current = root;
        foreach (string segment in segments)
        {
            int index;
            if (!int.TryParse(segment, NumberStyles.None, CultureInfo.InvariantCulture, out index) || index < 0)
            {
                error = "path 格式无效，应类似 0.2.1（来自 action=\"find\"）";
                return null;
            }
            AutomationElement child;
            try
            {
                child = TreeWalker.ControlViewWalker.GetFirstChild(current);
                for (int i = 0; child != null && i < index; i++)
                    child = TreeWalker.ControlViewWalker.GetNextSibling(child);
            }
            catch (Exception ex)
            {
                error = "解析控件路径失败：" + ex.Message;
                return null;
            }
            if (child == null)
            {
                error = "找不到控件（path=" + path + "）；界面可能已变化，请重新 find";
                return null;
            }
            current = child;
        }
        return current;
    }

    private static int Find(string[] args)
    {
        if (args.Length != 7)
            return Fail("用法：find <hwnd> <limit> <max_nodes> <name|-> <role|-> <automation_id|->");

        int limit;
        if (!int.TryParse(args[2], NumberStyles.Integer, CultureInfo.InvariantCulture, out limit) || limit < 1 || limit > 50)
            return Fail("参数 limit 必须是 1–50 的整数");
        int maxNodes;
        if (!int.TryParse(args[3], NumberStyles.Integer, CultureInfo.InvariantCulture, out maxNodes) || maxNodes < 1 || maxNodes > 12000)
            return Fail("参数 max_nodes 必须是 1–12000 的整数");

        AutomationElement root;
        if (!TryRoot(args[1], out root)) return 1;

        SearchContext context = new SearchContext();
        context.NameFilter = NoFilterIfDash(args[4]);
        context.RoleFilter = NoFilterIfDash(args[5]).ToLowerInvariant();
        if (context.RoleFilter.StartsWith("controltype.", StringComparison.Ordinal))
            context.RoleFilter = context.RoleFilter.Substring("controltype.".Length);
        context.AutomationIdFilter = NoFilterIfDash(args[6]);
        context.Limit = limit;
        context.MaxNodes = maxNodes;

        try
        {
            WalkChildren(context, root, "", 0);
        }
        catch (Exception ex)
        {
            return Fail("搜索 UI 自动化树失败：" + ex.Message);
        }

        string rootName = SafeName(root);
        string result = "{\"ok\":true,\"action\":\"find\"" +
            ",\"window_title\":" + Q(rootName) +
            ",\"scanned\":" + context.Scanned +
            ",\"max_nodes\":" + context.MaxNodes +
            ",\"truncated\":" + B(context.Truncated) +
            ",\"limit_reached\":" + B(context.LimitReached) +
            ",\"count\":" + context.Matches.Count +
            ",\"matches\":[" + string.Join(",", context.Matches.ToArray()) + "]}";
        Console.WriteLine(result);
        return 0;
    }

    private static string ClickWithPattern(AutomationElement element, string requested)
    {
        string mode = string.IsNullOrEmpty(requested) ? "auto" : requested.ToLowerInvariant();
        object patternObject;

        if (mode == "auto" || mode == "invoke")
        {
            if (element.TryGetCurrentPattern(InvokePattern.Pattern, out patternObject))
            {
                ((InvokePattern)patternObject).Invoke();
                return "invoke";
            }
            if (mode == "invoke") return null;
        }

        if (mode == "auto" || mode == "toggle")
        {
            if (element.TryGetCurrentPattern(TogglePattern.Pattern, out patternObject))
            {
                ((TogglePattern)patternObject).Toggle();
                return "toggle";
            }
            if (mode == "toggle") return null;
        }

        if (mode == "auto" || mode == "select")
        {
            if (element.TryGetCurrentPattern(SelectionItemPattern.Pattern, out patternObject))
            {
                SelectionItemPattern selection = (SelectionItemPattern)patternObject;
                if (!selection.Current.IsSelected) selection.Select();
                return "select";
            }
            if (mode == "select") return null;
        }

        if (mode == "auto" || mode == "expand" || mode == "collapse")
        {
            if (element.TryGetCurrentPattern(ExpandCollapsePattern.Pattern, out patternObject))
            {
                ExpandCollapsePattern expand = (ExpandCollapsePattern)patternObject;
                ExpandCollapseState state = expand.Current.ExpandCollapseState;
                if (mode == "collapse" || (mode == "auto" && state == ExpandCollapseState.Expanded))
                {
                    expand.Collapse();
                    return "collapse";
                }
                if (state != ExpandCollapseState.LeafNode)
                {
                    expand.Expand();
                    return "expand";
                }
            }
            if (mode == "expand" || mode == "collapse") return null;
        }

        return null;
    }

    private static int Click(string[] args)
    {
        if (args.Length != 4)
            return Fail("用法：click <hwnd> <path> <auto|invoke|toggle|select|expand|collapse>");
        AutomationElement root;
        if (!TryRoot(args[1], out root)) return 1;
        string error;
        AutomationElement element = Resolve(root, args[2], out error);
        if (element == null) return Fail(error);

        string name = SafeName(element);
        string controlType = ControlTypeName(element);
        string used;
        try
        {
            used = ClickWithPattern(element, args[3]);
        }
        catch (Exception ex)
        {
            return Fail("UIA 点击失败：" + ex.Message);
        }
        if (used == null)
        {
            string requested = string.IsNullOrEmpty(args[3]) ? "auto" : args[3];
            return Fail("该控件不支持可用的 UIA 点击操作（pattern=" + requested +
                "；可试试重新 find，或用 pattern 指定，或改用 tisi_browser / tisi_mouse）");
        }
        Console.WriteLine("{\"ok\":true,\"action\":\"click\",\"path\":" + Q(args[2]) +
            ",\"name\":" + Q(name) + ",\"control_type\":" + Q(controlType) +
            ",\"pattern\":" + Q(used) + "}");
        return 0;
    }

    private static int SetValue(string[] args)
    {
        if (args.Length != 4)
            return Fail("用法：set_value <hwnd> <path> <value>");
        AutomationElement root;
        if (!TryRoot(args[1], out root)) return 1;
        string error;
        AutomationElement element = Resolve(root, args[2], out error);
        if (element == null) return Fail(error);

        string name = SafeName(element);
        string controlType = ControlTypeName(element);
        try
        {
            object patternObject;
            if (!element.TryGetCurrentPattern(ValuePattern.Pattern, out patternObject))
                return Fail("该控件不支持 ValuePattern，无法直接填值；可改用 tisi_browser 的 fill，或用 tisi_mouse 点击后输入");
            ValuePattern value = (ValuePattern)patternObject;
            if (value.Current.IsReadOnly)
                return Fail("该控件是只读的，不能改值");
            value.SetValue(args[3]);
        }
        catch (Exception ex)
        {
            return Fail("UIA 填值失败：" + ex.Message);
        }
        Console.WriteLine("{\"ok\":true,\"action\":\"set_value\",\"path\":" + Q(args[2]) +
            ",\"name\":" + Q(name) + ",\"control_type\":" + Q(controlType) +
            ",\"value_length\":" + args[3].Length + "}");
        return 0;
    }

    [STAThread]
    private static int Main(string[] args)
    {
        EnableDpiAwareness();
        try
        {
            Console.OutputEncoding = new UTF8Encoding(false);
            if (args.Length == 0)
                return Fail("用法：TisiUia.exe find <hwnd> ... | click <hwnd> <path> [pattern] | set_value <hwnd> <path> <value>");
            if (args[0] == "find") return Find(args);
            if (args[0] == "click") return Click(args);
            if (args[0] == "set_value") return SetValue(args);
            return Fail("未知命令：" + args[0]);
        }
        catch (Exception ex)
        {
            return Fail("界面自动化助手出错：" + ex.Message);
        }
    }
}
