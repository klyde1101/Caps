using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Globalization;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Windows.Forms;

// A read-only manifest scan may reuse parent checks. Deletion always uses a fresh walk.
static class InstalledPathCheck {
    internal static void Validate(string path, HashSet<string> visited = null) {
        for (string part = path; part != null; part = Path.GetDirectoryName(part)) {
            if (visited != null && !visited.Add(part)) break;
            FileAttributes attributes;
            try { attributes = File.GetAttributes(part); }
            catch (FileNotFoundException) { continue; }
            catch (DirectoryNotFoundException) { continue; }
            if ((attributes & FileAttributes.ReparsePoint) != 0)
                throw new IOException("A linked installation path prevents this operation: " + part);
        }
    }
}

static class UninstallLocation {
    internal static string Read() {
        using (var key = Microsoft.Win32.Registry.CurrentUser.OpenSubKey(@"Software\Microsoft\Windows\CurrentVersion\Uninstall\Caps"))
            return key == null ? null : key.GetValue("InstallLocation") as string;
    }
}

// Unified Caps design tokens — Post-Production Graphite + Studio Blurple (#7289DA).
// Matches src/desktop/renderer/tokens.css across surfaces, ink, semantic status, and typography.
static class Skin {
    // Core neutral studio surfaces
    internal static readonly Color Ground = Color.FromArgb(17, 18, 20);          // --bg #111214
    internal static readonly Color Bar = Color.FromArgb(21, 23, 26);             // --bar #15171A
    internal static readonly Color Surface = Color.FromArgb(24, 26, 29);         // --surface #181A1D
    internal static readonly Color SurfaceRaised = Color.FromArgb(32, 35, 39);   // --surface-raised #202327
    internal static readonly Color SurfaceSunken = Color.FromArgb(11, 12, 14);   // --surface-sunken #0B0C0E
    internal static readonly Color SegmentActive = Color.FromArgb(36, 40, 48);   // --segment-active #242830
    internal static readonly Color Line = Color.FromArgb(39, 42, 48);            // --line #272A30
    internal static readonly Color LineStrong = Color.FromArgb(54, 59, 68);      // --line-strong #363B44

    // Ink hierarchy
    internal static readonly Color Text = Color.FromArgb(242, 244, 247);         // --text #F2F4F7
    internal static readonly Color Muted = Color.FromArgb(156, 163, 175);        // --muted #9CA3AF
    internal static readonly Color Subtle = Color.FromArgb(107, 114, 128);       // --subtle #6B7280
    internal static readonly Color Stats = Muted;

    // Studio Blurple accent
    internal static readonly Color Accent = Color.FromArgb(114, 137, 218);       // --accent #7289DA
    internal static readonly Color AccentHover = Color.FromArgb(131, 151, 224);  // --accent-hover #8397E0
    internal static readonly Color AccentPressed = Color.FromArgb(95, 117, 196);
    internal static readonly Color AccentTint = Color.FromArgb(27, 32, 54);      // --accent-tint #1B2036
    internal static readonly Color AccentLine = Color.FromArgb(52, 65, 115);     // --accent-line #344173
    internal static readonly Color AccentText = Color.FromArgb(155, 175, 242);   // --accent-text #9BAFF2
    internal static readonly Color OnAccent = Color.FromArgb(10, 13, 22);        // --on-accent #0A0D16

    // Semantic status
    internal static readonly Color Success = Color.FromArgb(74, 222, 128);       // --success #4ADE80
    internal static readonly Color SuccessTint = Color.FromArgb(17, 36, 25);     // --success-tint #112419
    internal static readonly Color SuccessLine = Color.FromArgb(30, 70, 46);     // --success-line #1E462E
    internal static readonly Color Error = Color.FromArgb(248, 113, 113);        // --danger #F87171
    internal static readonly Color DangerTint = Color.FromArgb(40, 20, 22);      // --danger-tint #281416
    internal static readonly Color DangerLine = Color.FromArgb(82, 36, 40);      // --danger-line #522428

    static readonly string Face = FindFirst("Segoe UI Variable Text", "Segoe UI");
    static readonly string DisplayFace = FindFirst("Segoe UI Variable Display", "Segoe UI Variable Text", "Segoe UI");
    static readonly string StrongFace = FindFirst("Segoe UI Semibold", Face);
    static readonly string MonoFace = FindFirst("Cascadia Mono", "Consolas", "Courier New");
    static readonly Dictionary<string, Bitmap> Images = new Dictionary<string, Bitmap>();
    internal static bool? MotionOverride; // Preview/test override; production follows Windows accessibility settings.
    [DllImport("user32.dll")] static extern bool SystemParametersInfo(uint action, uint parameter, out bool value, uint flags);
    internal static bool Motion { get { if (MotionOverride.HasValue) return MotionOverride.Value; bool enabled; return !SystemParametersInfo(0x1042, 0, out enabled, 0) || enabled; } }

    static string FindFirst(params string[] candidates) {
        foreach (string name in candidates)
            foreach (FontFamily f in FontFamily.Families)
                if (f.Name == name) return f.Name;
        return "Segoe UI";
    }
    internal static Font Font(float size, FontStyle style = FontStyle.Regular) {
        return new Font(style == FontStyle.Bold ? StrongFace : Face, size * 72f / 96f,
            style == FontStyle.Bold && StrongFace != Face ? FontStyle.Regular : style, GraphicsUnit.Point);
    }
    internal static Font DisplayFont(float size, FontStyle style = FontStyle.Bold) {
        string family = style == FontStyle.Bold && DisplayFace == "Segoe UI" ? StrongFace : DisplayFace;
        FontStyle resolved = style == FontStyle.Bold && family == StrongFace ? FontStyle.Regular : style;
        return new Font(family, size * 72f / 96f, resolved, GraphicsUnit.Point);
    }
    internal static Font MonoFont(float size, FontStyle style = FontStyle.Regular) {
        return new Font(MonoFace, size * 72f / 96f, style, GraphicsUnit.Point);
    }
    internal static GraphicsPath Round(RectangleF r, float radius) {
        var p = new GraphicsPath();
        float d = Math.Max(0.1f, Math.Min(radius * 2, Math.Min(r.Width, r.Height)));
        p.AddArc(r.X, r.Y, d, d, 180, 90);
        p.AddArc(r.Right - d, r.Y, d, d, 270, 90);
        p.AddArc(r.Right - d, r.Bottom - d, d, d, 0, 90);
        p.AddArc(r.X, r.Bottom - d, d, d, 90, 90);
        p.CloseFigure();
        return p;
    }
    internal static Bitmap Image(string name) {
        Bitmap cached; if (Images.TryGetValue(name, out cached)) return new Bitmap(cached);
        using (var stream = Assembly.GetExecutingAssembly().GetManifestResourceStream(name))
        using (var source = new Bitmap(stream)) {
            int left = source.Width, top = source.Height, right = 0, bottom = 0;
            for (int y = 0; y < source.Height; y++)
                for (int x = 0; x < source.Width; x++)
                    if (source.GetPixel(x, y).A > 0) {
                        left = Math.Min(left, x); top = Math.Min(top, y);
                        right = Math.Max(right, x + 1); bottom = Math.Max(bottom, y + 1);
                    }
            var result = source.Clone(Rectangle.FromLTRB(left, top, right, bottom), System.Drawing.Imaging.PixelFormat.Format32bppArgb);
            Images.Add(name, new Bitmap(result));
            return result;
        }
    }
    internal static CapsButton RepositoryButton() {
        var button = new CapsButton(false) {
            Text = InstallerIdentity.Publisher, Font = Font(13.5f), TabIndex = 2, Quiet = true,
            Image = Image("github-mark.png"),
            AccessibleName = InstallerIdentity.Publisher + " on GitHub",
            AccessibleDescription = "Opens the Caps repository in your default browser."
        };
        button.Disposed += (s, e) => button.Image.Dispose();
        button.Click += (s, e) => {
            try { Process.Start(new ProcessStartInfo(InstallerIdentity.Url) { UseShellExecute = true }); }
            catch (Win32Exception) { MessageBox.Show(button.FindForm(), "Open " + InstallerIdentity.Url + " in your browser.", "Caps on GitHub", MessageBoxButtons.OK, MessageBoxIcon.Information); }
        };
        return button;
    }
}

// Both production windows and their previews use this exact shell and layout.
class SetupWindow : Form {
    [DllImport("user32.dll")] static extern bool ReleaseCapture();
    [DllImport("user32.dll")] static extern IntPtr SendMessage(IntPtr window, int message, IntPtr wParam, IntPtr lParam);
    readonly Bitmap titleIcon;
    readonly CaptionButton minimize, maximize, close;
    bool updatingChrome;
    internal float LayoutScale { get { return ClientSize.Width / 760f; } }
    protected SetupWindow(string title) {
        Text = title; AutoScaleDimensions = new SizeF(96, 96); AutoScaleMode = AutoScaleMode.Dpi; ClientSize = new Size(760, 640);
        BackColor = Skin.Ground; ForeColor = Skin.Text; Font = Skin.Font(14); FormBorderStyle = FormBorderStyle.None;
        MaximizeBox = false; StartPosition = FormStartPosition.CenterScreen; DoubleBuffered = true;
        Icon = Icon.ExtractAssociatedIcon(Assembly.GetExecutingAssembly().Location); titleIcon = Skin.Image("caps-icon.png");
        minimize = new CaptionButton(0) { AccessibleName = "Minimize" };
        maximize = new CaptionButton(1) { AccessibleName = "Maximize", Enabled = false };
        close = new CaptionButton(2) { AccessibleName = "Close" };
        Controls.AddRange(new Control[] { minimize, maximize, close });
        minimize.Click += (s, e) => WindowState = FormWindowState.Minimized;
        close.Click += (s, e) => Close();
        Resize += (s, e) => UpdateChrome(); UpdateChrome();
    }
    protected override void OnLayout(LayoutEventArgs e) { base.OnLayout(e); UpdateChrome(); }
    void UpdateChrome() {
        float scale = LayoutScale; if (scale <= 0 || updatingChrome) return; updatingChrome = true;
        if (minimize != null) {
            int w = (int)Math.Round(46 * scale), h = (int)Math.Round(45 * scale), edge = (int)Math.Ceiling(scale);
            close.Bounds = new Rectangle(ClientSize.Width - edge - w, edge, w, h - edge);
            maximize.Bounds = new Rectangle(close.Left - w, edge, w, h - edge);
            minimize.Bounds = new Rectangle(maximize.Left - w, edge, w, h - edge);
        }
        using (var path = Skin.Round(new RectangleF(0, 0, ClientSize.Width, ClientSize.Height), 10 * scale)) {
            var old = Region; Region = new Region(path); if (old != null) old.Dispose();
        }
        Invalidate(); updatingChrome = false;
    }
    protected override void OnMouseDown(MouseEventArgs e) {
        base.OnMouseDown(e);
        if (e.Button == MouseButtons.Left && e.Y < 46 * LayoutScale) { ReleaseCapture(); SendMessage(Handle, 0xA1, new IntPtr(2), IntPtr.Zero); }
    }
    protected override void OnPaint(PaintEventArgs e) {
        base.OnPaint(e); float scale = LayoutScale; if (scale <= 0) return;
        e.Graphics.SmoothingMode = SmoothingMode.AntiAlias;
        e.Graphics.InterpolationMode = InterpolationMode.HighQualityBicubic;
        float barHeight = 46 * scale;
        using (var b = new SolidBrush(Skin.Bar)) e.Graphics.FillRectangle(b, 0, 0, Width, barHeight);
        using (var pen = new Pen(Skin.Line, Math.Max(1f, scale))) e.Graphics.DrawLine(pen, 0, barHeight, Width, barHeight);
        if (titleIcon != null) e.Graphics.DrawImage(titleIcon, new RectangleF(16 * scale, 13 * scale, 20 * scale, 20 * scale));
        using (var f = Skin.DisplayFont(13.5f * scale * 96 / e.Graphics.DpiX, FontStyle.Bold))
            TextRenderer.DrawText(e.Graphics, Text, f, new Rectangle((int)(45 * scale), 0, (int)(400 * scale), (int)barHeight),
                Skin.Text, TextFormatFlags.NoPadding | TextFormatFlags.VerticalCenter | TextFormatFlags.SingleLine);
        using (var p = Skin.Round(new RectangleF(scale / 2, scale / 2, Width - scale, Height - scale), 10 * scale))
        using (var pen = new Pen(Skin.Line, scale)) e.Graphics.DrawPath(pen, p);
        foreach (Control control in Controls) {
            var button = control as CapsButton;
            if (button != null && button.KeyboardFocused) {
                var r = button.Bounds; r.Inflate((int)(3 * scale), (int)(3 * scale));
                using (var p = Skin.Round(r, 8 * scale)) using (var pen = new Pen(Skin.Accent, 2 * scale)) e.Graphics.DrawPath(pen, p);
            }
        }
    }
    protected override void OnShown(EventArgs e) { base.OnShown(e); ActiveControl = null; }
    protected override void Dispose(bool disposing) { if (disposing && titleIcon != null) titleIcon.Dispose(); base.Dispose(disposing); }
}

sealed class CaptionButton : Button {
    readonly int kind; bool hover;
    internal CaptionButton(int value) {
        kind = value; TabStop = false; FlatStyle = FlatStyle.Flat; FlatAppearance.BorderSize = 0;
        SetStyle(ControlStyles.UserPaint | ControlStyles.OptimizedDoubleBuffer | ControlStyles.AllPaintingInWmPaint, true);
    }
    protected override void OnMouseEnter(EventArgs e) { hover = true; Invalidate(); base.OnMouseEnter(e); }
    protected override void OnMouseLeave(EventArgs e) { hover = false; Invalidate(); base.OnMouseLeave(e); }
    protected override void OnPaint(PaintEventArgs e) {
        float scale = Width / 46f;
        e.Graphics.Clear(Enabled && hover ? (kind == 2 ? Color.FromArgb(196, 43, 28) : Skin.SegmentActive) : Skin.Bar);
        e.Graphics.SmoothingMode = SmoothingMode.AntiAlias;
        float x = Width / 2f, y = Height / 2f;
        Color glyph = !Enabled ? Skin.LineStrong : hover && kind == 2 ? Color.White : hover ? Skin.Text : Skin.Muted;
        using (var pen = new Pen(glyph, Math.Max(1f, scale))) {
            if (kind == 0) e.Graphics.DrawLine(pen, x - 5 * scale, y, x + 5 * scale, y);
            else if (kind == 1) e.Graphics.DrawRectangle(pen, x - 4.5f * scale, y - 4.5f * scale, 9 * scale, 9 * scale);
            else {
                e.Graphics.DrawLine(pen, x - 4.5f * scale, y - 4.5f * scale, x + 4.5f * scale, y + 4.5f * scale);
                e.Graphics.DrawLine(pen, x + 4.5f * scale, y - 4.5f * scale, x - 4.5f * scale, y + 4.5f * scale);
            }
        }
    }
}

sealed class AlignedLabel : Label {
    internal int LineHeight;
    internal AlignedLabel() {
        AutoSize = false; UseMnemonic = false; TabStop = false;
        SetStyle(ControlStyles.UserPaint | ControlStyles.OptimizedDoubleBuffer | ControlStyles.AllPaintingInWmPaint, true);
    }
    protected override void OnPaint(PaintEventArgs e) {
        var flags = TextFormatFlags.NoPadding | TextFormatFlags.NoPrefix | TextFormatFlags.WordBreak;
        if (LineHeight > 0) {
            float scale = FindForm().ClientSize.Width / 760f; int y = 0;
            foreach (string paragraph in Text.Split('\n')) {
                string line = "";
                foreach (string word in paragraph.Split(' ')) {
                    string next = line.Length == 0 ? word : line + " " + word;
                    if (line.Length > 0 && TextRenderer.MeasureText(e.Graphics, next, Font, Size.Empty, TextFormatFlags.NoPadding | TextFormatFlags.SingleLine).Width > Width) {
                        TextRenderer.DrawText(e.Graphics, line, Font, new Point(0, y), ForeColor, TextFormatFlags.NoPadding | TextFormatFlags.NoPrefix);
                        y += (int)(LineHeight * scale); line = word;
                    } else line = next;
                }
                TextRenderer.DrawText(e.Graphics, line, Font, new Point(0, y), ForeColor, TextFormatFlags.NoPadding | TextFormatFlags.NoPrefix);
                y += (int)(LineHeight * scale);
            }
            return;
        }
        if (TextAlign == ContentAlignment.MiddleRight) flags |= TextFormatFlags.Right | TextFormatFlags.VerticalCenter;
        TextRenderer.DrawText(e.Graphics, Text, Font, ClientRectangle, ForeColor, flags);
    }
}

sealed class SetupLayout : Component {
    internal readonly PictureBox Logo;
    internal readonly Label Heading, Description, Note, Stage, Part, Percent, Detail, Rate;
    internal readonly SetupSteps Steps;
    internal readonly SurfacePanel Card;
    internal readonly TextBox Folder, ErrorDetails;
    internal readonly CapsProgress Progress;
    internal readonly CapsButton Primary, Secondary, Repository;
    internal readonly LinkLabel DetailsLink;
    internal readonly VersionPill Version;

    static Label AddLabel(Control parent, string text, int x, int y, int w, int h, float size, Color color, FontStyle style, bool display = false, bool mono = false) {
        Font font = mono ? Skin.MonoFont(size, style) : display ? Skin.DisplayFont(size, style) : Skin.Font(size, style);
        var label = new AlignedLabel {
            Text = text, Bounds = new Rectangle(x, y, w, h), Font = font,
            ForeColor = color, BackColor = parent is SurfacePanel ? Skin.Surface : Skin.Ground
        };
        parent.Controls.Add(label);
        return label;
    }

    internal SetupLayout(SetupWindow window, bool removal, string directory, string downloadSize) {
        Logo = new PictureBox { Bounds = new Rectangle(48, 76, 48, 48), Image = Skin.Image("caps-icon.png"), SizeMode = PictureBoxSizeMode.Zoom, TabStop = false };
        window.Controls.Add(Logo); Logo.Disposed += (s, e) => Logo.Image.Dispose();
        AddLabel(window, "Caps", 110, 74, 260, 30, 22, Skin.Text, FontStyle.Bold, display: true);
        AddLabel(window, removal ? "Uninstall for Windows" : "Setup for Windows", 110, 105, 280, 22, 13.5f, Skin.Muted, FontStyle.Regular);
        Version = new VersionPill { Text = "Version " + InstallerIdentity.Version, Bounds = new Rectangle(520, 84, 192, 32) };
        window.Controls.Add(Version);

        Heading = AddLabel(window, removal ? "Uninstall Caps?" : "Install Caps", 48, 158, 664, 34, 24, Skin.Text, FontStyle.Bold, display: true);
        Description = AddLabel(window, removal
            ? "This removes Caps and its CPU and GPU speech tools from your PC.\nClose Caps before you continue."
            : "Caps makes captions right on your PC. Setup downloads the CPU and GPU speech tools you need to get started.",
            48, 198, 560, 48, 14.5f, Skin.Muted, FontStyle.Regular);
        ((AlignedLabel)Description).LineHeight = 22;

        Steps = new SetupSteps { Bounds = new Rectangle(38, 264, 684, 48) };
        if (removal) Steps.Labels = new[] { "Check files", "Remove app", "Done" };
        window.Controls.Add(Steps);

        Card = new SurfacePanel { Bounds = new Rectangle(48, 326, 664, 162) };
        window.Controls.Add(Card);

        Stage = AddLabel(Card, "Installation folder", 24, 20, 484, 24, 15.5f, Skin.Text, FontStyle.Bold, display: true);
        Part = AddLabel(Card, "", 24, 46, 484, 22, 13.5f, Skin.Muted, FontStyle.Regular);
        Part.Visible = false;
        Percent = AddLabel(Card, "", 516, 18, 124, 46, 28, Skin.Text, FontStyle.Bold, mono: true);
        Percent.TextAlign = ContentAlignment.MiddleRight;
        Percent.Visible = false;

        Folder = new TextBox {
            Bounds = new Rectangle(34, 64, 596, 20), Text = directory, BorderStyle = BorderStyle.None,
            BackColor = Skin.SurfaceSunken, ForeColor = Skin.Text, Font = Skin.MonoFont(12.5f),
            ReadOnly = true, AccessibleName = "Installation folder", TabIndex = 3
        };
        Card.Controls.Add(Folder); Folder.BringToFront();
        Card.FramedInput = Folder;
        Folder.VisibleChanged += (s, e) => Card.Invalidate();

        Progress = new CapsProgress {
            Bounds = new Rectangle(24, 78, 616, 28), Visible = false,
            AccessibleName = removal ? "Uninstall progress" : "Installation progress"
        };
        Card.Controls.Add(Progress);

        Detail = AddLabel(Card, removal ? "" : downloadSize + " download", 24, 118, 616, 22, 13, Skin.Muted, FontStyle.Regular);
        Rate = AddLabel(Card, "", 324, 118, 316, 22, 12.5f, Skin.Muted, FontStyle.Regular, mono: true);
        Rate.TextAlign = ContentAlignment.MiddleRight;
        Rate.Visible = false;

        ErrorDetails = new TextBox {
            Bounds = new Rectangle(34, 54, 596, 86), Multiline = true, ReadOnly = true, BorderStyle = BorderStyle.None,
            BackColor = Skin.SurfaceSunken, ForeColor = Skin.Muted, Font = Skin.MonoFont(12.5f),
            ScrollBars = ScrollBars.Vertical, Visible = false,
            AccessibleName = removal ? "Uninstall error details" : "Installation error details"
        };
        Card.Controls.Add(ErrorDetails);
        Card.FramedLog = ErrorDetails;
        ErrorDetails.VisibleChanged += (s, e) => Card.Invalidate();

        Note = AddLabel(window, removal
            ? "Your settings, downloaded models, and caption files are kept."
            : "Windows may ask permission to create the Caps folder. Allow at least 12 GB of free space.",
            48, 504, 664, 26, 13.5f, Skin.Muted, FontStyle.Regular);
        DetailsLink = new LinkLabel {
            Bounds = new Rectangle(48, 504, 200, 26), Text = "Show details", Font = Skin.Font(13.5f),
            LinkColor = Skin.AccentText, ActiveLinkColor = Skin.Accent, VisitedLinkColor = Skin.AccentText,
            LinkBehavior = LinkBehavior.HoverUnderline, Visible = false, TabIndex = 4
        };
        window.Controls.Add(DetailsLink);

        window.Controls.Add(new Panel { Bounds = new Rectangle(48, 548, 664, 1), BackColor = Skin.Line, TabStop = false });

        Repository = Skin.RepositoryButton();
        Repository.Bounds = new Rectangle(48, 566, TextRenderer.MeasureText(Repository.Text, Repository.Font).Width + 46, 40);
        window.Controls.Add(Repository);

        Secondary = new CapsButton(false) { Bounds = new Rectangle(434, 566, 116, 40), Text = "Cancel", TabIndex = 0 };
        Primary = new CapsButton(true) { Bounds = new Rectangle(562, 566, 150, 40), Text = removal ? "Uninstall Caps" : "Install Caps", TabIndex = 1, Danger = removal };
        window.Controls.Add(Secondary); window.Controls.Add(Primary);
    }
}

sealed class VersionPill : Control {
    internal Color DotColor = Skin.Accent;
    internal VersionPill() {
        Font = Skin.MonoFont(12.5f); ForeColor = Skin.Muted; TabStop = false;
        SetStyle(ControlStyles.UserPaint | ControlStyles.OptimizedDoubleBuffer | ControlStyles.AllPaintingInWmPaint, true);
    }
    protected override void OnPaint(PaintEventArgs e) {
        e.Graphics.Clear(Skin.Ground); e.Graphics.SmoothingMode = SmoothingMode.AntiAlias;
        float s = Height / 32f;
        using (var p = Skin.Round(new RectangleF(.5f * s, .5f * s, Width - s, Height - s), 6 * s)) {
            using (var b = new SolidBrush(Skin.Surface)) e.Graphics.FillPath(b, p);
            using (var pen = new Pen(Skin.Line, s)) e.Graphics.DrawPath(pen, p);
        }
        var flags = TextFormatFlags.NoPadding | TextFormatFlags.VerticalCenter | TextFormatFlags.NoPrefix | TextFormatFlags.SingleLine;
        int textW = TextRenderer.MeasureText(e.Graphics, Text, Font, Size.Empty, flags).Width;
        float dot = 6.5f * s, gap = 8 * s;
        float startX = (Width - (dot + gap + textW)) / 2f;
        using (var b = new SolidBrush(DotColor)) e.Graphics.FillEllipse(b, startX, (Height - dot) / 2f, dot, dot);
        TextRenderer.DrawText(e.Graphics, Text, Font, new Rectangle((int)(startX + dot + gap), 0, textW + 4, Height), Skin.Muted, flags);
    }
}

sealed class SetupSteps : Control {
    internal string[] Labels = new[] { "Download", "Check files", "Install" };
    int current = -1;
    readonly Stopwatch clock = Stopwatch.StartNew();
    readonly Timer timer;
    internal bool DownloadArrow = true;
    internal int Current {
        get { return current; }
        set {
            current = value;
            AccessibleName = string.Join(", ", Labels) + "; " + (value >= Labels.Length ? "complete" : value < 0 ? "ready" : Labels[value]);
            timer.Enabled = value >= 0 && value < Labels.Length;
            Invalidate();
        }
    }
    internal SetupSteps() {
        Font = Skin.Font(13.5f); TabStop = false;
        SetStyle(ControlStyles.UserPaint | ControlStyles.OptimizedDoubleBuffer | ControlStyles.AllPaintingInWmPaint, true);
        timer = new Timer { Interval = 32 };
        timer.Tick += (s, e) => { if (Skin.Motion) Invalidate(); };
    }
    internal float Inset { get { return (float)Math.Floor(Height * 10f / 48); } }
    internal float ConnectorWidth { get { float s = Height / 48f; return (Width - 20 * s - 3 * 138 * s - 64 * s) / 2; } }
    protected override void OnPaint(PaintEventArgs e) {
        e.Graphics.Clear(Skin.Ground); e.Graphics.SmoothingMode = SmoothingMode.AntiAlias;
        float s = Height / 48f, group = 138 * s, line = ConnectorWidth;
        double seconds = clock.Elapsed.TotalSeconds;
        float midY = Height / 2f;
        float pillH = 34 * s, pillTop = midY - pillH / 2f;

        using (var normal = Skin.Font(13.5f * s * 96 / e.Graphics.DpiX))
        using (var bold = Skin.Font(13.5f * s * 96 / e.Graphics.DpiX, FontStyle.Bold))
        for (int i = 0; i < 3; i++) {
            float x = Inset + i * (group + line + 32 * s);
            bool done = current > i, active = current == i;

            // Horizontal connector between step pills
            if (i < 2) {
                float start = x + group + 12 * s, end = x + group + line + 20 * s;
                using (var pen = new Pen(done ? Skin.Accent : Skin.LineStrong, Math.Max(1.5f, 2 * s)))
                    e.Graphics.DrawLine(pen, start, midY, end, midY);
                if (active) {
                    var state = e.Graphics.Save();
                    e.Graphics.SetClip(new RectangleF(start, midY - 2 * s, end - start, 4 * s));
                    float span = end - start;
                    float lead = Skin.Motion ? start - span + (float)(seconds / 2.2 % 1) * span * 2 : start;
                    using (var b = new LinearGradientBrush(new RectangleF(lead, midY - s, Math.Max(1, span), 2 * s), Color.Transparent, Skin.Accent, 0f)) {
                        b.InterpolationColors = new ColorBlend {
                            Colors = new[] { Color.FromArgb(0, Skin.Accent), Skin.Accent, Color.FromArgb(0, Skin.Accent) },
                            Positions = new[] { 0f, .5f, 1f }
                        };
                        e.Graphics.FillRectangle(b, lead, midY - s, span, 2 * s);
                    }
                    e.Graphics.Restore(state);
                }
            }

            // Studio pill matching .job-steps li in processing.css
            Color pillFill = done ? Skin.SuccessTint : active ? Skin.AccentTint : Skin.SurfaceSunken;
            Color pillBorder = done ? Skin.SuccessLine : active ? Skin.AccentLine : Skin.Line;
            Color dotColor = done ? Skin.Success : active ? Skin.Accent : Skin.LineStrong;
            Color textColor = done || active ? Skin.Text : Skin.Subtle;

            using (var pill = Skin.Round(new RectangleF(x, pillTop, group, pillH), 6 * s)) {
                using (var b = new SolidBrush(pillFill)) e.Graphics.FillPath(b, pill);
                using (var pen = new Pen(pillBorder, Math.Max(1f, s))) e.Graphics.DrawPath(pen, pill);
            }

            // Left status badge / dot
            float cx = x + 16 * s;
            if (done) {
                float r = 7 * s;
                using (var b = new SolidBrush(Skin.Success)) e.Graphics.FillEllipse(b, cx - r, midY - r, r * 2, r * 2);
                using (var pen = new Pen(Skin.OnAccent, Math.Max(1.5f, 1.75f * s)) { StartCap = LineCap.Round, EndCap = LineCap.Round, LineJoin = LineJoin.Round })
                    e.Graphics.DrawLines(pen, new[] { new PointF(cx - 3.2f * s, midY), new PointF(cx - 0.8f * s, midY + 2.5f * s), new PointF(cx + 3.5f * s, midY - 2.5f * s) });
            } else if (active) {
                if (Skin.Motion) {
                    float pulse = (float)(0.5 + 0.5 * Math.Sin(seconds * Math.PI * 2 / 1.4));
                    float halo = (4 + 3.5f * pulse) * s;
                    using (var b = new SolidBrush(Color.FromArgb((int)(55 * (1 - pulse * 0.6f)), Skin.Accent)))
                        e.Graphics.FillEllipse(b, cx - halo, midY - halo, halo * 2, halo * 2);
                }
                float r = 4 * s;
                using (var b = new SolidBrush(dotColor)) e.Graphics.FillEllipse(b, cx - r, midY - r, r * 2, r * 2);
            } else {
                float r = 4 * s;
                using (var b = new SolidBrush(dotColor)) e.Graphics.FillEllipse(b, cx - r, midY - r, r * 2, r * 2);
            }

            using (var b = new SolidBrush(textColor))
            using (var format = new StringFormat(StringFormat.GenericTypographic) { LineAlignment = StringAlignment.Center, FormatFlags = StringFormatFlags.NoWrap })
                e.Graphics.DrawString(Labels[i], active ? bold : normal, b, new RectangleF(x + 30 * s, pillTop, group - 36 * s, pillH), format);
        }
    }
    protected override void Dispose(bool disposing) { if (disposing) timer.Dispose(); base.Dispose(disposing); }
}

sealed class SurfacePanel : Panel {
    internal Color BorderColor = Skin.Line;
    internal TextBox FramedInput, FramedLog;
    internal SurfacePanel() { DoubleBuffered = true; BackColor = Skin.Ground; TabStop = false; }
    internal void SetState(string state) {
        BorderColor = state == "active" ? Skin.AccentLine
            : state == "complete" ? Skin.SuccessLine
            : state == "error" ? Skin.DangerLine
            : Skin.Line;
        Invalidate();
    }
    protected override void OnPaintBackground(PaintEventArgs e) {
        e.Graphics.Clear(Skin.Ground);
        e.Graphics.SmoothingMode = SmoothingMode.AntiAlias;
        float s = Width / 664f;
        using (var p = Skin.Round(new RectangleF(.5f * s, .5f * s, Width - s, Height - s), 10 * s)) {
            using (var b = new SolidBrush(Skin.Surface)) e.Graphics.FillPath(b, p);
            using (var pen = new Pen(BorderColor, Math.Max(1f, s))) e.Graphics.DrawPath(pen, p);
        }
        // Sunken Studio input well behind Folder path (matching input[type="text"] in base.css)
        if (FramedInput != null && FramedInput.Visible) {
            var r = new RectangleF(FramedInput.Left - 10 * s, FramedInput.Top - 10 * s, FramedInput.Width + 20 * s, FramedInput.Height + 18 * s);
            using (var p = Skin.Round(r, 6 * s)) {
                using (var b = new SolidBrush(Skin.SurfaceSunken)) e.Graphics.FillPath(b, p);
                using (var pen = new Pen(Skin.LineStrong, Math.Max(1f, s))) e.Graphics.DrawPath(pen, p);
            }
        }
        // Sunken technical log well behind ErrorDetails (matching .log-panel pre in base.css)
        if (FramedLog != null && FramedLog.Visible) {
            var r = new RectangleF(FramedLog.Left - 10 * s, FramedLog.Top - 8 * s, FramedLog.Width + 20 * s, FramedLog.Height + 16 * s);
            using (var p = Skin.Round(r, 6 * s)) {
                using (var b = new SolidBrush(Skin.SurfaceSunken)) e.Graphics.FillPath(b, p);
                using (var pen = new Pen(Skin.Line, Math.Max(1f, s))) e.Graphics.DrawPath(pen, p);
            }
        }
    }
}

sealed class CapsButton : Button {
    readonly bool primary;
    bool hovered, pressed, mouseFocus;
    internal bool Quiet;
    bool danger;
    internal bool Danger { get { return danger; } set { danger = value; Invalidate(); } }
    internal bool KeyboardFocused { get { return Focused && ShowFocusCues && !mouseFocus; } }
    internal CapsButton(bool main) {
        primary = main; FlatStyle = FlatStyle.Flat; FlatAppearance.BorderSize = 0;
        Font = Skin.Font(13.5f, main ? FontStyle.Bold : FontStyle.Regular); Cursor = Cursors.Hand;
        SetStyle(ControlStyles.UserPaint | ControlStyles.OptimizedDoubleBuffer | ControlStyles.AllPaintingInWmPaint, true);
    }
    void RefreshFocus() { Invalidate(); if (Parent != null) { var r = Bounds; r.Inflate(8, 8); Parent.Invalidate(r); } }
    protected override void OnMouseEnter(EventArgs e) { hovered = true; Invalidate(); base.OnMouseEnter(e); }
    protected override void OnMouseLeave(EventArgs e) { hovered = false; Invalidate(); base.OnMouseLeave(e); }
    protected override void OnMouseDown(MouseEventArgs e) { mouseFocus = true; pressed = true; RefreshFocus(); base.OnMouseDown(e); }
    protected override void OnMouseUp(MouseEventArgs e) { pressed = false; Invalidate(); base.OnMouseUp(e); }
    protected override void OnKeyDown(KeyEventArgs e) { mouseFocus = false; if (e.KeyCode == Keys.Space) pressed = true; RefreshFocus(); base.OnKeyDown(e); }
    protected override void OnKeyUp(KeyEventArgs e) { pressed = false; RefreshFocus(); base.OnKeyUp(e); }
    protected override void OnGotFocus(EventArgs e) { mouseFocus = Control.MouseButtons != MouseButtons.None; RefreshFocus(); base.OnGotFocus(e); }
    protected override void OnLostFocus(EventArgs e) { pressed = false; RefreshFocus(); base.OnLostFocus(e); }
    protected override void OnPaint(PaintEventArgs e) {
        e.Graphics.Clear(Parent.BackColor); e.Graphics.SmoothingMode = SmoothingMode.AntiAlias;
        float s = Height / 40f;
        Color fill, border = Color.Transparent, ink;
        bool drawBorder = false;

        if (!Enabled) {
            fill = primary ? Skin.SurfaceRaised : Quiet ? Parent.BackColor : Skin.Surface;
            border = Skin.Line; drawBorder = !Quiet; ink = Skin.Subtle;
        } else if (danger) {
            fill = pressed ? Skin.DangerTint : hovered ? Skin.DangerLine : Skin.DangerTint;
            border = Skin.DangerLine; drawBorder = true;
            ink = hovered ? Skin.Text : Skin.Error;
        } else if (primary) {
            fill = pressed ? Skin.AccentPressed : hovered ? Skin.AccentHover : Skin.Accent;
            ink = Skin.OnAccent;
        } else if (Quiet) {
            fill = pressed ? Skin.SurfaceRaised : hovered ? Skin.SurfaceRaised : Parent.BackColor;
            ink = hovered ? Skin.Text : Skin.Muted;
        } else {
            fill = pressed ? Skin.Surface : hovered ? Skin.SegmentActive : Skin.SurfaceRaised;
            border = Skin.LineStrong; drawBorder = true;
            ink = Skin.Text;
        }

        using (var p = Skin.Round(new RectangleF(.5f * s, .5f * s, Width - s, Height - s), 6 * s)) {
            using (var b = new SolidBrush(fill)) e.Graphics.FillPath(b, p);
            if (drawBorder) using (var pen = new Pen(border, Math.Max(1f, s))) e.Graphics.DrawPath(pen, p);
        }
        var bounds = ClientRectangle;
        var flags = TextFormatFlags.NoPadding | TextFormatFlags.HorizontalCenter | TextFormatFlags.VerticalCenter | TextFormatFlags.NoPrefix | TextFormatFlags.SingleLine;
        if (Image != null) {
            int size = (int)(16 * s), gap = (int)(8 * s), text = TextRenderer.MeasureText(e.Graphics, Text, Font, Size.Empty, flags).Width;
            int left = (Width - size - gap - text) / 2;
            e.Graphics.InterpolationMode = InterpolationMode.HighQualityBicubic;
            e.Graphics.DrawImage(Image, new Rectangle(left, (Height - size) / 2, size, size));
            bounds = new Rectangle(left + size + gap, 0, text, Height);
        }
        TextRenderer.DrawText(e.Graphics, Text, Font, bounds, ink, flags);
    }
}

sealed class CapsProgress : Control {
    readonly Timer timer;
    readonly Stopwatch clock = Stopwatch.StartNew();
    double target, startValue, transitionStart;
    long lastAnnouncement;
    bool active;
    internal bool Failed, Indeterminate, Complete;
    internal bool Active { get { return active; } set { active = value; timer.Enabled = value; Invalidate(); } }
    internal double RenderedValue {
        get {
            if (!Skin.Motion || !active) return target;
            double t = Math.Min(1, Math.Max(0, (clock.Elapsed.TotalSeconds - transitionStart) / .3));
            return startValue + (target - startValue) * (1 - Math.Pow(1 - t, 3));
        }
    }
    internal double Value {
        get { return target; }
        set {
            double before = target; startValue = RenderedValue; transitionStart = clock.Elapsed.TotalSeconds;
            target = Math.Max(0, Math.Min(1, value));
            if (Math.Floor(before * 100) != Math.Floor(target * 100) && (Environment.TickCount - lastAnnouncement >= 3000 || target == 1)) {
                lastAnnouncement = Environment.TickCount; AccessibilityNotifyClients(AccessibleEvents.ValueChange, -1);
            }
            Invalidate();
        }
    }
    internal void Reset() { target = startValue = 0; Complete = false; Invalidate(); }
    protected override AccessibleObject CreateAccessibilityInstance() { return new ProgressAccessibility(this); }
    sealed class ProgressAccessibility : Control.ControlAccessibleObject {
        readonly CapsProgress owner; internal ProgressAccessibility(CapsProgress control) : base(control) { owner = control; }
        public override string Value { get { return owner.Indeterminate ? "In progress" : Math.Floor(owner.Value * 100).ToString(CultureInfo.InvariantCulture) + "%"; } set { } }
        public override AccessibleStates State { get { return base.State | AccessibleStates.ReadOnly; } }
    }
    internal CapsProgress() {
        TabStop = false; SetStyle(ControlStyles.UserPaint | ControlStyles.OptimizedDoubleBuffer | ControlStyles.AllPaintingInWmPaint, true);
        AccessibleName = "Installation progress"; AccessibleRole = AccessibleRole.ProgressBar;
        timer = new Timer { Interval = 16 }; timer.Tick += (s, e) => { if (Skin.Motion) Invalidate(); };
    }
    protected override void OnPaint(PaintEventArgs e) {
        e.Graphics.Clear(Skin.Surface); e.Graphics.SmoothingMode = SmoothingMode.AntiAlias;
        float s = Height / 28f, h = Math.Max(4f, 6 * s), y = (Height - h) / 2f;
        Color trackColor = Failed ? Skin.DangerTint : Skin.SurfaceRaised;
        Color fillColor = Failed ? Skin.Error : Complete ? Skin.Success : Skin.Accent;

        using (var track = Skin.Round(new RectangleF(0, y, Width, h), h / 2f)) {
            using (var b = new SolidBrush(trackColor)) e.Graphics.FillPath(b, track);
            if (Indeterminate && !Failed) {
                var state = e.Graphics.Save();
                e.Graphics.SetClip(track);
                float seg = Width * 0.32f;
                float offset = active && Skin.Motion
                    ? -seg + (float)((clock.Elapsed.TotalSeconds / 1.4) % 1.0) * (Width + seg)
                    : (Width - seg) / 2f;
                using (var pill = Skin.Round(new RectangleF(offset, y, seg, h), h / 2f))
                using (var b = new SolidBrush(fillColor)) e.Graphics.FillPath(b, pill);
                e.Graphics.Restore(state);
                return;
            }
            float w = (float)(RenderedValue * Width);
            if (w <= 0.5f) return;
            using (var fill = Skin.Round(new RectangleF(0, y, Math.Max(h, w), h), h / 2f)) {
                var state = e.Graphics.Save();
                e.Graphics.SetClip(track);
                using (var b = new SolidBrush(fillColor)) e.Graphics.FillPath(b, fill);
                e.Graphics.Restore(state);
            }
        }
    }
    protected override void Dispose(bool disposing) { if (disposing) timer.Dispose(); base.Dispose(disposing); }
}

// Presentation-only moving average. No effect on the download worker or scheduling.
sealed class DownloadEstimate {
    struct Sample { internal double Time; internal long Bytes; internal Sample(double t, long b) { Time = t; Bytes = b; } }
    readonly List<Sample> samples = new List<Sample>();
    internal double Speed { get; private set; }
    internal bool Stable { get; private set; }
    internal void Reset() { samples.Clear(); Speed = 0; Stable = false; }
    internal void Update(double now, long current) {
        if (samples.Count > 0 && (now < samples[samples.Count - 1].Time || current < samples[samples.Count - 1].Bytes)) Reset();
        if (samples.Count > 0 && now - samples[samples.Count - 1].Time < .5) return;
        samples.Add(new Sample(now, current)); while (samples.Count > 2 && samples[1].Time <= now - 10) samples.RemoveAt(0);
        double span = now - samples[0].Time; Speed = span > 0 ? (current - samples[0].Bytes) / span : 0; Stable = span >= 3 && Speed > 0;
    }
    internal string Remaining(long remaining) {
        if (!Stable || remaining <= 0) return ""; double seconds = remaining / Speed;
        return seconds < 60 ? "less than a minute left" : "about " + Math.Ceiling(seconds / 60).ToString(CultureInfo.InvariantCulture) + " min left";
    }
}
