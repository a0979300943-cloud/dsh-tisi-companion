using System;
using System.Diagnostics;
using System.Drawing;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Forms;

namespace TisiMouseProbe
{
    internal sealed class ProbeState
    {
        public readonly object Sync = new object();
        public int LeftDown;
        public int LeftUp;
        public int RightDown;
        public int RightUp;
        public int MiddleDown;
        public int MiddleUp;
        public int CtrlLeftDown;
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
        public int CursorX;
        public int CursorY;
        public int OriginalX;
        public int OriginalY;
        public string Error = "";
    }

    internal sealed class ProbeForm : Form
    {
        private readonly ProbeState state;

        public ProbeForm(ProbeState state)
        {
            this.state = state;
            Text = "tisi_mouse — 蒂西的鼠标测试";
            ClientSize = new Size(760, 580);
            BackColor = Color.FromArgb(252, 248, 240);
            StartPosition = FormStartPosition.Manual;
            TopMost = true;
            DoubleBuffered = true;
            KeyPreview = true;
            SetStyle(ControlStyles.Selectable, true);
            TabStop = true;
        }

        protected override void OnPaint(PaintEventArgs e)
        {
            base.OnPaint(e);
            using (Font title = new Font("Microsoft YaHei UI", 18f, FontStyle.Bold))
            using (Font body = new Font("Microsoft YaHei UI", 10.5f))
            using (SolidBrush ink = new SolidBrush(Color.FromArgb(44, 48, 58)))
            using (SolidBrush muted = new SolidBrush(Color.FromArgb(106, 110, 122)))
            {
                e.Graphics.DrawString("tisi_mouse · 鼠标测试窗口", title, ink, 30, 24);
                e.Graphics.DrawString(
                    "这个窗口会被真实鼠标操作几秒钟。测试结束会松开所有按键并把光标移回原处。",
                    body, muted, 32, 74);
                e.Graphics.DrawString(
                    "依次验证：移动、左键、右键、双击、Ctrl+点击、中键、滚轮、拖动。",
                    body, ink, 32, 108);
                e.Graphics.DrawString(
                    "窗口只是测试用探针，不是插件本体。",
                    body, muted, 32, 142);
            }
        }

        protected override void OnMouseDown(MouseEventArgs e)
        {
            base.OnMouseDown(e);
            Focus();
            lock (state.Sync)
            {
                if (e.Button == MouseButtons.Left)
                {
                    state.LeftDown++;
                    if ((Control.ModifierKeys & Keys.Control) == Keys.Control)
                    {
                        state.CtrlLeftDown++;
                    }
                    state.LeftHeld = true;
                    state.DownX = e.X;
                    state.DownY = e.Y;
                    state.MovedDuringPress = 0;
                }
                else if (e.Button == MouseButtons.Right)
                {
                    state.RightDown++;
                }
                else if (e.Button == MouseButtons.Middle)
                {
                    state.MiddleDown++;
                }
            }
        }

        protected override void OnMouseMove(MouseEventArgs e)
        {
            base.OnMouseMove(e);
            lock (state.Sync)
            {
                if (state.LeftHeld)
                {
                    int dx = e.X - state.DownX;
                    int dy = e.Y - state.DownY;
                    if (dx * dx + dy * dy > 9)
                    {
                        state.MovedDuringPress++;
                        if (state.MovedDuringPress > 1)
                        {
                            state.DragMoves++;
                        }
                    }
                }
            }
        }

        protected override void OnMouseUp(MouseEventArgs e)
        {
            base.OnMouseUp(e);
            lock (state.Sync)
            {
                if (e.Button == MouseButtons.Left)
                {
                    state.LeftUp++;
                    if (state.LeftHeld && state.MovedDuringPress > 1)
                    {
                        state.DragSeen = true;
                        state.DragUpX = e.X;
                        state.DragUpY = e.Y;
                    }
                    state.LeftHeld = false;
                }
                else if (e.Button == MouseButtons.Right)
                {
                    state.RightUp++;
                }
                else if (e.Button == MouseButtons.Middle)
                {
                    state.MiddleUp++;
                }
            }
        }

        protected override void OnMouseWheel(MouseEventArgs e)
        {
            base.OnMouseWheel(e);
            lock (state.Sync)
            {
                state.WheelEvents++;
                state.WheelDelta += e.Delta;
            }
        }
    }

    internal static class Program
    {
        [DllImport("user32.dll")]
        private static extern bool SetProcessDpiAwarenessContext(IntPtr value);

        [DllImport("user32.dll")]
        private static extern bool SetProcessDPIAware();

        private static string helperPath;
        private static Form form;
        private static ProbeState state;
        private static Point[] points;

        [STAThread]
        private static int Main(string[] args)
        {
            if (args.Length < 2)
            {
                Console.Error.WriteLine("usage: TisiMouseProbe.exe <TisiMouse.exe> <report.json>");
                return 64;
            }
            helperPath = Path.GetFullPath(args[0]);
            string reportPath = Path.GetFullPath(args[1]);

            try
            {
                if (!SetProcessDpiAwarenessContext(new IntPtr(-4)))
                {
                    SetProcessDPIAware();
                }
            }
            catch
            {
                // The helper still reports coordinates in physical pixels.
            }

            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);

            state = new ProbeState();
            ProbeForm probeForm = new ProbeForm(state);
            form = probeForm;
            Rectangle work = Screen.PrimaryScreen.WorkingArea;
            probeForm.Location = new Point(
                work.Left + (work.Width - probeForm.Width) / 2,
                work.Top + (work.Height - probeForm.Height) / 2);

            bool started = false;
            probeForm.Shown += delegate
            {
                if (started) return;
                started = true;
                Thread worker = new Thread(RunSequence);
                worker.IsBackground = true;
                worker.Start();
            };

            Application.Run(probeForm);

            string report = BuildReport();
            File.WriteAllText(reportPath, report, new UTF8Encoding(false));
            Console.OutputEncoding = Encoding.UTF8;
            Console.WriteLine(report);

            return state.Error.Length == 0 && Verify().Length == 0 ? 0 : 2;
        }

        private static void RunSequence()
        {
            int originalX = 0;
            int originalY = 0;
            string failure = "";
            try
            {
                Thread.Sleep(700);
                originalX = CursorX();
                originalY = CursorY();
                lock (state.Sync)
                {
                    state.OriginalX = originalX;
                    state.OriginalY = originalY;
                }

                points = new Point[8];
                points[0] = ToScreen(new Point(120, 180)); // move / left click
                points[1] = ToScreen(new Point(250, 200)); // right click
                points[2] = ToScreen(new Point(390, 210)); // double click
                points[3] = ToScreen(new Point(540, 250)); // ctrl+left click
                points[4] = ToScreen(new Point(320, 320)); // middle click
                points[5] = ToScreen(new Point(310, 360)); // wheel
                points[6] = ToScreen(new Point(150, 420)); // drag start
                points[7] = ToScreen(new Point(580, 450)); // drag end
                Point moveEnd = ToScreen(new Point(620, 510));

                Helper("move " + points[0].X + " " + points[0].Y + " 80");
                Thread.Sleep(180);
                ReadCursor();
                if (state.CursorX != points[0].X || state.CursorY != points[0].Y)
                {
                    throw new Exception("move 后光标位置不匹配");
                }

                Helper("click " + points[0].X + " " + points[0].Y + " left 1 80 -");
                Thread.Sleep(200);
                ReadCursor();

                Helper("click " + points[1].X + " " + points[1].Y + " right 1 80 -");
                Thread.Sleep(200);
                ReadCursor();

                Helper("click " + points[2].X + " " + points[2].Y + " left 2 90 -");
                Thread.Sleep(200);
                ReadCursor();

                Helper("click " + points[3].X + " " + points[3].Y + " left 1 80 ctrl");
                Thread.Sleep(200);
                ReadCursor();

                Helper("click " + points[4].X + " " + points[4].Y + " middle 1 80 -");
                Thread.Sleep(200);
                ReadCursor();

                Helper("scroll " + points[5].X + " " + points[5].Y + " -2 0");
                Thread.Sleep(250);
                ReadCursor();

                Helper("drag " + points[6].X + " " + points[6].Y + " " +
                    points[7].X + " " + points[7].Y + " left 380 90 -");
                Thread.Sleep(250);
                ReadCursor();

                Helper("move " + moveEnd.X + " " + moveEnd.Y + " 120");
                Thread.Sleep(200);
                ReadCursor();
                if (Math.Abs(state.CursorX - moveEnd.X) > 3 || Math.Abs(state.CursorY - moveEnd.Y) > 3)
                {
                    throw new Exception("带时长的 move 后光标位置不匹配");
                }
            }
            catch (Exception ex)
            {
                failure = ex.Message;
            }
            finally
            {
                try
                {
                    Helper("release");
                }
                catch
                {
                    // Best-effort cleanup.
                }
                if (originalX != 0 || originalY != 0)
                {
                    try
                    {
                        Helper("move " + originalX + " " + originalY + " 0");
                        Thread.Sleep(180);
                        ReadCursor();
                    }
                    catch
                    {
                        // The report still shows the last cursor location from the helper.
                    }
                }
                lock (state.Sync)
                {
                    state.Error = failure;
                }
                try
                {
                    form.BeginInvoke(new Action(form.Close));
                }
                catch
                {
                    // The form may already be closing.
                }
            }
        }

        private static Point ToScreen(Point clientPoint)
        {
            return (Point)form.Invoke(new Func<Point, Point>(
                delegate(Point p) { return form.PointToScreen(p); }), clientPoint);
        }

        private static string Helper(string arguments)
        {
            ProcessStartInfo start = new ProcessStartInfo();
            start.FileName = helperPath;
            start.Arguments = arguments;
            start.UseShellExecute = false;
            start.CreateNoWindow = true;
            start.RedirectStandardOutput = true;
            start.RedirectStandardError = true;
            using (Process process = Process.Start(start))
            {
                string output = process.StandardOutput.ReadToEnd();
                string errors = process.StandardError.ReadToEnd();
                process.WaitForExit();
                if (process.ExitCode != 0)
                {
                    throw new Exception("helper 失败 (" + arguments + "): " + errors.Trim() + " " + output.Trim());
                }
                return output.Trim();
            }
        }

        private static int CursorX()
        {
            string output = Helper("position");
            Match match = Regex.Match(output, "\"x\":(-?\\d+)");
            if (!match.Success) throw new Exception("无法解析 position: " + output);
            return int.Parse(match.Groups[1].Value, CultureInfo.InvariantCulture);
        }

        private static int CursorY()
        {
            string output = Helper("position");
            Match match = Regex.Match(output, "\"y\":(-?\\d+)");
            if (!match.Success) throw new Exception("无法解析 position: " + output);
            return int.Parse(match.Groups[1].Value, CultureInfo.InvariantCulture);
        }

        private static void ReadCursor()
        {
            string output = Helper("position");
            Match x = Regex.Match(output, "\"x\":(-?\\d+)");
            Match y = Regex.Match(output, "\"y\":(-?\\d+)");
            if (!x.Success || !y.Success) throw new Exception("无法解析 position: " + output);
            lock (state.Sync)
            {
                state.CursorX = int.Parse(x.Groups[1].Value, CultureInfo.InvariantCulture);
                state.CursorY = int.Parse(y.Groups[1].Value, CultureInfo.InvariantCulture);
            }
        }

        private static string Verify()
        {
            StringBuilder failures = new StringBuilder();
            lock (state.Sync)
            {
                if (state.LeftDown != 5) failures.Append("LeftDown=" + state.LeftDown + "; ");
                // 显式 release 会为三个按键各补发一次 mouse-up，即使当时已经松开。
                if (state.LeftUp != 6) failures.Append("LeftUp=" + state.LeftUp + "; ");
                if (state.RightDown != 1) failures.Append("RightDown=" + state.RightDown + "; ");
                if (state.RightUp != 2) failures.Append("RightUp=" + state.RightUp + "; ");
                if (state.MiddleDown != 1) failures.Append("MiddleDown=" + state.MiddleDown + "; ");
                if (state.MiddleUp != 2) failures.Append("MiddleUp=" + state.MiddleUp + "; ");
                if (state.CtrlLeftDown < 1) failures.Append("CtrlLeftDown=" + state.CtrlLeftDown + "; ");
                if (state.WheelDelta != -240) failures.Append("WheelDelta=" + state.WheelDelta + "; ");
                if (!state.DragSeen) failures.Append("drag not seen; ");
                if (state.DragMoves < 2) failures.Append("DragMoves=" + state.DragMoves + "; ");
                if (state.DragSeen)
                {
                    if (Math.Abs(state.DragUpX - 580) > 3 || Math.Abs(state.DragUpY - 450) > 3)
                    {
                        failures.Append("drag up at (" + state.DragUpX + "," + state.DragUpY +
                            ") expected (580,450); ");
                    }
                }
                if (state.CursorX != state.OriginalX || state.CursorY != state.OriginalY)
                {
                    failures.Append("cursor not restored: (" + state.CursorX + "," + state.CursorY +
                        ") original (" + state.OriginalX + "," + state.OriginalY + "); ");
                }
                if (state.Error.Length > 0) failures.Append(state.Error + "; ");
            }
            return failures.ToString();
        }

        private static string BuildReport()
        {
            string failures = Verify();
            lock (state.Sync)
            {
                StringBuilder json = new StringBuilder();
                json.Append("{");
                json.Append("\"ok\":").Append(failures.Length == 0 ? "true" : "false").Append(",");
                json.Append("\"failures\":\"").Append(Escape(failures)).Append("\",");
                json.Append("\"leftDown\":").Append(state.LeftDown).Append(",");
                json.Append("\"leftUp\":").Append(state.LeftUp).Append(",");
                json.Append("\"rightDown\":").Append(state.RightDown).Append(",");
                json.Append("\"rightUp\":").Append(state.RightUp).Append(",");
                json.Append("\"middleDown\":").Append(state.MiddleDown).Append(",");
                json.Append("\"middleUp\":").Append(state.MiddleUp).Append(",");
                json.Append("\"ctrlLeftDown\":").Append(state.CtrlLeftDown).Append(",");
                json.Append("\"wheelEvents\":").Append(state.WheelEvents).Append(",");
                json.Append("\"wheelDelta\":").Append(state.WheelDelta).Append(",");
                json.Append("\"dragSeen\":").Append(state.DragSeen ? "true" : "false").Append(",");
                json.Append("\"dragMoves\":").Append(state.DragMoves).Append(",");
                json.Append("\"dragUpClient\":{\"x\":").Append(state.DragUpX).Append(",\"y\":").Append(state.DragUpY).Append("},");
                json.Append("\"originalCursor\":{\"x\":").Append(state.OriginalX).Append(",\"y\":").Append(state.OriginalY).Append("},");
                json.Append("\"finalCursor\":{\"x\":").Append(state.CursorX).Append(",\"y\":").Append(state.CursorY).Append("},");
                json.Append("\"error\":\"").Append(Escape(state.Error)).Append("\"");
                json.Append("}");
                return json.ToString();
            }
        }

        private static string Escape(string value)
        {
            if (value == null) return "";
            return value.Replace("\\", "\\\\").Replace("\"", "\\\"").Replace("\r", "\\r").Replace("\n", "\\n");
        }
    }
}
