using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Windows.Forms;

internal static class TisiVisionTarget
{
    [DllImport("user32.dll")]
    private static extern bool SetProcessDpiAwarenessContext(IntPtr value);

    [STAThread]
    private static void Main(string[] args)
    {
        try { SetProcessDpiAwarenessContext(new IntPtr(-4)); } catch { }
        string outDir = args.Length > 0 ? Path.GetFullPath(args[0]) : Path.GetFullPath("tests/out");
        int lifetimeMs = 20000;
        if (args.Length > 1) int.TryParse(args[1], out lifetimeMs);
        if (lifetimeMs < 1000) lifetimeMs = 1000;
        Directory.CreateDirectory(outDir);
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);

        Form form = new Form();
        form.Text = "tisi_vision probe " + Process.GetCurrentProcess().Id;
        form.StartPosition = FormStartPosition.Manual;
        form.Location = new Point(180, 190);
        form.ClientSize = new Size(520, 300);
        form.FormBorderStyle = FormBorderStyle.FixedSingle;
        form.MaximizeBox = false;
        form.MinimizeBox = false;
        form.TopMost = true;
        form.BackColor = Color.FromArgb(24, 40, 72);

        Label label = new Label();
        label.Text = "TISI VISION 7331";
        label.ForeColor = Color.White;
        label.BackColor = Color.Transparent;
        label.Font = new Font("Segoe UI", 26.0f, FontStyle.Bold);
        label.AutoSize = true;
        label.Location = new Point(70, 55);
        form.Controls.Add(label);

        Panel swatch = new Panel();
        swatch.BackColor = Color.FromArgb(240, 120, 50);
        swatch.Bounds = new Rectangle(200, 170, 120, 70);
        form.Controls.Add(swatch);

        form.KeyPreview = true;
        form.KeyDown += delegate(object sender, KeyEventArgs e)
        {
            if (e.KeyCode == Keys.Escape) form.Close();
        };
        form.Shown += delegate
        {
            System.Windows.Forms.Timer ready = new System.Windows.Forms.Timer();
            ready.Interval = 350;
            ready.Tick += delegate
            {
                ready.Stop();
                ready.Dispose();
                form.Refresh();
                Point center = swatch.PointToScreen(new Point(swatch.Width / 2, swatch.Height / 2));
                string json = "{\"pid\":" + Process.GetCurrentProcess().Id +
                    ",\"hwnd\":" + form.Handle.ToInt64() +
                    ",\"title\":\"" + form.Text.Replace("\\", "\\\\").Replace("\"", "\\\"") + "\"" +
                    ",\"swatchScreenCenter\":{\"x\":" + center.X + ",\"y\":" + center.Y + "}" +
                    ",\"swatchColor\":{\"r\":240,\"g\":120,\"b\":50}}";
                File.WriteAllText(Path.Combine(outDir, "vision-ready.json"), json, new UTF8Encoding(false));
            };
            ready.Start();
        };

        System.Windows.Forms.Timer lifetime = new System.Windows.Forms.Timer();
        lifetime.Interval = lifetimeMs;
        lifetime.Tick += delegate { lifetime.Stop(); form.Close(); };
        lifetime.Start();
        Application.Run(form);
    }
}
