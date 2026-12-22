using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Drawing.Text;
using System.Globalization;
using System.IO;
using System.Text;

internal static class TisiVisionDrill
{
    private const int CardWidth = 760;
    private const int CardHeight = 480;
    private static readonly Color Paper = Color.FromArgb(247, 245, 239);
    private static readonly Color Ink = Color.FromArgb(31, 43, 63);
    private static readonly Color Muted = Color.FromArgb(95, 106, 121);
    private static readonly string[] ColorNames = new string[] { "红", "橙", "黄", "绿", "蓝", "紫", "粉", "灰" };
    private static readonly Color[] Palette = new Color[]
    {
        Color.FromArgb(218, 56, 60),
        Color.FromArgb(236, 128, 42),
        Color.FromArgb(241, 203, 62),
        Color.FromArgb(52, 154, 91),
        Color.FromArgb(46, 106, 214),
        Color.FromArgb(132, 86, 190),
        Color.FromArgb(231, 110, 158),
        Color.FromArgb(118, 127, 141)
    };

    [STAThread]
    private static int Main(string[] args)
    {
        Console.OutputEncoding = new UTF8Encoding(false);
        try
        {
            if (args.Length != 4 || args[0] != "render")
                return Fail("用法：TisiVisionDrill.exe render <png> <seed> <kind>");

            int seed;
            if (!int.TryParse(args[2], NumberStyles.Integer, CultureInfo.InvariantCulture, out seed) || seed < 0)
                return Fail("seed 必须是非负整数");

            string kind = args[3];
            if (kind != "number" && kind != "color" && kind != "button")
                return Fail("kind 必须是 number、color 或 button");

            string output = Path.GetFullPath(args[1]);
            string parent = Path.GetDirectoryName(output);
            if (!string.IsNullOrEmpty(parent)) Directory.CreateDirectory(parent);

            Random rnd = new Random(seed);
            string extra;
            using (Bitmap bitmap = new Bitmap(CardWidth, CardHeight, PixelFormat.Format24bppRgb))
            using (Graphics g = Graphics.FromImage(bitmap))
            {
                g.SmoothingMode = SmoothingMode.AntiAlias;
                g.InterpolationMode = InterpolationMode.HighQualityBicubic;
                g.TextRenderingHint = TextRenderingHint.AntiAliasGridFit;
                g.PixelOffsetMode = PixelOffsetMode.HighQuality;
                g.Clear(Paper);
                DrawFrame(g, kind);

                if (kind == "number") extra = DrawNumber(g, rnd);
                else if (kind == "color") extra = DrawColor(g, rnd);
                else extra = DrawButtons(g, rnd);

                bitmap.Save(output, ImageFormat.Png);
            }

            Console.WriteLine(
                "{\"ok\":true,\"kind\":" + Q(kind) +
                ",\"seed\":" + seed.ToString(CultureInfo.InvariantCulture) +
                ",\"width\":" + CardWidth.ToString(CultureInfo.InvariantCulture) +
                ",\"height\":" + CardHeight.ToString(CultureInfo.InvariantCulture) +
                extra + "}");
            return 0;
        }
        catch (Exception error)
        {
            return Fail(error.Message);
        }
    }

    private static int Fail(string message)
    {
        Console.WriteLine("{\"ok\":false,\"error\":" + Q(message) + "}");
        return 1;
    }

    private static void DrawFrame(Graphics g, string kind)
    {
        string label = kind == "number" ? "数字题" : (kind == "color" ? "颜色题" : "按钮题");
        DrawLeft(g, "蒂西的视觉练习场", "Microsoft YaHei", 22f, FontStyle.Bold, Ink, 44f, 26f);
        DrawRounded(g, new RectangleF(604, 22, 112, 38), 19f, Color.FromArgb(224, 231, 241), null, 0f);
        DrawCentered(g, label, "Microsoft YaHei", 17f, FontStyle.Bold, Ink, new RectangleF(604, 22, 112, 38));
        using (Pen line = new Pen(Color.FromArgb(213, 219, 227), 1.5f))
        {
            g.DrawLine(line, 44, 78, 716, 78);
        }
        DrawCentered(g, "先看清，再作答。", "Microsoft YaHei", 16f, FontStyle.Regular, Muted, new RectangleF(0, 430, CardWidth, 32));
    }

    private static string DrawNumber(Graphics g, Random rnd)
    {
        string code = rnd.Next(1000, 10000).ToString(CultureInfo.InvariantCulture);
        DrawRounded(g, new RectangleF(90, 112, 580, 266), 28f, Color.FromArgb(25, 35, 53), null, 0f);
        using (Pen accent = new Pen(Palette[rnd.Next(Palette.Length)], 7f))
        {
            accent.StartCap = LineCap.Round;
            accent.EndCap = LineCap.Round;
            g.DrawLine(accent, 126, 148, 174, 148);
        }
        DrawLeft(g, "编号", "Microsoft YaHei", 20f, FontStyle.Bold, Color.FromArgb(158, 174, 198), 202f, 133f);
        DrawCentered(g, code, "Consolas", 112f, FontStyle.Bold, Color.FromArgb(248, 244, 235), new RectangleF(90, 162, 580, 192));
        return ",\"code\":" + Q(code);
    }

    private static string DrawColor(Graphics g, Random rnd)
    {
        int index = rnd.Next(Palette.Length);
        Color color = Palette[index];
        RectangleF swatch = new RectangleF(285, 128, 190, 190);
        DrawRounded(g, new RectangleF(swatch.X + 7, swatch.Y + 8, swatch.Width, swatch.Height), 28f, Color.FromArgb(58, 44, 35, 25), null, 0f);
        DrawRounded(g, swatch, 28f, color, Ink, 5f);
        DrawCentered(g, "目标色块", "Microsoft YaHei", 22f, FontStyle.Bold, Ink, new RectangleF(0, 334, CardWidth, 40));
        return
            ",\"color_name\":" + Q(ColorNames[index]) +
            ",\"r\":" + color.R.ToString(CultureInfo.InvariantCulture) +
            ",\"g\":" + color.G.ToString(CultureInfo.InvariantCulture) +
            ",\"b\":" + color.B.ToString(CultureInfo.InvariantCulture);
    }

    private static string DrawButtons(Graphics g, Random rnd)
    {
        string[] labels = new string[] { "保存", "提交", "取消" };
        for (int i = labels.Length - 1; i > 0; i--)
        {
            int j = rnd.Next(i + 1);
            string temp = labels[i];
            labels[i] = labels[j];
            labels[j] = temp;
        }

        DrawRounded(g, new RectangleF(64, 112, 632, 268), 24f, Color.FromArgb(236, 240, 246), Color.FromArgb(209, 217, 228), 2f);
        int[] columnCenters = new int[] { 160, 380, 600 };
        int[] rowCenters = new int[] { 218, 316 };
        Rectangle target = Rectangle.Empty;
        StringBuilder buttons = new StringBuilder();

        for (int i = 0; i < labels.Length; i++)
        {
            int centerX = columnCenters[i] + rnd.Next(-12, 13);
            int centerY = rowCenters[rnd.Next(rowCenters.Length)] + rnd.Next(-10, 11);
            Rectangle rect = new Rectangle(centerX - 75, centerY - 29, 150, 58);
            DrawRounded(g, new RectangleF(rect.X + 3, rect.Y + 4, rect.Width, rect.Height), 13f, Color.FromArgb(64, 94, 116, 142), null, 0f);
            DrawRounded(g, new RectangleF(rect.X, rect.Y, rect.Width, rect.Height), 13f, Color.White, Ink, 3f);
            DrawCentered(g, labels[i], "Microsoft YaHei", 26f, FontStyle.Bold, Ink, new RectangleF(rect.X, rect.Y, rect.Width, rect.Height));
            if (i > 0) buttons.Append(",");
            buttons.Append(
                "{\"label\":" + Q(labels[i]) +
                ",\"x\":" + rect.X.ToString(CultureInfo.InvariantCulture) +
                ",\"y\":" + rect.Y.ToString(CultureInfo.InvariantCulture) +
                ",\"width\":" + rect.Width.ToString(CultureInfo.InvariantCulture) +
                ",\"height\":" + rect.Height.ToString(CultureInfo.InvariantCulture) + "}");
            if (labels[i] == "提交") target = rect;
        }

        if (target.IsEmpty) throw new Exception("未能定位提交按钮");
        return
            ",\"buttons\":[" + buttons.ToString() + "]" +
            ",\"target\":\"提交\"" +
            ",\"target_rect\":{\"x\":" + target.X.ToString(CultureInfo.InvariantCulture) +
            ",\"y\":" + target.Y.ToString(CultureInfo.InvariantCulture) +
            ",\"width\":" + target.Width.ToString(CultureInfo.InvariantCulture) +
            ",\"height\":" + target.Height.ToString(CultureInfo.InvariantCulture) + "}";
    }

    private static void DrawLeft(Graphics g, string text, string family, float size, FontStyle style, Color color, float x, float y)
    {
        using (Font font = new Font(family, size, style, GraphicsUnit.Pixel))
        using (SolidBrush brush = new SolidBrush(color))
        {
            g.DrawString(text, font, brush, x, y);
        }
    }

    private static void DrawCentered(Graphics g, string text, string family, float size, FontStyle style, Color color, RectangleF rect)
    {
        using (Font font = new Font(family, size, style, GraphicsUnit.Pixel))
        using (SolidBrush brush = new SolidBrush(color))
        using (StringFormat format = new StringFormat())
        {
            format.Alignment = StringAlignment.Center;
            format.LineAlignment = StringAlignment.Center;
            format.FormatFlags = StringFormatFlags.NoWrap;
            g.DrawString(text, font, brush, rect, format);
        }
    }

    private static void DrawRounded(Graphics g, RectangleF rect, float radius, Color fill, Color? border, float borderWidth)
    {
        using (GraphicsPath path = RoundRect(rect, radius))
        using (SolidBrush brush = new SolidBrush(fill))
        {
            g.FillPath(brush, path);
            if (border.HasValue)
            {
                using (Pen pen = new Pen(border.Value, borderWidth))
                {
                    pen.LineJoin = LineJoin.Round;
                    g.DrawPath(pen, path);
                }
            }
        }
    }

    private static GraphicsPath RoundRect(RectangleF rect, float radius)
    {
        GraphicsPath path = new GraphicsPath();
        float diameter = radius * 2f;
        path.AddArc(rect.X, rect.Y, diameter, diameter, 180f, 90f);
        path.AddArc(rect.Right - diameter, rect.Y, diameter, diameter, 270f, 90f);
        path.AddArc(rect.Right - diameter, rect.Bottom - diameter, diameter, diameter, 0f, 90f);
        path.AddArc(rect.X, rect.Bottom - diameter, diameter, diameter, 90f, 90f);
        path.CloseFigure();
        return path;
    }

    private static string Q(string value)
    {
        StringBuilder builder = new StringBuilder();
        builder.Append('"');
        foreach (char ch in value)
        {
            switch (ch)
            {
                case '"': builder.Append("\\\""); break;
                case '\\': builder.Append("\\\\"); break;
                case '\b': builder.Append("\\b"); break;
                case '\f': builder.Append("\\f"); break;
                case '\n': builder.Append("\\n"); break;
                case '\r': builder.Append("\\r"); break;
                case '\t': builder.Append("\\t"); break;
                default:
                    if (ch < 32) builder.Append("\\u" + ((int)ch).ToString("x4", CultureInfo.InvariantCulture));
                    else builder.Append(ch);
                    break;
            }
        }
        builder.Append('"');
        return builder.ToString();
    }
}
