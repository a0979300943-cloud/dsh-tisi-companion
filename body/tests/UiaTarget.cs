using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Windows.Forms;

internal static class UiaTarget
{
    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool SetProcessDpiAwarenessContext(IntPtr value);

    [DllImport("user32.dll")]
    private static extern bool SetProcessDPIAware();

    private static string Q(string value)
    {
        if (value == null) return "null";
        StringBuilder sb = new StringBuilder();
        sb.Append('"');
        foreach (char c in value)
        {
            switch (c)
            {
                case '"': sb.Append("\\\""); break;
                case '\\': sb.Append("\\\\"); break;
                case '\n': sb.Append("\\n"); break;
                case '\r': sb.Append("\\r"); break;
                case '\t': sb.Append("\\t"); break;
                default:
                    if (c < 0x20) sb.Append("\\u").Append(((int)c).ToString("x4"));
                    else sb.Append(c);
                    break;
            }
        }
        sb.Append('"');
        return sb.ToString();
    }

    private static void EnableDpiAwareness()
    {
        try
        {
            if (SetProcessDpiAwarenessContext(new IntPtr(-4))) return;
        }
        catch
        {
        }
        try { SetProcessDPIAware(); } catch { }
    }

    // 测试窗必须能在后台被 UIA 操作，不能抢走对方正在打字的焦点。
    private sealed class BackgroundForm : Form
    {
        protected override bool ShowWithoutActivation
        {
            get { return true; }
        }

        protected override CreateParams CreateParams
        {
            get
            {
                CreateParams cp = base.CreateParams;
                cp.ExStyle |= 0x08000000; // WS_EX_NOACTIVATE
                return cp;
            }
        }
    }

    private static void WriteText(string path, string text)
    {
        try
        {
            string directory = Path.GetDirectoryName(path);
            if (!string.IsNullOrEmpty(directory)) Directory.CreateDirectory(directory);
            string temporary = path + ".tmp";
            File.WriteAllText(temporary, text, new UTF8Encoding(false));
            if (File.Exists(path)) File.Delete(path);
            File.Move(temporary, path);
        }
        catch
        {
        }
    }

    [STAThread]
    private static void Main(string[] args)
    {
        EnableDpiAwareness();
        string outDir = args.Length > 0 ? Path.GetFullPath(args[0]) : Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "out");
        int lifetimeMs = 20000;
        if (args.Length > 1) int.TryParse(args[1], out lifetimeMs);
        if (lifetimeMs < 1000) lifetimeMs = 1000;
        Directory.CreateDirectory(outDir);
        string readyPath = Path.Combine(outDir, "uia-ready.json");
        string statePath = Path.Combine(outDir, "uia-state.json");

        int pid = Process.GetCurrentProcess().Id;
        string title = "tisi_uia probe " + pid;
        int submitted = 0;

        Form form = new BackgroundForm();
        form.Text = title;
        form.StartPosition = FormStartPosition.Manual;
        form.Location = new Point(240, 220);
        form.ClientSize = new Size(540, 340);
        form.BackColor = Color.WhiteSmoke;
        form.FormBorderStyle = FormBorderStyle.FixedSingle;
        form.MaximizeBox = false;

        Label heading = new Label();
        heading.Text = "TISI UIA PROBE";
        heading.Font = new Font("Segoe UI", 18f, FontStyle.Bold);
        heading.Location = new Point(24, 18);
        heading.AutoSize = true;
        form.Controls.Add(heading);

        Label nameLabel = new Label();
        nameLabel.Name = "nameLabel";
        nameLabel.Text = "称呼";
        nameLabel.Location = new Point(26, 76);
        nameLabel.AutoSize = true;
        form.Controls.Add(nameLabel);

        TextBox nameInput = new TextBox();
        nameInput.Name = "nameInput";
        nameInput.AccessibleName = "称呼输入框";
        nameInput.Location = new Point(26, 100);
        nameInput.Size = new Size(220, 26);
        nameInput.Text = "初始";
        nameInput.TabIndex = 0;
        form.Controls.Add(nameInput);

        Button submitButton = new Button();
        submitButton.Name = "submitButton";
        submitButton.AccessibleName = "提交按钮";
        submitButton.Text = "提交";
        submitButton.Location = new Point(256, 98);
        submitButton.Size = new Size(100, 30);
        submitButton.TabIndex = 1;
        form.Controls.Add(submitButton);

        CheckBox optionCheck = new CheckBox();
        optionCheck.Name = "optionCheck";
        optionCheck.AccessibleName = "开启选项";
        optionCheck.Text = "开启选项";
        optionCheck.Location = new Point(26, 146);
        optionCheck.AutoSize = true;
        optionCheck.TabIndex = 2;
        form.Controls.Add(optionCheck);

        Label statusCaption = new Label();
        statusCaption.Name = "statusCaption";
        statusCaption.Text = "提交状态";
        statusCaption.Location = new Point(26, 190);
        statusCaption.AutoSize = true;
        form.Controls.Add(statusCaption);

        Label statusLabel = new Label();
        statusLabel.Name = "statusLabel";
        statusLabel.Text = "尚未提交";
        statusLabel.Location = new Point(26, 214);
        statusLabel.AutoSize = true;
        form.Controls.Add(statusLabel);

        Label toggleStateLabel = new Label();
        toggleStateLabel.Name = "toggleStateLabel";
        toggleStateLabel.Text = "选项:关";
        toggleStateLabel.Location = new Point(26, 246);
        toggleStateLabel.AutoSize = true;
        form.Controls.Add(toggleStateLabel);

        string stateJson = null;
        Action<string> writeState = delegate(string reason)
        {
            stateJson = "{\"event\":" + Q(reason) +
                ",\"input\":" + Q(nameInput.Text) +
                ",\"statusText\":" + Q(statusLabel.Text) +
                ",\"checked\":" + (optionCheck.Checked ? "true" : "false") +
                ",\"checkedText\":" + Q(toggleStateLabel.Text) +
                ",\"submitted\":" + submitted + "}";
            WriteText(statePath, stateJson);
        };

        submitButton.Click += delegate
        {
            submitted++;
            statusLabel.Text = "已提交：" + nameInput.Text;
            writeState("submitted");
        };
        optionCheck.CheckedChanged += delegate
        {
            toggleStateLabel.Text = "选项:" + (optionCheck.Checked ? "开" : "关");
            writeState("toggled");
        };
        form.FormClosing += delegate { writeState("closing"); };

        Timer lifetime = new Timer();
        lifetime.Interval = lifetimeMs;
        lifetime.Tick += delegate { lifetime.Stop(); form.Close(); };

        form.Shown += delegate
        {
            writeState("ready");
            string ready = "{\"pid\":" + pid +
                ",\"hwnd\":" + form.Handle.ToInt64() +
                ",\"title\":" + Q(title) +
                ",\"screenRect\":{\"x\":" + form.Bounds.X + ",\"y\":" + form.Bounds.Y +
                ",\"width\":" + form.Bounds.Width + ",\"height\":" + form.Bounds.Height + "}}";
            WriteText(readyPath, ready);
            lifetime.Start();
        };
        form.KeyPreview = true;
        form.KeyDown += delegate(object sender, KeyEventArgs e)
        {
            if (e.KeyCode == Keys.Escape) form.Close();
        };

        Application.Run(form);
    }
}
