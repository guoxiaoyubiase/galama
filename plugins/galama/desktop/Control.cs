// Windows 7 / .NET Framework 3.5+. No keyboard hook, input simulation,
// screen capture or window enumeration. Keep one live UIA element in this
// process until the user approves, cancels or the two-minute lease expires.
using System;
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

    private const string Sensitive = @"密码|密钥|口令|凭据|支付|转账|登录|验证[码身份]|安全中心|令牌|卡号|验证码|信用卡|命令行|终端|passw|passwd|pin\b|secret|api.?key|token|credential|sign.?in|log.?in|security|payment|authenticat|terminal|one.time|credit.?card|otp\b";
    private const string DeniedApp = @"^(cmd|powershell(_ise)?|pwsh|conhost|windowsterminal|explorer|taskmgr|regedit|runas|consent|mmc|control|rundll32|credentialuibroker|mstsc|mshta|wscript|cscript|iexplore|firefox|msedge|chrome|brave|opera|vivaldi|zcode.*|codex|chatgpt|winlogon|logonui|systemsettings|securityhealth.*|msmpeng|msascui.*|keepass.*|1password.*|bitwarden.*|lastpass.*)$";
    private const string Buttons = @"^(预览|查找|查找下一个|查找上一个|下一页|上一页|筛选|展开|折叠|放大|缩小|preview|find|find next|find previous|next page|previous page|filter|expand|collapse|zoom in|zoom out)$";
    private static readonly RegexOptions Options = RegexOptions.IgnoreCase | RegexOptions.CultureInvariant;
    private static readonly TreeWalker Walker = TreeWalker.ControlViewWalker;

    private static void Require(bool ok)
    {
        if (!ok) throw new InvalidOperationException();
    }

    private static AutomationElement WindowOf(AutomationElement item, int pid)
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
        else
        {
            Require(c.ControlType == ControlType.Button && Regex.IsMatch(name, Buttons, Options));
            Require(item.GetCurrentPattern(InvokePattern.Pattern) is InvokePattern);
            Kind = "click";
        }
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
        else
        {
            Require(body == name);
            ((InvokePattern)element.GetCurrentPattern(InvokePattern.Pattern)).Invoke();
        }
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

    internal static bool CanOpen(string kind, string value)
    {
        if (String.IsNullOrEmpty(value) || value.Length > 2048 ||
            Regex.IsMatch(value, "[\\x00-\\x1f\"<>|]")) return false;
        if (kind == "web")
        {
            Uri site;
            return value.StartsWith("https://", StringComparison.Ordinal) &&
                value.IndexOf('\\') < 0 && Uri.TryCreate(value, UriKind.Absolute, out site) &&
                site.Scheme == Uri.UriSchemeHttps && site.HostNameType == UriHostNameType.Dns &&
                site.Host.IndexOf('.') > 0 && site.IsDefaultPort && site.UserInfo == "" && !site.IsLoopback;
        }
        if (kind != "document" || !Regex.IsMatch(value, @"^[a-zA-Z]:\\") ||
            !String.Equals(Path.GetFullPath(value), value, StringComparison.OrdinalIgnoreCase)) return false;
        return Regex.IsMatch(value, @"\\documents\\小狐娘-[0-9]{8}T[0-9]{6}Z-[0-9a-f]{8}\.(txt|xlsx|docx)$") &&
            File.Exists(value) && (File.GetAttributes(value) & FileAttributes.ReparsePoint) == 0;
    }

    [STAThread]
    private static int Main(string[] args)
    {
        try
        {
            if (args.Length != 1) return 2;
            if (args[0] == "check") return Diagnostic.Run();
            if (args[0] == "pick")
            {
                Thread worker = new Thread(new ThreadStart(Pick));
                worker.SetApartmentState(ApartmentState.MTA);
                worker.IsBackground = true;
                worker.Start();
                return worker.Join(132000) ? 0 : 3;
            }
            string value = Decode(Console.ReadLine());
            if (!CanOpen(args[0], value)) return 2;
            ProcessStartInfo start = new ProcessStartInfo(value);
            start.UseShellExecute = true;
            start.Verb = "open";
            using (Process app = Process.Start(start)) { }
            Output("OK");
            return 0;
        }
        catch (Exception) { return 1; }
    }
}
