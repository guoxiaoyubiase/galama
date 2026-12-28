// Optional Windows 7 SP1 status surface. This can only request navigation
// to one of two panels. No approval, task or text input crosses this file.
using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Text;
using System.Globalization;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Windows.Forms;

internal sealed class Snapshot
{
    public bool Fresh;
    public bool Paused;
    public int Running, Queued, Attention, Review, Accepted, Failed, Pose;
    public int Pending, Reason, Ticket;
    private static readonly long Epoch = new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc).Ticks;

    public static Snapshot Read(string path)
    {
        Snapshot empty = new Snapshot();
        try
        {
            if (String.IsNullOrEmpty(path) || !Path.IsPathRooted(path) || path.StartsWith(@"\\") ||
                path.StartsWith("//") || !String.Equals(Path.GetFileName(path), "status.txt", StringComparison.OrdinalIgnoreCase))
                return empty;
            string line;
            using (FileStream f = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete))
            {
                if (f.Length > 128) return empty;
                using (StreamReader reader = new StreamReader(f))
                    line = reader.ReadToEnd().Trim();
            }
            string[] fields = line.Split('|');
            bool current = fields.Length == 13 && fields[0] == "GALAMA2";
            if (!current && ((fields.Length != 9 && fields.Length != 10) || fields[0] != "GALAMA1")) return empty;
            long stamp;
            if (!Int64.TryParse(fields[1], NumberStyles.None, CultureInfo.InvariantCulture, out stamp)) return empty;
            long now = (DateTime.UtcNow.Ticks - Epoch) / TimeSpan.TicksPerMillisecond;
            if (stamp < now - 65000 || stamp > now + 5000) return empty;
            int[] n = new int[7];
            for (int i = 0; i < n.Length; i++)
                if (!Int32.TryParse(fields[i + 2], NumberStyles.None, CultureInfo.InvariantCulture, out n[i]) ||
                    n[i] < 0 || n[i] > 999) return empty;
            if (n[6] > 1) return empty;
            Snapshot s = new Snapshot();
            if (fields.Length >= 10 && (!Int32.TryParse(fields[9], NumberStyles.None,
                CultureInfo.InvariantCulture, out s.Pose) || s.Pose < 0 || s.Pose > 3)) return empty;
            if (current && (!Int32.TryParse(fields[10], NumberStyles.None, CultureInfo.InvariantCulture, out s.Pending) ||
                !Int32.TryParse(fields[11], NumberStyles.None, CultureInfo.InvariantCulture, out s.Reason) ||
                !Int32.TryParse(fields[12], NumberStyles.None, CultureInfo.InvariantCulture, out s.Ticket) ||
                s.Pending < 0 || s.Pending > 999 || s.Reason < 0 || s.Reason > 11 || s.Ticket < 1000000000)) return empty;
            s.Fresh = true;
            s.Running = n[0]; s.Queued = n[1]; s.Attention = n[2];
            s.Review = n[3]; s.Accepted = n[4]; s.Failed = n[5]; s.Paused = n[6] == 1;
            return s;
        }
        catch (IOException) { return empty; }
        catch (UnauthorizedAccessException) { return empty; }
        catch (ArgumentException) { return empty; }
        catch (NotSupportedException) { return empty; }
    }

    public static string DefaultPath()
    {
        string home = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "ZCode-Win7");
        string suffix = @".zcode\cli\plugins\data\galama@galama-community\status.txt";
        string win7 = Path.Combine(home, suffix);
        if (File.Exists(win7)) return win7;
        string profile = Environment.GetEnvironmentVariable("USERPROFILE");
        if (!String.IsNullOrEmpty(profile))
        {
            string standard = Path.Combine(profile, suffix);
            if (File.Exists(standard)) return standard;
        }
        return win7;
    }
}

internal sealed class GalamaMonitor : Form
{
    private const int W = 302, H = 159;
    private readonly string path;
    private static readonly string[] Poses = new string[] { "glm.png", "study.png", "focus.png", "success.png" };
    private int pose = -1;
    private Image portrait;
    private Stream png;
    private Icon currentIcon;
    [DllImport("user32.dll")]
    private static extern bool DestroyIcon(IntPtr handle);
    private readonly Timer clock = new Timer();
    private float scale = 1;
    private Point origin;
    private bool dragging;
    private bool hover;
    private bool folded;
    private int pressed;
    private int requesting;
    private DateTime requested;
    private Snapshot state = new Snapshot();
    private static readonly Color Paper = Color.FromArgb(248, 249, 253);
    private static readonly Color Ink = Color.FromArgb(31, 37, 61);
    private static readonly Color Muted = Color.FromArgb(88, 99, 127);
    private static readonly Color Blue = Color.FromArgb(64, 84, 175);
    private static readonly Color Orange = Color.FromArgb(159, 85, 24);

    private GalamaMonitor(string statusFile)
    {
        path = statusFile;
        ShowPortrait(0);
        Text = "小狐娘";
        BackColor = Paper;
        AutoScaleMode = AutoScaleMode.None;
        FormBorderStyle = FormBorderStyle.None;
        DoubleBuffered = true;
        TopMost = true;
        ShowInTaskbar = true;
        StartPosition = FormStartPosition.Manual;
        using (Graphics g = CreateGraphics()) scale = g.DpiX / 96f;
        ClientSize = new Size((int)Math.Round(W * scale), (int)Math.Round(H * scale));
        Rectangle area = Screen.PrimaryScreen.WorkingArea;
        Location = new Point(area.Right - Width - 16, area.Bottom - Height - 16);
        KeyPreview = true;
        KeyDown += delegate(object sender, KeyEventArgs e) {
            if (e.KeyCode == Keys.Escape) Close();
            if (e.KeyCode == Keys.Enter) Request(1);
            if (e.KeyCode == Keys.Space) Fold();
        };
        MouseDown += BeginDrag;
        MouseMove += MoveDrag;
        MouseUp += delegate(object sender, MouseEventArgs e) {
            if (pressed != 0 && pressed == ButtonAt(e.Location)) Request(pressed);
            dragging = false; Capture = false; pressed = 0;
        };
        MouseLeave += delegate { hover = false; Invalidate(); };
        clock.Interval = 3000;
        clock.Tick += delegate { UpdateStatus(); };
        Shown += delegate { UpdateStatus(); clock.Start(); };
    }

    private void ShowPortrait(int index)
    {
        if (pose == index) return;
        if (portrait != null) portrait.Dispose();
        if (png != null) png.Dispose();
        png = Assembly.GetExecutingAssembly().GetManifestResourceStream(Poses[index]);
        portrait = Image.FromStream(png);
        // Use the same image for the form and its taskbar entry.
        using (Bitmap badge = new Bitmap(64, 64))
        {
            using (Graphics g = Graphics.FromImage(badge))
            {
                g.InterpolationMode = InterpolationMode.HighQualityBicubic;
                DrawPortrait(g, 0, 0, 64);
            }
            IntPtr handle = badge.GetHicon();
            try
            {
                Icon next = (Icon)Icon.FromHandle(handle).Clone();
                Icon = next;
                if (currentIcon != null) currentIcon.Dispose();
                currentIcon = next;
            }
            finally { DestroyIcon(handle); }
        }
        pose = index;
    }

    private void DrawPortrait(Graphics g, float x, float y, float size)
    {
        float fit = size / Math.Max(portrait.Width, portrait.Height);
        float width = portrait.Width * fit, height = portrait.Height * fit;
        g.DrawImage(portrait, x + (size - width) / 2, y + (size - height) / 2, width, height);
    }

    private void UpdateStatus()
    {
        state = Snapshot.Read(String.IsNullOrEmpty(path) ? Snapshot.DefaultPath() : path);
        if (requesting != 0 && (state.Ticket != requesting || (DateTime.UtcNow - requested).TotalSeconds > 12))
            requesting = 0;
        ShowPortrait(state.Pose);
        Invalidate();
    }

    private void Fold()
    {
        int bottom = Bottom;
        folded = !folded;
        Height = (int)Math.Round((folded ? 62 : H) * scale);
        Top = Math.Max(Screen.FromControl(this).WorkingArea.Top, bottom - Height);
        Invalidate();
    }

    private int ButtonAt(Point point)
    {
        float x = point.X / scale, y = point.Y / scale;
        if (folded || y < 118 || y > 150) return 0;
        if (x >= 12 && x <= 146) return 1;
        return x >= 156 && x <= W - 12 ? 2 : 0;
    }

    private void Request(int target)
    {
        if ((target != 1 && target != 2) || requesting != 0 || !state.Fresh || state.Ticket == 0) return;
        string file = String.IsNullOrEmpty(path) ? Snapshot.DefaultPath() : path;
        Snapshot latest = Snapshot.Read(file);
        if (!latest.Fresh || latest.Ticket != state.Ticket) { UpdateStatus(); return; }
        try
        {
            string request = Path.Combine(Path.GetDirectoryName(file), "panel-request.txt");
            byte[] body = System.Text.Encoding.ASCII.GetBytes("GALAMA2|" +
                latest.Ticket.ToString(CultureInfo.InvariantCulture) + "|" + target.ToString(CultureInfo.InvariantCulture));
            using (FileStream stream = new FileStream(request, FileMode.CreateNew, FileAccess.Write, FileShare.None))
                stream.Write(body, 0, body.Length);
            requesting = latest.Ticket;
            requested = DateTime.UtcNow;
            Invalidate();
        }
        catch (IOException) { UpdateStatus(); }
        catch (UnauthorizedAccessException) { UpdateStatus(); }
    }

    private bool IsClose(Point point) { return point.X >= (W - 34) * scale && point.Y <= 35 * scale; }
    private void BeginDrag(object sender, MouseEventArgs e)
    {
        if (e.Button != MouseButtons.Left) return;
        if (IsClose(e.Location)) { Close(); return; }
        if (e.X >= (W - 60) * scale && e.Y < 35 * scale) { Fold(); return; }
        pressed = ButtonAt(e.Location);
        if (pressed != 0) { Capture = true; return; }
        origin = e.Location;
        dragging = true;
        Capture = true;
    }

    private void MoveDrag(object sender, MouseEventArgs e)
    {
        if (dragging)
        {
            Point pointer = Cursor.Position;
            Rectangle area = Screen.FromPoint(pointer).WorkingArea;
            int x = Math.Max(area.Left, Math.Min(area.Right - Width, pointer.X - origin.X));
            int y = Math.Max(area.Top, Math.Min(area.Bottom - Height, pointer.Y - origin.Y));
            Location = new Point(x, y);
            return;
        }
        bool hit = IsClose(e.Location);
        if (hover != hit) { hover = hit; Cursor = hit ? Cursors.Hand : Cursors.SizeAll; Invalidate(); }
    }

    private static void Label(Graphics g, string text, Color color, float size, bool bold,
        float x, float y, float w, float h, bool centered)
    {
        using (Font font = new Font("Microsoft YaHei", size, bold ? FontStyle.Bold : FontStyle.Regular, GraphicsUnit.Pixel))
        using (Brush brush = new SolidBrush(color))
        using (StringFormat format = new StringFormat())
        {
            format.Alignment = centered ? StringAlignment.Center : StringAlignment.Near;
            format.LineAlignment = StringAlignment.Center;
            format.FormatFlags = StringFormatFlags.NoWrap;
            format.Trimming = StringTrimming.EllipsisCharacter;
            g.DrawString(text, font, brush, new RectangleF(x, y, w, h), format);
        }
    }

    protected override void OnPaint(PaintEventArgs e)
    {
        Draw(e.Graphics, scale);
    }

    private void Draw(Graphics g, float factor)
    {
        g.ScaleTransform(factor, factor);
        g.Clear(Paper);
        g.SmoothingMode = SmoothingMode.AntiAlias;
        g.TextRenderingHint = TextRenderingHint.ClearTypeGridFit;
        g.InterpolationMode = InterpolationMode.HighQualityBicubic;
        using (Pen pen = new Pen(Color.FromArgb(203, 211, 231)))
        {
            g.DrawRectangle(pen, .5f, .5f, W - 1, (folded ? 62 : H) - 1);
            if (!folded) g.DrawLine(pen, 14, 61, W - 14, 61);
        }
        DrawPortrait(g, 12, 5, 51);
        Label(g, "小狐娘", Ink, 16, true, 69, 7, 120, 23, false);
        string status;
        Color accent = Blue;
        string[] prompts = new string[] { "", "有会话等你处理", "请核对会话状态", "请检查 ZCode 连接", "有任务未完成",
            "提醒到时间了", "交付检查未通过", "交付等你验收", "本轮仍在进行", "有任务等待较久", "新派发已暂停", "电脑操作请核对" };
        if (!state.Fresh) { status = "等待读取状态，请检查插件设置"; accent = Muted; }
        else if (requesting != 0) status = "正在请求打开面板…";
        else if (state.Reason > 0) {
            status = prompts[state.Reason] + "  ·  " + state.Pending.ToString() + " 项动态";
            if (state.Reason < 7) accent = Orange;
        }
        else if (state.Ticket == 0 && state.Attention > 0) { status = "有会话需要你处理"; accent = Orange; }
        else if (state.Paused) { status = "已暂停新任务"; accent = Orange; }
        else if (state.Ticket == 0 && state.Failed > 0) { status = state.Failed.ToString() + " 个任务失败，请在插件中查看"; accent = Orange; }
        else if (state.Ticket == 0 && state.Review > 0) status = "有新的交付结果";
        else if (state.Running > 0 || state.Queued > 0) status = "正在跟进任务";
        else status = "空闲  ·  已验收 " + state.Accepted.ToString() + " 项";
        Label(g, status, accent, 11.5f, false, 69, 30, 219, 21, false);
        using (Pen pen = new Pen(hover ? Color.Firebrick : Muted, 1.5f))
        {
            g.DrawLine(pen, W - 24, 14, W - 14, 24);
            g.DrawLine(pen, W - 24, 24, W - 14, 14);
        }
        using (Pen pen = new Pen(Muted, 1.5f))
        {
            g.DrawLine(pen, W - 54, 19, W - 44, 19);
            if (folded) g.DrawLine(pen, W - 49, 14, W - 49, 24);
        }
        if (folded) return;
        int[] numbers = new int[] { state.Running, state.Queued, state.Attention, state.Review };
        string[] labels = new string[] { "执行中", "排队", "待处理", "待验收" };
        for (int i = 0; i < 4; ++i)
        {
            int x = 7 + i * 72;
            Color valueColor = state.Fresh ? (i == 2 && numbers[i] > 0 ? Orange : Ink) : Muted;
            Label(g, state.Fresh ? numbers[i].ToString() : "–", valueColor, 17, true, x, 65, 72, 25, true);
            Label(g, labels[i], Muted, 11.5f, false, x, 89, 72, 22, true);
        }
        bool enabled = state.Fresh && state.Ticket > 0 && requesting == 0;
        using (Brush brush = new SolidBrush(Color.FromArgb(230, 235, 253)))
        {
            g.FillRectangle(brush, 12, 118, 134, 31);
            g.FillRectangle(brush, 156, 118, 134, 31);
        }
        Label(g, "查看动态", enabled ? Blue : Muted, 12, true, 12, 118, 134, 31, true);
        Label(g, "电脑操作", enabled ? Blue : Muted, 12, true, 156, 118, 134, 31, true);
    }

    protected override void Dispose(bool disposing)
    {
        if (disposing)
        {
            clock.Dispose();
            if (currentIcon != null) { Icon = null; currentIcon.Dispose(); currentIcon = null; }
            portrait.Dispose();
            png.Dispose();
        }
        base.Dispose(disposing);
    }

    [STAThread]
    private static int Main(string[] args)
    {
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        bool demo = args.Length == 3 && args[0] == "--render";
        if (args.Length > 1 && !demo) return 2;
        using (GalamaMonitor form = new GalamaMonitor(demo ? args[1] : (args.Length == 1 ? args[0] : null)))
        {
            if (!demo) { Application.Run(form); return 0; }
            // Local layout test only. Refuse to overwrite the caller's files.
            form.UpdateStatus();
            using (Bitmap bmp = new Bitmap(W * 2, H * 2))
            using (Graphics g = Graphics.FromImage(bmp))
            using (FileStream output = new FileStream(args[2], FileMode.CreateNew, FileAccess.Write))
            {
                form.Draw(g, 2);
                bmp.Save(output, System.Drawing.Imaging.ImageFormat.Png);
            }
            return form.state.Fresh ? 0 : 3;
        }
    }
}
