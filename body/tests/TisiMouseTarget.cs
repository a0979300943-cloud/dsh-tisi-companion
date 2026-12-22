using System;
using System.Drawing;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Windows.Forms;

namespace TisiMouseTarget
{
    internal sealed class TargetState
    {
        public int LeftDown;
        public int LeftUp;
        public int RightDown;
        public int RightUp;
        public int WheelEvents;
        public int WheelDelta;
        public int DragMoves;
        public bool LeftHeld;
        public int DownX;
        public int DownY;
        public int MovedDuringPress;
        public bool DragSeen;
        public int DragUpX;
        public int DragUpY;
        public bool FinishClicked;
        public bool SafetyClosed;
        public int ClicksAtFinish;
    }

    internal sealed class TargetForm : Form
    {
        public readonly TargetState State = new TargetState();
        public readonly Rectangle FinishRect = new Rectangle(600, 532, 184, 52);
        private readonly string readyPath;
        private readonly Timer safetyTimer = new Timer();
        private bool finishHeld;

        public TargetForm(string readyPath)
        {
            this.readyPath = readyPath;
            Text = "tisi_mouse external probe";
            FormBorderStyle = FormBorderStyle.None;
            StartPosition = FormStartPosition.Manual;
            Location = new Point(120, 200);
            ClientSize = new Size(820, 620);
            BackColor = Color.FromArgb(250, 246, 238);
            TopMost = true;
            DoubleBuffered = true;
            KeyPreview = true;
            TabStop = true;

            safetyTimer.Interval = 15 * 60 * 1000;
            safetyTimer.Tick += delegate
            {
                State.SafetyClosed = true;
                Close();
            };
        }

        protected override void OnShown(EventArgs e)
        {
            base.OnShown(e);
            Activate();
            BringToFront();
            Focus();
            safetyTimer.Start();
            Point origin = PointToScreen(Point.Empty);
            string json = "{";
            json += "\"windowLocation\":{\"x\":" + origin.X + ",\"y\":" + origin.Y + "},";
            json += "\"clientSize\":{\"width\":" + ClientSize.Width + ",\"height\":" + ClientSize.Height + "},";
            json += "\"moveTarget\":{\"x\":" + (origin.X + 150) + ",\"y\":" + (origin.Y + 180) + "},";
            json += "\"rightClick\":{\"x\":" + (origin.X + 290) + ",\"y\":" + (origin.Y + 190) + "},";
            json += "\"doubleClick\":{\"x\":" + (origin.X + 450) + ",\"y\":" + (origin.Y + 205) + "},";
            json += "\"scrollPoint\":{\"x\":" + (origin.X + 350) + ",\"y\":" + (origin.Y + 300) + "},";
            json += "\"dragFrom\":{\"x\":" + (origin.X + 160) + ",\"y\":" + (origin.Y + 350) + "},";
            json += "\"dragTo\":{\"x\":" + (origin.X + 620) + ",\"y\":" + (origin.Y + 370) + "},";
            json += "\"finishClick\":{\"x\":" + (origin.X + FinishRect.Left + FinishRect.Width / 2) +
                ",\"y\":" + (origin.Y + FinishRect.Top + FinishRect.Height / 2) + "}";
            json += "}";
            File.WriteAllText(readyPath, json, new UTF8Encoding(false));
            Console.OutputEncoding = Encoding.UTF8;
            Console.WriteLine("READY " + json);
        }

        protected override void OnPaint(PaintEventArgs e)
        {
            base.OnPaint(e);
            using (Font title = new Font("Microsoft YaHei UI", 18f, FontStyle.Bold))
            using (Font body = new Font("Microsoft YaHei UI", 10.5f))
            using (SolidBrush ink = new SolidBrush(Color.FromArgb(42, 46, 56)))
            using (SolidBrush muted = new SolidBrush(Color.FromArgb(105, 108, 118)))
            using (SolidBrush accent = new SolidBrush(Color.FromArgb(233, 141, 106)))
            using (Pen ring = new Pen(Color.FromArgb(80, 88, 105), 2f))
            {
                e.Graphics.DrawString("tisi_mouse · 外部动作探针", title, ink, 30, 25);
                e.Graphics.DrawString("这里是一扇无边框置顶窗口。蒂西会用 tisi_mouse 在窗口里点左键、点右键、双击、滚动和拖动。",
                    body, muted, 32, 72);
                e.Graphics.DrawString("所有动作结束后，用鼠标点右下角的「完成并写报告」。",
                    body, muted, 32, 100);

                e.Graphics.FillEllipse(accent, 150 - 12, 180 - 12, 24, 24);
                e.Graphics.DrawEllipse(ring, 150 - 18, 180 - 18, 36, 36);
                e.Graphics.DrawString("左键 / 移动", body, ink, 180, 168);

                e.Graphics.FillEllipse(accent, 290 - 12, 190 - 12, 24, 24);
                e.Graphics.DrawEllipse(ring, 290 - 18, 190 - 18, 36, 36);
                e.Graphics.DrawString("右键", body, ink, 320, 178);

                e.Graphics.FillEllipse(accent, 450 - 12, 205 - 12, 24, 24);
                e.Graphics.DrawEllipse(ring, 450 - 18, 205 - 18, 36, 36);
                e.Graphics.DrawString("双击", body, ink, 480, 193);

                e.Graphics.FillEllipse(accent, 350 - 12, 300 - 12, 24, 24);
                e.Graphics.DrawEllipse(ring, 350 - 18, 300 - 18, 36, 36);
                e.Graphics.DrawString("滚轮", body, ink, 380, 288);

                e.Graphics.FillEllipse(accent, 160 - 12, 350 - 12, 24, 24);
                e.Graphics.DrawEllipse(ring, 160 - 18, 350 - 18, 36, 36);
                e.Graphics.DrawString("拖动起点", body, ink, 190, 338);
                e.Graphics.FillEllipse(accent, 620 - 12, 370 - 12, 24, 24);
                e.Graphics.DrawEllipse(ring, 620 - 18, 370 - 18, 36, 36);
                e.Graphics.DrawString("拖动终点", body, ink, 500, 398);
                e.Graphics.DrawLine(ring, 190, 350, 590, 370);

                e.Graphics.FillRectangle(Brushes.IndianRed, FinishRect);
                string label = "完成并写报告";
                StringFormat centered = new StringFormat();
                centered.Alignment = StringAlignment.Center;
                centered.LineAlignment = StringAlignment.Center;
                e.Graphics.DrawString(label, body, Brushes.White, FinishRect, centered);
            }
        }

        protected override void OnMouseDown(MouseEventArgs e)
        {
            base.OnMouseDown(e);
            Focus();
            lock (State)
            {
                if (e.Button == MouseButtons.Left)
                {
                    State.LeftDown++;
                    State.LeftHeld = true;
                    State.DownX = e.X;
                    State.DownY = e.Y;
                    State.MovedDuringPress = 0;
                    finishHeld = FinishRect.Contains(e.Location);
                    if (finishHeld)
                    {
                        State.ClicksAtFinish++;
                    }
                }
                else if (e.Button == MouseButtons.Right)
                {
                    State.RightDown++;
                }
            }
        }

        protected override void OnMouseMove(MouseEventArgs e)
        {
            base.OnMouseMove(e);
            lock (State)
            {
                if (State.LeftHeld)
                {
                    int dx = e.X - State.DownX;
                    int dy = e.Y - State.DownY;
                    if (dx * dx + dy * dy > 9)
                    {
                        State.MovedDuringPress++;
                        if (State.MovedDuringPress > 1)
                        {
                            State.DragMoves++;
                        }
                    }
                }
            }
        }

        protected override void OnMouseUp(MouseEventArgs e)
        {
            base.OnMouseUp(e);
            bool shouldClose = false;
            lock (State)
            {
                if (e.Button == MouseButtons.Left)
                {
                    State.LeftUp++;
                    if (State.LeftHeld && State.MovedDuringPress > 1 && !FinishRect.Contains(e.Location))
                    {
                        State.DragSeen = true;
                        State.DragUpX = e.X;
                        State.DragUpY = e.Y;
                    }
                    State.LeftHeld = false;
                    if (finishHeld && FinishRect.Contains(e.Location))
                    {
                        State.FinishClicked = true;
                        shouldClose = true;
                    }
                    finishHeld = false;
                }
                else if (e.Button == MouseButtons.Right)
                {
                    State.RightUp++;
                }
            }
            if (shouldClose)
            {
                Close();
            }
        }

        protected override void OnMouseWheel(MouseEventArgs e)
        {
            base.OnMouseWheel(e);
            lock (State)
            {
                State.WheelEvents++;
                State.WheelDelta += e.Delta;
            }
        }

        protected override void OnFormClosing(FormClosingEventArgs e)
        {
            safetyTimer.Stop();
            base.OnFormClosing(e);
        }
    }

    internal static class Program
    {
        [DllImport("user32.dll")]
        private static extern bool SetProcessDpiAwarenessContext(IntPtr value);

        [DllImport("user32.dll")]
        private static extern bool SetProcessDPIAware();

        [STAThread]
        private static int Main(string[] args)
        {
            string outDir = args.Length > 0
                ? Path.GetFullPath(args[0])
                : Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "out");
            Directory.CreateDirectory(outDir);
            string readyPath = Path.Combine(outDir, "external-ready.json");
            string reportPath = Path.Combine(outDir, "external-probe.json");
            if (File.Exists(readyPath)) File.Delete(readyPath);
            if (File.Exists(reportPath)) File.Delete(reportPath);

            try
            {
                if (!SetProcessDpiAwarenessContext(new IntPtr(-4)))
                {
                    SetProcessDPIAware();
                }
            }
            catch
            {
                // Already DPI aware or unsupported on an older Windows version.
            }

            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            TargetForm form = new TargetForm(readyPath);
            Application.Run(form);

            string report;
            lock (form.State)
            {
                report = "{";
                report += "\"leftDown\":" + form.State.LeftDown + ",";
                report += "\"leftUp\":" + form.State.LeftUp + ",";
                report += "\"rightDown\":" + form.State.RightDown + ",";
                report += "\"rightUp\":" + form.State.RightUp + ",";
                report += "\"wheelEvents\":" + form.State.WheelEvents + ",";
                report += "\"wheelDelta\":" + form.State.WheelDelta + ",";
                report += "\"dragSeen\":" + (form.State.DragSeen ? "true" : "false") + ",";
                report += "\"dragMoves\":" + form.State.DragMoves + ",";
                report += "\"dragUpClient\":{\"x\":" + form.State.DragUpX + ",\"y\":" + form.State.DragUpY + "},";
                report += "\"finishClicked\":" + (form.State.FinishClicked ? "true" : "false") + ",";
                report += "\"clicksAtFinish\":" + form.State.ClicksAtFinish + ",";
                report += "\"safetyClosed\":" + (form.State.SafetyClosed ? "true" : "false");
                report += "}";
            }
            File.WriteAllText(reportPath, report, new UTF8Encoding(false));
            Console.OutputEncoding = Encoding.UTF8;
            Console.WriteLine("REPORT " + report);
            // 允许 12px 的偏差：真实桌面可能同时有别的输入在移动鼠标。
            bool dragNearTarget = Math.Abs(form.State.DragUpX - 620) <= 12 &&
                Math.Abs(form.State.DragUpY - 370) <= 12;
            bool ok = form.State.FinishClicked && form.State.LeftDown == 5 &&
                form.State.LeftUp == 5 && form.State.RightDown == 1 && form.State.RightUp == 1 &&
                form.State.WheelDelta == -240 && form.State.DragSeen &&
                dragNearTarget;
            return ok ? 0 : 2;
        }
    }
}
