// Windows 7 / .NET Framework 3.5+. No keyboard hook, input simulation,
// screen capture or desktop-wide window enumeration. The manual picker binds
// one control. A longer session binds one user-approved local window.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Automation;

internal sealed class ControlTarget
{
    private readonly AutomationElement element;
    private readonly int[] runtime;
    private readonly int process;
    private readonly long started;
    private readonly int window;
    private readonly string windowTitle, name, identifier, framework, app;
    private readonly string previous;
    private readonly Stopwatch age = Stopwatch.StartNew();
    private bool used;
    public readonly string Kind;

    internal const string Sensitive = @"密码|密钥|口令|凭据|支付|转账|登录|验证[码身份]|安全中心|令牌|卡号|验证码|信用卡|命令行|终端|passw|passwd|pin\b|secret|api.?key|token|credential|sign.?in|log.?in|security|payment|authenticat|terminal|one.time|credit.?card|otp\b";
    internal const string DeniedApp = @"^(cmd|powershell(_ise)?|pwsh|conhost|windowsterminal|explorer|taskmgr|regedit|runas|consent|mmc|control|rundll32|credentialuibroker|mstsc|mshta|wscript|cscript|iexplore|firefox|msedge|chrome|brave|opera|vivaldi|zcode.*|codex|chatgpt|winlogon|logonui|systemsettings|securityhealth.*|msmpeng|msascui.*|keepass.*|1password.*|bitwarden.*|lastpass.*)$";
    private const string Tabs = @"^(详情|详细信息|预览|概览|目录|结果|列表|表格|摘要|说明|统计|内容|文档|正文|常规|帮助|overview|summary|details|general|preview|results|list|table|contents|help|statistics)$";
    private const string Buttons = @"^(预览|查找|查找下一个|查找上一个|下一页|上一页|筛选|展开|折叠|放大|缩小|preview|find|find next|find previous|next page|previous page|filter|expand|collapse|zoom in|zoom out)$";
    private static readonly RegexOptions Options = RegexOptions.IgnoreCase | RegexOptions.CultureInvariant;
    private static readonly TreeWalker Walker = TreeWalker.ControlViewWalker;

    private static void Require(bool ok)
    {
        if (!ok) throw new InvalidOperationException();
    }

    internal static AutomationElement WindowOf(AutomationElement item, int pid)
    {
        AutomationElement result = null;
        for (int level = 0; level < 24 && item != null && item.Current.ProcessId == pid; level++)
        {
            AutomationElement.AutomationElementInformation c = item.Current;
            Require(!c.IsPassword && c.IsEnabled && !c.IsOffscreen);
            if (c.ControlType == ControlType.Window && c.NativeWindowHandle != 0) result = item;
            if (c.ControlType == ControlType.Document || c.ControlType == ControlType.Menu ||
                c.ControlType == ControlType.MenuBar) throw new InvalidOperationException();
            item = Walker.GetParent(item);
        }
        Require(result != null);
        return result;
    }

    public ControlTarget(AutomationElement item)
    {
        Require(item != null);
        element = item;
        AutomationElement.AutomationElementInformation c = item.Current;
        Require(!c.IsPassword && c.IsEnabled && !c.IsOffscreen);
        process = c.ProcessId;
        using (Process owner = Process.GetProcessById(process))
        {
            app = owner.ProcessName;
            started = owner.StartTime.ToUniversalTime().Ticks;
        }
        Require(!Regex.IsMatch(app, DeniedApp, Options));
        framework = c.FrameworkId;
        Require(framework == "Win32" || framework == "WinForm" || framework == "WPF");
        AutomationElement.AutomationElementInformation top = WindowOf(item, process).Current;
        window = top.NativeWindowHandle;
        windowTitle = top.Name;
        Require(!String.IsNullOrEmpty(windowTitle) && top.ClassName != "#32770");
        runtime = item.GetRuntimeId();
        identifier = c.AutomationId;
        name = c.Name;
        Require(!String.IsNullOrEmpty(name) && name.Length <= 80 && runtime != null && runtime.Length > 0);
        Require(!Regex.IsMatch(String.Join(" ", new string[] { app, windowTitle, name, identifier }), Sensitive, Options));
        if (c.ControlType == ControlType.Edit)
        {
            ValuePattern field = (ValuePattern)item.GetCurrentPattern(ValuePattern.Pattern);
            Require(!field.Current.IsReadOnly);
            previous = field.Current.Value;
            // Never share the old contents. Some providers use the value as
            // the accessible name. Reject those instead of echoing the value.
            Require(previous != null && previous.Length <= 2000 &&
                (previous.Length == 0 || previous != name));
            Kind = "fill";
        }
        else if (c.ControlType == ControlType.TabItem)
        {
            Require(Regex.IsMatch(name, Tabs, Options));
            SelectionItemPattern tab = (SelectionItemPattern)item.GetCurrentPattern(SelectionItemPattern.Pattern);
            Require(!tab.Current.IsSelected);
            Kind = "tab";
        }
        else
        {
            Require(c.ControlType == ControlType.Button && Regex.IsMatch(name, Buttons, Options));
            Require(item.GetCurrentPattern(InvokePattern.Pattern) is InvokePattern);
            Kind = "click";
        }
    }

    internal string Label { get { return name; } }
    internal bool Empty { get { return String.IsNullOrEmpty(previous); } }
    internal int Host { get { return window; } }

    internal void VerifyWritten(string body)
    {
        ControlTarget current = new ControlTarget(element);
        Require(current.Kind == "fill" && current.started == started && current.process == process &&
            current.window == window && current.windowTitle == windowTitle &&
            current.name == name && current.identifier == identifier && current.previous == body);
    }

    public string Description()
    {
        return Kind + "|" + Desktop.Encode(app) + "|" + Desktop.Encode(windowTitle) + "|" +
            Desktop.Encode(name) + "|" + (String.IsNullOrEmpty(previous) ? "0" : "1");
    }

    public void Perform(string kind, string body)
    {
        Require(!used && age.ElapsedMilliseconds < 120000 && kind == Kind);
        used = true;
        ControlTarget current = new ControlTarget(element);
        Require(current.Kind == Kind && current.process == process && current.started == started &&
            current.window == window && current.windowTitle == windowTitle && current.name == name &&
            current.identifier == identifier && current.framework == framework && current.app == app &&
            current.previous == previous && current.runtime.Length == runtime.Length);
        for (int i = 0; i < runtime.Length; i++) Require(runtime[i] == current.runtime[i]);
        if (kind == "fill")
        {
            Require(!String.IsNullOrEmpty(body) && body.Length <= 2000);
            ValuePattern field = (ValuePattern)element.GetCurrentPattern(ValuePattern.Pattern);
            Require(!element.Current.IsPassword && !field.Current.IsReadOnly && field.Current.Value == previous);
            field.SetValue(body.Replace("\r\n", "\n").Replace("\n", "\r\n"));
            Require(!element.Current.IsPassword && field.Current.Value.Replace("\r\n", "\n") == body);
        }
        else if (kind == "tab")
        {
            Require(body == name);
            SelectionItemPattern tab = (SelectionItemPattern)element.GetCurrentPattern(SelectionItemPattern.Pattern);
            Require(!tab.Current.IsSelected);
            tab.Select();
            for(int i=0;i<10 && !tab.Current.IsSelected;i++)Thread.Sleep(40);
            Require(tab.Current.IsSelected);
        }
        else
        {
            Require(body == name);
            ((InvokePattern)element.GetCurrentPattern(InvokePattern.Pattern)).Invoke();
        }
    }
}

// Only standardized labels of available controls leave the native process.
// Other document contents and window titles stay on this machine.
internal sealed class WindowTarget
{
    private const string Fields = @"^(标题|主题|关键词|关键字|筛选|搜索|查找|查找内容|描述|摘要|备注|正文|内容|名称|title|subject|keywords?|filter|search|find|find what|description|summary|notes?|body|content|name)\s*[:：]?$";
    private const string Protected = @"密码|密钥|凭证|登录|支付|验证身份|令牌|收款|转账|付款|购买|银行|下单|提交|注册|发送|聊天|邮件|订单|账户|账号|钱包|终端|控制台|执行命令|下载|上传|浏览器|account|banking|wallet|password|credit.?card|payment|browser|message|sign.?in|sign.?up|mail|webview|terminal|console|execute";
    private const RegexOptions Options = RegexOptions.IgnoreCase | RegexOptions.CultureInvariant;
    private readonly AutomationElement root;
    private readonly int pid, handle;
    private readonly string app, title;
    private readonly long birth;
    private readonly List<ControlTarget> options = new List<ControlTarget>();
    private readonly Dictionary<string,bool> used = new Dictionary<string,bool>();
    private readonly Dictionary<ControlTarget,string> written = new Dictionary<ControlTarget,string>();
    private bool ready;
    private int scanned;
    private string fingerprint;
    private readonly StringBuilder state = new StringBuilder();

    private static void Require(bool ok)
    {
        if (!ok) throw new InvalidOperationException();
    }

    public WindowTarget(AutomationElement picked)
    {
        pid = picked.Current.ProcessId;
        root = ControlTarget.WindowOf(picked, pid);
        handle = root.Current.NativeWindowHandle;
        title = root.Current.Name;
        using (Process owner = Process.GetProcessById(pid))
        {
            app = owner.ProcessName;
            birth = owner.StartTime.ToUniversalTime().Ticks;
        }
        Require(!String.IsNullOrEmpty(title) && title.Length <= 150 && handle != 0 &&
            !Regex.IsMatch(app, ControlTarget.DeniedApp, Options) &&
            !Regex.IsMatch(app+" "+title, Protected+"|"+ControlTarget.Sensitive+@"|[\u0000-\u001f\u202a-\u202e\u2066-\u2069]", Options));
        Require(root.Current.ClassName != "#32770");
    }

    public bool Confirm()
    {
        using (System.Windows.Forms.Form owner = new System.Windows.Forms.Form())
        {
            owner.TopMost = true;
            owner.ShowInTaskbar = false;
            owner.StartPosition = System.Windows.Forms.FormStartPosition.CenterScreen;
            string prompt = "仅允许小狐娘操作下面这一个窗口吗？\r\n\r\n" + app + "\r\n" + title +
                "\r\n\r\n最多六步，仅填写空白普通输入框、切换指定标签页和点击浏览类按钮。可操作的控件名称及操作结果会发给模型。请勿选择包含敏感数据或会自动提交的窗口。";
            return System.Windows.Forms.MessageBox.Show(owner, prompt, "小狐娘 · 核对窗口",
                System.Windows.Forms.MessageBoxButtons.YesNo, System.Windows.Forms.MessageBoxIcon.Question,
                System.Windows.Forms.MessageBoxDefaultButton.Button2) == System.Windows.Forms.DialogResult.Yes;
        }
    }

    private void Verify()
    {
        using (Process owner = Process.GetProcessById(pid))
            Require(owner.StartTime.ToUniversalTime().Ticks == birth);
        AutomationElement.AutomationElementInformation c = root.Current;
        Require(c.ProcessId == pid && c.NativeWindowHandle == handle && c.Name == title &&
            c.IsEnabled && !c.IsOffscreen && !c.IsPassword);
    }

    private void Inspect(AutomationElement parent, int depth)
    {
        Require(depth < 12);
        TreeWalker walker = TreeWalker.ControlViewWalker;
        for (AutomationElement el = walker.GetFirstChild(parent); el != null; el = walker.GetNextSibling(el))
        {
            Require(++scanned <= 200);
            AutomationElement.AutomationElementInformation c = el.Current;
            Require(!c.IsPassword && c.ProcessId == pid && c.ControlType != ControlType.Document &&
                c.ControlType != ControlType.Window);
            if (!c.IsEnabled || c.IsOffscreen) continue;
            if (c.ControlType == ControlType.Menu || c.ControlType == ControlType.MenuBar ||
                c.ControlType == ControlType.ToolBar || c.ControlType == ControlType.TitleBar) continue;
            if (c.ControlType == ControlType.Text || c.ControlType == ControlType.StatusBar)
            {
                // Compare the local status without disclosing its contents.
                state.Append(c.Name.GetHashCode()).Append(';');
                continue;
            }
            if (c.ControlType == ControlType.TabItem) Inspect(el, depth+1);
            if (c.ControlType != ControlType.Edit && c.ControlType != ControlType.Button && c.ControlType != ControlType.TabItem)
            {
                Inspect(el, depth+1);
                continue;
            }
            Require(!Regex.IsMatch(c.Name+" "+c.AutomationId, Protected+"|"+ControlTarget.Sensitive, Options));
            if (c.ControlType == ControlType.Edit && !Regex.IsMatch(c.Name, Fields, Options)) continue;
            ControlTarget candidate;
            try { candidate = new ControlTarget(el); }
            catch (InvalidOperationException) { continue; }
            if (!candidate.Empty || candidate.Host != handle) continue;
            state.Append(candidate.Kind).Append(candidate.Label).Append(';');
            if (!used.ContainsKey(candidate.Label)) options.Add(candidate);
            Require(options.Count <= 24);
        }
    }

    public string Observe()
    {
        Verify();
        ready = false;
        scanned = 0;
        options.Clear();
        state.Length = 0;
        Inspect(root,0);
        fingerprint = state.ToString();
        // Do not offer indistinguishable fields or duplicate buttons.
        Dictionary<string,int> counts = new Dictionary<string,int>();
        foreach (ControlTarget option in options)
            counts[option.Label] = counts.ContainsKey(option.Label) ? counts[option.Label]+1 : 1;
        options.RemoveAll(delegate(ControlTarget item) { return counts[item.Label] != 1; });
        StringBuilder line = new StringBuilder("READY");
        foreach (ControlTarget option in options)
            line.Append('|').Append(option.Kind).Append(':').Append(Desktop.Encode(option.Label));
        ready = true;
        return line.ToString();
    }

    public string Perform(int index, string body)
    {
        Require(ready && index >= 0 && index < options.Count);
        ControlTarget item = options[index];
        string before = fingerprint;
        foreach (KeyValuePair<ControlTarget,string> field in written) field.Key.VerifyWritten(field.Value);
        Observe();
        Require(before == fingerprint && index < options.Count && item.Label == options[index].Label);
        ready = false;
        bool click = item.Kind == "click" || item.Kind == "tab";
        Require(click ? body.Length == 0 : body.Length > 0 && body.Length <= 240 &&
            !Regex.IsMatch(body, ControlTarget.Sensitive+@"|[\u0000-\u001f]", Options));
        used[item.Label] = true;
        item.Perform(item.Kind, click ? item.Label : body);
        if (!click)
        {
            written.Add(item, body);
            return Observe();
        }
        for (int i=0; i<8; i++)
        {
            Thread.Sleep(125);
            string after = Observe();
            if (before != fingerprint) return after;
        }
        ready = false;
        return "UNCHANGED";
    }
}

// A dedicated blank Notepad only. No tab switching, edit of existing files,
// clipboard access, synthetic keyboard input or Save commands.
internal sealed class BlankDraft
{
    private readonly AutomationElement editor;
    private readonly int pid;
    private readonly long birth;
    private bool used;

    internal BlankDraft(AutomationElement target, Process owner)
    {
        pid = owner.Id;
        birth = owner.StartTime.ToUniversalTime().Ticks;
        editor = target;
        if (Read() != "") throw new InvalidOperationException();
    }

    public static BlankDraft Start()
    {
        ProcessStartInfo command = new ProcessStartInfo(Path.Combine(Environment.SystemDirectory,"notepad.exe"));
        command.UseShellExecute = false;
        command.WorkingDirectory = Environment.SystemDirectory;
        using(Process proc = Process.Start(command))
        {
            proc.WaitForInputIdle(6000);
            for (int i=0; i<28 && !proc.HasExited; i++)
            {
                proc.Refresh();
                if (proc.MainWindowHandle != IntPtr.Zero)
                {
                    AutomationElement host = AutomationElement.FromHandle(proc.MainWindowHandle);
                    if (host.Current.ProcessId != proc.Id || host.Current.ClassName != "Notepad" ||
                        !Regex.IsMatch(host.Current.Name,@"^(未命名|无标题|新建文本文档|Untitled|New Tab|未命名文档|無標題)(\s*[-–—]\s*.+)?$",RegexOptions.IgnoreCase))
                        throw new InvalidOperationException();
                    AutomationElementCollection documents = host.FindAll(TreeScope.Descendants,
                        new OrCondition(new PropertyCondition(AutomationElement.ControlTypeProperty,ControlType.Edit),
                        new PropertyCondition(AutomationElement.ControlTypeProperty,ControlType.Document)));
                    AutomationElement target = null;
                    foreach (AutomationElement el in documents)
                    {
                        if (el.Current.IsOffscreen || !el.Current.IsEnabled) continue;
                        if (target != null) throw new InvalidOperationException();
                        target = el;
                    }
                    if (target != null) return new BlankDraft(target,proc);
                }
                Thread.Sleep(125);
            }
        }
        throw new InvalidOperationException();
    }

    private string Read()
    {
        using (Process proc = Process.GetProcessById(pid))
            if (proc.StartTime.ToUniversalTime().Ticks != birth) throw new InvalidOperationException();
        AutomationElement.AutomationElementInformation c = editor.Current;
        if (c.ProcessId != pid || c.IsPassword || c.IsOffscreen || !c.IsEnabled ||
            (c.ControlType != ControlType.Edit && c.ControlType != ControlType.Document))
            throw new InvalidOperationException();
        object pattern;
        if (editor.TryGetCurrentPattern(ValuePattern.Pattern,out pattern))
        {
            ValuePattern.ValuePatternInformation v = ((ValuePattern)pattern).Current;
            if (v.IsReadOnly) throw new InvalidOperationException();
            return v.Value.Replace("\r\n","\n");
        }
        TextPattern text = (TextPattern)editor.GetCurrentPattern(TextPattern.Pattern);
        return text.DocumentRange.GetText(2400).Replace("\r\n","\n").TrimEnd('\r');
    }

    // Legacy Notepad exposes only TextPattern on some Win7 builds. In that
    // case bind to its own native Edit handle and verify through UIA again.
    [DllImport("user32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
    private static extern IntPtr SendMessageTimeout(IntPtr hwnd, uint message, IntPtr wparam, string value,
        uint flags, uint timeout, out IntPtr result);
    [DllImport("user32.dll")]
    private static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint processId);

    public void Write(string body)
    {
        if (used || body.Length == 0 || body.Length > 1800 || Read() != "") throw new InvalidOperationException("draft not blank");
        used = true;
        string value = body.Replace("\r\n","\n").Replace("\n","\r\n");
        object pattern;
        if (editor.TryGetCurrentPattern(ValuePattern.Pattern,out pattern)) ((ValuePattern)pattern).SetValue(value);
        else
        {
            IntPtr hwnd = new IntPtr(editor.Current.NativeWindowHandle);
            uint id;
            IntPtr result;
            // EM_REPLACESEL keeps the edit undoable and marks the unsaved
            // document modified. WM_SETTEXT would reset the modified flag.
            if (hwnd == IntPtr.Zero || !Regex.IsMatch(editor.Current.ClassName, "^(Edit|RichEditD2DPT)$", RegexOptions.IgnoreCase) ||
                GetWindowThreadProcessId(hwnd, out id) == 0 || id != pid || Read()!="" ||
                SendMessageTimeout(hwnd,0x00C2,new IntPtr(1),value,2,2000,out result)==IntPtr.Zero)
                throw new InvalidOperationException("legacy editor unavailable");
        }
        // Some UIA text providers publish notifications after the window
        // message returns. Poll the readback only, never repeat the write.
        for (int i=0; i<10; i++)
        {
            if (Read() == body) return;
            Thread.Sleep(50);
        }
        throw new InvalidOperationException("draft readback mismatch");
    }
}

internal static class Desktop
{
    [StructLayout(LayoutKind.Sequential)]
    private struct Point { public int X, Y; }
    [DllImport("user32.dll")]
    private static extern bool GetPhysicalCursorPos(out Point p);

    public static string Encode(string value)
    {
        return Convert.ToBase64String(Encoding.UTF8.GetBytes(value));
    }

    private static string Decode(string value)
    {
        if (value == null || value.Length > 16384) throw new InvalidDataException();
        return new UTF8Encoding(false, true).GetString(Convert.FromBase64String(value));
    }

    private static void Output(string value)
    {
        Console.WriteLine(value);
        Console.Out.Flush();
    }

    private static void Pick()
    {
        try
        {
            Output("COUNTDOWN");
            Thread.Sleep(5000);
            Point pos;
            if (!GetPhysicalCursorPos(out pos)) throw new InvalidOperationException();
            AutomationElement item = AutomationElement.FromPoint(new System.Windows.Point(pos.X, pos.Y));
            ControlTarget target = new ControlTarget(item);
            if (target.Kind == "tab") throw new InvalidOperationException();
            Output(target.Description());
            string line = Console.ReadLine();
            if (line == null) return;
            string[] command = line.Split('|');
            if (command.Length != 2) throw new InvalidDataException();
            target.Perform(command[0], Decode(command[1]));
            Output("OK");
        }
        catch (Exception) { Output("REJECTED"); }
    }

    internal static void Operate(WindowTarget window)
    {
        string status = window.Observe();
        if (status == "READY") throw new InvalidOperationException();
        Output(status);
        for (int step=0;step<6;step++)
        {
            string line = Console.ReadLine();
            if (line == null) return;
            string[] command = line.Split('|');
            if (command.Length != 2) throw new InvalidDataException();
            string result = window.Perform(Int32.Parse(command[0]), Decode(command[1]));
            Output(result);
            if (result == "UNCHANGED") break;
        }
    }

    private static void Session(string mode)
    {
        try
        {
            if (mode == "notepad")
            {
                BlankDraft draft = BlankDraft.Start();
                Output("READY|write:"+Encode("空白记事本"));
                string entry = Console.ReadLine();
                if (entry == null || !entry.StartsWith("0|")) return;
                draft.Write(Decode(entry.Substring(2)));
                Output("READY");
                return;
            }
            Output("COUNTDOWN");
            Thread.Sleep(5000);
            Point pos;
            if (!GetPhysicalCursorPos(out pos)) throw new InvalidOperationException();
            WindowTarget window = new WindowTarget(AutomationElement.FromPoint(new System.Windows.Point(pos.X,pos.Y)));
            if (!window.Confirm()) { Output("CANCELLED"); return; }
            Operate(window);
        }
        catch (Exception) { Output("REJECTED"); }
    }

    [STAThread]
    private static int Main(string[] args)
    {
        try
        {
            // Load the real UIA assemblies without looking up a desktop control.
            if (args.Length == 1 && args[0] == "check")
                return AutomationElement.NameProperty != null && ControlType.Edit != null ? 0 : 1;
            if (args.Length != 1 || (args[0] != "pick" && args[0] != "window" && args[0] != "notepad")) return 2;
            Thread worker = new Thread(new ThreadStart(delegate {
                if (args[0] == "pick") Pick();
                else Session(args[0]);
            }));
            worker.SetApartmentState(ApartmentState.MTA);
            worker.IsBackground = true;
            worker.Start();
            return worker.Join(args[0] == "pick" ? 132000 : 182000) ? 0 : 3;
        }
        catch (Exception) { return 1; }
    }
}
