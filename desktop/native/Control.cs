// Windows 7 / .NET Framework 3.5+. No keyboard hook, input simulation or
// desktop-wide enumeration. Each process binds one confirmed window. Only
// an explicit initial DESKTOP grant enables the separate local monitor view.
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
    private readonly string namedKind;
    private readonly string initialChoice, choice;
    private readonly double scrollFrom;
    private readonly Stopwatch age = Stopwatch.StartNew();
    private bool used;
    public readonly string Kind;

    internal const string Sensitive = @"密码|密钥|口令|凭据|支付|转账|登录|验证[码身份]|安全中心|令牌|卡号|验证码|信用卡|命令行|终端|passw|passwd|pin\b|secret|api.?key|token|credential|sign.?in|log.?in|security|payment|authenticat|terminal|one.time|credit.?card|otp\b";
    internal const string DeniedApp = @"^(cmd|powershell(_ise)?|pwsh|conhost|windowsterminal|explorer|taskmgr|regedit|runas|consent|mmc|control|rundll32|credentialuibroker|mstsc|mshta|wscript|cscript|iexplore|firefox|msedge|chrome|brave|opera|vivaldi|zcode.*|codex|chatgpt|winlogon|logonui|systemsettings|securityhealth.*|msmpeng|msascui.*|keepass.*|1password.*|bitwarden.*|lastpass.*)$";
    // Additional controls must be named by the user, and still have to
    // represent display/navigation operations, never commits or settings.
    private const string ViewButton = @"^(?:生成预览|显示.{1,20}|查看.{1,20}|预览.{1,20}|检索|查询|重新筛选|清除筛选|首[页张]|[尾末]页|前一项|后一项|上一项|下一项|重新计算|计算|统计|汇总|排序|按.{1,12}排序|刷新|重绘|查找全部|筛选结果|全选文本|first page|last page|view .{1,30}|show .{1,30}|calculate|sort|refresh|find all)$";
    private const string ViewSetting = @"^(?:显示.{1,20}|隐藏.{1,20}|匹配.{1,20}|突出.{1,20}|自动折行|按.{1,12}排序|[升降]序排列|仅看.{1,20}|show .{1,30}|hide .{1,30}|match .{1,30})$";
    private const string Checks = @"^(区分大小写|匹配大小写|全字匹配|全词匹配|整词匹配|自动换行|显示行号|显示网格线|突出显示|match case|case sensitive|whole words( only)?|match whole word( only)?|word wrap|show line numbers|show gridlines|highlight all)$";
    private const string Radios = @"^(向上|向下|升序|降序|横向|纵向|up|down|ascending|descending|portrait|landscape)$";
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

    public ControlTarget(AutomationElement item) : this(item,null) {}
    public ControlTarget(AutomationElement item, string requested)
    {
        namedKind=requested;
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
        if (requested=="scrollTop" || requested=="scrollBottom")
        {
            Require(c.ControlType==ControlType.List || c.ControlType==ControlType.Tree || c.ControlType==ControlType.Pane);
            ScrollPattern scroll=(ScrollPattern)item.GetCurrentPattern(ScrollPattern.Pattern);
            scrollFrom=scroll.Current.VerticalScrollPercent;
            Require(scroll.Current.VerticallyScrollable && scrollFrom>=0 && scrollFrom<=100 &&
                (requested=="scrollTop" ? scrollFrom>0.5 : scrollFrom<99.5));
            Kind=requested;
        }
        else if (c.ControlType==ControlType.ComboBox && requested!=null && requested.StartsWith("combo:",StringComparison.Ordinal))
        {
            choice=requested.Substring(6);
            initialChoice=Selected(item);
            Require(choice.Length>0 && choice.Length<=36 && initialChoice!=choice);
            Require(item.GetCurrentPattern(ExpandCollapsePattern.Pattern) is ExpandCollapsePattern);
            Kind="combo";
        }
        else if (c.ControlType == ControlType.Edit)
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
        else if (c.ControlType == ControlType.CheckBox)
        {
            Require(Regex.IsMatch(name, Checks, Options) ||
                ((requested=="check" || requested=="uncheck") && Regex.IsMatch(name, ViewSetting, Options)));
            ToggleState state = ((TogglePattern)item.GetCurrentPattern(TogglePattern.Pattern)).Current.ToggleState;
            Require(state != ToggleState.Indeterminate);
            Kind = state == ToggleState.On ? "uncheck" : "check";
        }
        else if (c.ControlType == ControlType.TreeItem && (requested=="openNode" || requested=="closeNode"))
        {
            ExpandCollapsePattern tree = (ExpandCollapsePattern)item.GetCurrentPattern(ExpandCollapsePattern.Pattern);
            ExpandCollapseState expected = requested=="openNode" ? ExpandCollapseState.Collapsed : ExpandCollapseState.Expanded;
            Require(tree.Current.ExpandCollapseState==expected);
            Kind=requested;
        }
        else if (c.ControlType == ControlType.ListItem && requested=="item")
        {
            SelectionItemPattern entry=(SelectionItemPattern)item.GetCurrentPattern(SelectionItemPattern.Pattern);
            Require(!entry.Current.IsSelected);
            Kind="item";
        }
        else if (c.ControlType == ControlType.TabItem || c.ControlType == ControlType.RadioButton)
        {
            Require((c.ControlType==ControlType.TabItem && requested=="tab") ||
                (c.ControlType==ControlType.RadioButton && requested=="select" && Regex.IsMatch(name,ViewSetting,Options)) ||
                Regex.IsMatch(name, c.ControlType == ControlType.TabItem ? Tabs : Radios, Options));
            SelectionItemPattern tab = (SelectionItemPattern)item.GetCurrentPattern(SelectionItemPattern.Pattern);
            Require(!tab.Current.IsSelected);
            Kind = c.ControlType == ControlType.TabItem ? "tab" : "select";
        }
        else
        {
            Require(c.ControlType == ControlType.Button && (Regex.IsMatch(name, Buttons, Options) ||
                (requested=="click" && Regex.IsMatch(name, ViewButton, Options))));
            Require(item.GetCurrentPattern(InvokePattern.Pattern) is InvokePattern);
            Kind = "click";
        }
    }

    // Only inspect the requested combo box; no choice list leaves the helper.
    private static string Selected(AutomationElement item)
    {
        SelectionPattern pattern=(SelectionPattern)item.GetCurrentPattern(SelectionPattern.Pattern);
        AutomationElement[] current=pattern.Current.GetSelection();
        Require(current.Length<=1);
        return current.Length==0 ? "" : current[0].Current.Name;
    }
    private void Choose()
    {
        ExpandCollapsePattern list=(ExpandCollapsePattern)element.GetCurrentPattern(ExpandCollapsePattern.Pattern);
        bool restore=list.Current.ExpandCollapseState==ExpandCollapseState.Collapsed;
        try {
            if(restore)list.Expand();
            Condition match=new AndCondition(
                new PropertyCondition(AutomationElement.ControlTypeProperty,ControlType.ListItem),
                new PropertyCondition(AutomationElement.NameProperty,choice));
            AutomationElementCollection items=null;
            for(int i=0;i<12;i++){
                items=element.FindAll(TreeScope.Descendants,match);
                if(items.Count>0)break;
                Thread.Sleep(40);
            }
            Require(items!=null && items.Count==1 && items[0].Current.ProcessId==process &&
                items[0].Current.IsEnabled && !items[0].Current.IsPassword &&
                Selected(element)==initialChoice);
            ((SelectionItemPattern)items[0].GetCurrentPattern(SelectionItemPattern.Pattern)).Select();
            for(int i=0;i<12 && Selected(element)!=choice;i++)Thread.Sleep(40);
            Require(Selected(element)==choice);
        }
        finally {
            if(restore && list.Current.ExpandCollapseState==ExpandCollapseState.Expanded)list.Collapse();
        }
        Require(Selected(element)==choice);
    }

    internal string Label { get { return Kind=="combo" ? name+" → "+choice : name; } }
    internal string OptionKey { get { return Kind=="scrollTop" || Kind=="scrollBottom" ? Kind+":"+name : name; } }
    internal bool Empty { get { return String.IsNullOrEmpty(previous); } }
    internal int Host { get { return window; } }
    internal System.Windows.Rect Bounds { get { return element.Current.BoundingRectangle; } }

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
        ControlTarget current = new ControlTarget(element,namedKind);
        Require(current.Kind == Kind && current.process == process && current.started == started &&
            current.window == window && current.windowTitle == windowTitle && current.name == name &&
            current.identifier == identifier && current.framework == framework && current.app == app &&
            current.previous == previous && current.initialChoice==initialChoice && current.runtime.Length == runtime.Length);
        for (int i = 0; i < runtime.Length; i++) Require(runtime[i] == current.runtime[i]);
        if (kind == "fill")
        {
            Require(!String.IsNullOrEmpty(body) && body.Length <= 2000);
            ValuePattern field = (ValuePattern)element.GetCurrentPattern(ValuePattern.Pattern);
            Require(!element.Current.IsPassword && !field.Current.IsReadOnly && field.Current.Value == previous);
            field.SetValue(body.Replace("\r\n", "\n").Replace("\n", "\r\n"));
            Require(!element.Current.IsPassword && field.Current.Value.Replace("\r\n", "\n") == body);
        }
        else if (kind=="combo") { Require(body==Label); Choose(); }
        else if (kind=="scrollTop" || kind=="scrollBottom")
        {
            Require(body==name && current.scrollFrom==scrollFrom);
            ScrollPattern scroll=(ScrollPattern)element.GetCurrentPattern(ScrollPattern.Pattern);
            double to=kind=="scrollTop"?0:100;
            scroll.SetScrollPercent(ScrollPattern.NoScroll,to);
            for(int i=0;i<10;i++) {
                if (Math.Abs(scroll.Current.VerticalScrollPercent-to)<=0.5) return;
                Thread.Sleep(50);
            }
            throw new InvalidOperationException();
        }
        else if (kind == "check" || kind == "uncheck")
        {
            Require(body == name);
            TogglePattern check = (TogglePattern)element.GetCurrentPattern(TogglePattern.Pattern);
            ToggleState expected = kind == "check" ? ToggleState.On : ToggleState.Off;
            Require(check.Current.ToggleState == (kind == "check" ? ToggleState.Off : ToggleState.On));
            check.Toggle();
            for (int i=0; i<10 && check.Current.ToggleState != expected; i++) Thread.Sleep(40);
            Require(check.Current.ToggleState == expected);
        }
        else if (kind=="openNode" || kind=="closeNode")
        {
            Require(body==name);
            ExpandCollapsePattern tree=(ExpandCollapsePattern)element.GetCurrentPattern(ExpandCollapsePattern.Pattern);
            ExpandCollapseState after = kind=="openNode" ? ExpandCollapseState.Expanded : ExpandCollapseState.Collapsed;
            if(kind=="openNode")tree.Expand();else tree.Collapse();
            for(int i=0;i<10 && tree.Current.ExpandCollapseState!=after;i++)Thread.Sleep(40);
            Require(tree.Current.ExpandCollapseState==after);
        }
        else if (kind == "tab" || kind == "select" || kind=="item")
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

// The operator receives standardized labels only. The optional image
// stream is bound to the same HWND and stays on this machine.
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
    private readonly Dictionary<string,string> expected = new Dictionary<string,string>();
    internal void ExpectField(string label,string literal)
    {
        Require(expected.Count<12 && !ready && !expected.ContainsKey(label) &&
            label.Length>0 && label.Length<=80 && literal.Length>0 && literal.Length<=240 &&
            !Regex.IsMatch(label+" "+literal,ControlTarget.Sensitive+@"|[\x00-\x1f]",Options));
        expected.Add(label,literal);
    }
    private readonly Dictionary<string,bool> named=new Dictionary<string,bool>(StringComparer.OrdinalIgnoreCase);
    private readonly StringBuilder visibleText=new StringBuilder();
    internal bool ReadText;
    private string matchLabel;
    internal void MatchLabel(string prefix)
    {
        Require(!ready && !ReadText && matchLabel==null && prefix.Length>=2 && prefix.Length<=48 &&
            !Regex.IsMatch(prefix,Protected+"|"+ControlTarget.Sensitive+@"|[\x00-\x1f]",Options));
        matchLabel=prefix;
    }
    internal Galama.DisplayPreview Display;
    internal void ClearTargets() { named.Clear(); }
    internal void AllowTarget(string kind, string label)
    {
        Require((kind=="click" || kind=="check" || kind=="uncheck" || kind=="select" || kind=="fill" || kind=="combo" ||
            kind=="tab" || kind=="item" || kind=="openNode" || kind=="closeNode" || kind=="scrollTop" || kind=="scrollBottom") &&
            label.Length>0 && label.Length<=80 && named.Count<12 &&
            !Regex.IsMatch(label,Protected+"|"+ControlTarget.Sensitive+@"|删除|卸载|运行|执行|清空|清除全部|提交|授权|许可|付款|安装|同步|保存|购买|允许|设置默认|启动|\b(run|delete|save|submit|sync|install|remove|reset|allow)\b|[\x00-\x1f]",Options));
        named[kind+":"+label]=true;
    }
    private bool ready;
    private int scanned;
    private string fingerprint;
    private readonly StringBuilder state = new StringBuilder();
    private volatile ControlTarget lastAction;

    internal System.Windows.Rect PointerBounds()
    {
        ControlTarget item = lastAction;
        return item == null ? System.Windows.Rect.Empty : item.Bounds;
    }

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

    [DllImport("user32.dll", CharSet=CharSet.Unicode)]
    private static extern IntPtr FindWindowEx(IntPtr parent, IntPtr after, string cls, string name);
    [DllImport("user32.dll")]
    private static extern bool IsWindowVisible(IntPtr hwnd);
    [DllImport("user32.dll")]
    private static extern bool IsIconic(IntPtr hwnd);

    // Ask Windows for the exact title supplied by the local user. Do not
    // enumerate window titles, switch focus or inspect another app's controls.
    public static WindowTarget ByTitle(string name)
    {
        Require(!String.IsNullOrEmpty(name) && name.Length <= 150);
        IntPtr hwnd = FindWindowEx(IntPtr.Zero, IntPtr.Zero, null, name);
        Require(hwnd != IntPtr.Zero && IsWindowVisible(hwnd) && !IsIconic(hwnd));
        Require(FindWindowEx(IntPtr.Zero, hwnd, null, name) == IntPtr.Zero);
        WindowTarget match = new WindowTarget(AutomationElement.FromHandle(hwnd));
        Require(match.handle == hwnd.ToInt32() && match.title == name);
        return match;
    }

    public string Description()
    {
        Verify();
        return "CONFIRM|" + Desktop.Encode(app) + "|" + Desktop.Encode(title) + "|" + pid + ":" + birth + ":" + handle;
    }

    public IntPtr PreviewHandle()
    {
        Verify();
        return new IntPtr(handle);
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
                // By default only compare a local fingerprint. A separate
                // opt-in includes visible static labels, never edit values.
                state.Append(c.Name.GetHashCode()).Append(';');
                if (matchLabel!=null && c.Name.Trim().StartsWith(matchLabel,StringComparison.Ordinal))
                {
                    // The first duplicate cancels the entire operation. Do not
                    // return other labels, edits, or a partially matched line.
                    Require(visibleText.Length==0 && c.Name.Length<=160 &&
                        !Regex.IsMatch(c.Name,Protected+"|"+ControlTarget.Sensitive+@"|[\x00-\x1f]",Options));
                    visibleText.Append(c.Name.Trim());
                }
                else if (ReadText && c.Name.Trim().Length>0 && c.Name.Length<=420 &&
                    visibleText.Length+c.Name.Length<1800 &&
                    !Regex.IsMatch(c.Name,Protected+"|"+ControlTarget.Sensitive,Options))
                    visibleText.AppendLine(c.Name.Trim());
                continue;
            }
            if (c.ControlType == ControlType.TabItem || c.ControlType==ControlType.TreeItem) Inspect(el, depth+1);
            if(c.ControlType==ControlType.List || c.ControlType==ControlType.Pane || c.ControlType==ControlType.Tree)
            {
                foreach (string direction in new string[]{"scrollTop","scrollBottom"})
                {
                    if(!named.ContainsKey(direction+":"+c.Name)) continue;
                    Require(!Regex.IsMatch(c.Name+" "+c.AutomationId, Protected+"|"+ControlTarget.Sensitive, Options));
                    ControlTarget region;
                    try { region=new ControlTarget(el,direction); }
                    catch(InvalidOperationException) { continue; }
                    Require(region.Host==handle && options.Count<24);
                    state.Append(region.Kind).Append(region.Label).Append(';');
                    options.Add(region);
                }
            }
            string grant=null;
            if(c.ControlType==ControlType.Button && named.ContainsKey("click:"+c.Name))grant="click";
            if(c.ControlType==ControlType.RadioButton && named.ContainsKey("select:"+c.Name))grant="select";
            if(c.ControlType==ControlType.CheckBox)
            {
                if(named.ContainsKey("check:"+c.Name))grant="check";
                else if(named.ContainsKey("uncheck:"+c.Name))grant="uncheck";
            }
            if(c.ControlType==ControlType.Edit && (named.ContainsKey("fill:"+c.Name)||expected.ContainsKey(c.Name)))grant="fill";
            if(c.ControlType==ControlType.ComboBox) {
                string key="combo:"+c.Name+" → ";
                foreach(string k in named.Keys) {
                    if(!k.StartsWith(key,StringComparison.Ordinal))continue;
                    Require(grant==null);
                    grant="combo:"+k.Substring(key.Length);
                    state.Append(c.Name).Append(':').Append(k).Append(';');
                }
                if(grant==null)continue;
            }
            if(c.ControlType==ControlType.TabItem && named.ContainsKey("tab:"+c.Name))grant="tab";
            if(c.ControlType==ControlType.ListItem || c.ControlType==ControlType.TreeItem)
            {
                if(c.ControlType==ControlType.ListItem && named.ContainsKey("item:"+c.Name))grant="item";
                if(c.ControlType==ControlType.TreeItem)
                {
                    object pattern;
                    if(!el.TryGetCurrentPattern(ExpandCollapsePattern.Pattern,out pattern))continue;
                    string action=((ExpandCollapsePattern)pattern).Current.ExpandCollapseState==ExpandCollapseState.Collapsed?"openNode":"closeNode";
                    if(named.ContainsKey(action+":"+c.Name))grant=action;
                }
                if(grant==null)continue;
            }
            if (c.ControlType != ControlType.Edit && c.ControlType != ControlType.Button &&
                c.ControlType != ControlType.TabItem && c.ControlType != ControlType.RadioButton &&
                c.ControlType != ControlType.CheckBox && grant==null)
            {
                Inspect(el, depth+1);
                continue;
            }
            Require(!Regex.IsMatch(c.Name+" "+c.AutomationId, Protected+"|"+ControlTarget.Sensitive, Options));
            if(ReadText && (grant=="item" || grant=="tab") && visibleText.Length<1700)
            {
                object selection;
                if(el.TryGetCurrentPattern(SelectionItemPattern.Pattern,out selection) &&
                    ((SelectionItemPattern)selection).Current.IsSelected)
                    visibleText.Append(grant=="item"?"已选中列表项 ":"当前标签页 ").AppendLine(c.Name);
            }
            if (c.ControlType == ControlType.Edit && grant!="fill" && !Regex.IsMatch(c.Name, Fields, Options)) continue;
            ControlTarget candidate;
            try { candidate = new ControlTarget(el,grant); }
            catch (InvalidOperationException) { continue; }
            // Rebind previously verified fields only in the confirmed
            // window. Compare locally without returning their contents.
            if (candidate.Kind=="fill" && expected.ContainsKey(candidate.Label))
            {
                Require(candidate.Host==handle && !used.ContainsKey(candidate.Label));
                string wanted=expected[candidate.Label];
                candidate.VerifyWritten(wanted);
                written.Add(candidate,wanted);
                used.Add(candidate.Label,true);
            }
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
        visibleText.Length = 0;
        Inspect(root,0);
        if(expected.Count>0)
        {
            Require(written.Count==expected.Count);
            expected.Clear();
        }
        fingerprint = state.ToString();
        // Do not offer indistinguishable fields or duplicate buttons.
        Dictionary<string,int> counts = new Dictionary<string,int>();
        foreach (ControlTarget option in options)
        {
            string key = option.OptionKey;
            counts[key] = counts.ContainsKey(key) ? counts[key]+1 : 1;
        }
        options.RemoveAll(delegate(ControlTarget item) { return counts[item.OptionKey] != 1; });
        StringBuilder line = new StringBuilder("READY");
        foreach (ControlTarget option in options)
            line.Append('|').Append(option.Kind).Append(':').Append(Desktop.Encode(option.Label));
        if ((ReadText || matchLabel!=null) && visibleText.Length>0) line.Append("|text:").Append(Desktop.Encode(visibleText.ToString()));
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
        Require(before == fingerprint && index < options.Count && item.Kind == options[index].Kind && item.Label == options[index].Label);
        ready = false;
        bool click = item.Kind != "fill";
        Require(click ? body.Length == 0 : body.Length > 0 && body.Length <= 240 &&
            !Regex.IsMatch(body, ControlTarget.Sensitive+@"|[\u0000-\u001f]", Options));
        if (item.Kind=="click" || item.Kind=="fill") used[item.Label] = true;
        item.Perform(item.Kind, click ? item.Label : body);
        lastAction = item;
        if (!click)
        {
            written.Add(item, body);
            return Observe();
        }
        // Asynchronous previews can finish after the first second. Re-read
        // only, never invoke the control a second time.
        for (int i=0; i<16; i++)
        {
            Thread.Sleep(i<8 ? 125 : 375);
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
    private readonly IntPtr initialWindow;
    private readonly int pid;
    private readonly long birth;
    private bool used;
    private volatile bool written;

    internal System.Windows.Rect PointerBounds()
    {
        return written ? editor.Current.BoundingRectangle : System.Windows.Rect.Empty;
    }

    internal BlankDraft(AutomationElement target, Process owner)
    {
        pid = owner.Id;
        initialWindow = owner.MainWindowHandle;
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

    public IntPtr PreviewHandle()
    {
        using (Process proc = Process.GetProcessById(pid))
        {
            if (proc.StartTime.ToUniversalTime().Ticks != birth || initialWindow==IntPtr.Zero ||
                proc.MainWindowHandle!=initialWindow ||
                editor.Current.IsPassword || editor.Current.IsOffscreen || editor.Current.ProcessId != pid)
                return IntPtr.Zero;
            AutomationElement host = AutomationElement.FromHandle(proc.MainWindowHandle);
            if (host.Current.ClassName != "Notepad" || host.Current.ProcessId != pid ||
                !Regex.IsMatch(host.Current.Name,@"^\*?(未命名|无标题|新建文本文档|Untitled|New Tab|未命名文档|無標題)(\s*[-–—]\s*.+)?$",RegexOptions.IgnoreCase))
                return IntPtr.Zero;
            return proc.MainWindowHandle;
        }
    }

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
            if (Read() == body) { written = true; return; }
            Thread.Sleep(50);
        }
        throw new InvalidOperationException("draft readback mismatch");
    }
}

// A pull-driven worker tied to the approved window instance. PrintWindow can
// block inside an application's WM_PRINT handler, so never use the input
// thread for capture. Never fall back to copying pixels from the desktop.
internal sealed class WindowPreview
{
    [StructLayout(LayoutKind.Sequential)]
    private struct Rect { public int Left, Top, Right, Bottom; }

    [DllImport("user32.dll")]
    private static extern bool GetClientRect(IntPtr window, out Rect rect);
    [DllImport("user32.dll")]
    private static extern bool IsWindowVisible(IntPtr hwnd);
    [DllImport("user32.dll")]
    private static extern bool PrintWindow(IntPtr window, IntPtr dc, uint flags);
    [DllImport("user32.dll")]
    private static extern bool IsIconic(IntPtr window);
    [StructLayout(LayoutKind.Sequential)]
    private struct Point { public int X,Y; }
    [DllImport("user32.dll")]
    private static extern bool ClientToScreen(IntPtr hwnd, ref Point origin);

    public delegate IntPtr BoundWindow();
    public delegate System.Windows.Rect BoundControl();
    private readonly BoundWindow source;
    private readonly BoundControl control;
    private readonly AutoResetEvent request = new AutoResetEvent(false);
    private bool started;
    private volatile bool incremental;
    private int[] previous, sample;
    private int previousWidth, previousHeight;
    private string previousPointer;

    private readonly Galama.DisplayPreview display;
    public WindowPreview(BoundWindow bound, BoundControl lastControl) : this(bound,lastControl,null) {}
    public WindowPreview(BoundWindow bound, BoundControl lastControl, Galama.DisplayPreview monitor)
    {
        display=monitor;
        source = bound;
        control = lastControl;
    }

    // Use the physical client area before DPI conversion, not JPEG pixels.
    // Only a normalized point travels with the frame. The app, capture and
    // system mouse are never modified to display a pointer.
    internal static string Marker(System.Windows.Rect bounds, int left, int top, int width, int height)
    {
        if (bounds.IsEmpty || bounds.Width<=0 || bounds.Height<=0) return "";
        double x=(bounds.Left-left+Math.Min(bounds.Width*0.65,180))/width;
        double y=(bounds.Top-top+Math.Min(bounds.Height*0.75,22))/height;
        if (!(x>=0 && x<=1 && y>=0 && y<=1)) return "";
        return String.Format(System.Globalization.CultureInfo.InvariantCulture,"{0:F5},{1:F5}",x,y);
    }

    private string Pointer(IntPtr hwnd, Rect client)
    {
        try
        {
            System.Windows.Rect bounds = control();
            Point origin = new Point();
            if (!ClientToScreen(hwnd,ref origin)) return "";
            return Marker(bounds,origin.X,origin.Y,client.Right,client.Bottom);
        }
        catch (ElementNotAvailableException) { return ""; }
        catch (InvalidOperationException) { return ""; }
        catch (COMException) { return ""; }
    }

    // The frontend has at most one frame in flight. A hidden page makes no
    // requests. An idle worker sleeps and terminates with the helper.
    public string Command()
    {
        string line;
        while ((line = Console.ReadLine()) == "FRAME" || line == "FRAME-NEXT")
        {
            incremental = line == "FRAME-NEXT";
            if (!started)
            {
                Thread video = new Thread(new ThreadStart(Serve));
                video.IsBackground = true;
                video.SetApartmentState(ApartmentState.MTA);
                video.Start();
                started = true;
            }
            request.Set();
        }
        return line;
    }

    private void Serve()
    {
        for (;;)
        {
            // Drop the comparison buffers after the viewer goes away.
            if (!request.WaitOne(previous == null ? Timeout.Infinite : 1200, false))
            {
                previous = sample = null;
                continue;
            }
            string result;
            try { result = Capture(); }
            catch (Exception) { result = ""; }
            if (result.Length == 0) previous = sample = null;
            try { Desktop.Output("FRAME|" + result); }
            catch (Exception) { return; }
        }
    }

    // Compare the exact scaled pixels before the lossy JPEG encoder. Both
    // bitmaps are 24 bpp, with scanlines padded to a whole number of words.
    private string EncodeFrame(System.Drawing.Bitmap image, string pointer)
    {
        int w = image.Width, h = image.Height;
        var data = image.LockBits(new System.Drawing.Rectangle(0,0,w,h),
            System.Drawing.Imaging.ImageLockMode.ReadOnly, image.PixelFormat);
        try
        {
            int words = data.Stride / 4 * h;
            if (sample == null || sample.Length != words) sample = new int[words];
            Marshal.Copy(data.Scan0, sample, 0, words);
        }
        finally { image.UnlockBits(data); }
        if (incremental && previous != null && w == previousWidth && h == previousHeight &&
            previousPointer == pointer && sample.Length == previous.Length)
        {
            int i = 0;
            while (i < sample.Length && sample[i] == previous[i]) i++;
            if (i == sample.Length) return "SAME";
        }
        using (var jpeg = new MemoryStream())
        {
            image.Save(jpeg, System.Drawing.Imaging.ImageFormat.Jpeg);
            if (jpeg.Length > 750000) return "";
            int[] old = previous;
            previous = sample;
            sample = old;
            previousWidth = w;
            previousHeight = h;
            previousPointer = pointer;
            return pointer + "|" + Convert.ToBase64String(jpeg.GetBuffer(), 0, (int)jpeg.Length);
        }
    }

    private string Capture()
    {
        IntPtr hwnd = source();
        Rect box;
        if (hwnd == IntPtr.Zero || !IsWindowVisible(hwnd) || IsIconic(hwnd) || !GetClientRect(hwnd, out box)) return "";
        if(display!=null)
            return display.Capture(hwnd,source,control,delegate(System.Drawing.Bitmap image,string pointer) {
                return Scale(image,pointer,image.Width,image.Height,1600,1000);
            });
        int width = box.Right, height = box.Bottom;
        if (width < 12 || height < 12 || (long)width * height > 16000000) return "";
        // WM_PRINT runs at the target application's DPI. A legacy window
        // can paint fewer pixels than the physical client rect reported to
        // UI Automation. Clip only untouched padding, never real black pixels.
        var marker=System.Drawing.Color.FromArgb(18,172,221);
        using (var original = new System.Drawing.Bitmap(width, height, System.Drawing.Imaging.PixelFormat.Format24bppRgb))
        {
            using (var g = System.Drawing.Graphics.FromImage(original))
            {
                g.Clear(marker);
                IntPtr dc = g.GetHdc();
                try { if (!PrintWindow(hwnd, dc, 1)) return ""; } // PW_CLIENTONLY
                finally { g.ReleaseHdc(dc); }
            }
            if (source() != hwnd || !IsWindowVisible(hwnd) || IsIconic(hwnd)) return "";
            int empty=marker.ToArgb();
            while (width>0 && original.GetPixel(width-1,1).ToArgb()==empty &&
                original.GetPixel(width-1,height/5).ToArgb()==empty &&
                original.GetPixel(width-1,height/2).ToArgb()==empty) width--;
            if (width<12) return "";
            while (height>0 && original.GetPixel(1,height-1).ToArgb()==empty &&
                original.GetPixel(width/5,height-1).ToArgb()==empty &&
                original.GetPixel(width/2,height-1).ToArgb()==empty) height--;
            if (height<12) return "";
            // A few composited windows acknowledge WM_PRINT with a blank DC.
            bool changed = false;
            int first = original.GetPixel(0,0).ToArgb();
            for (int x=0; x<width && !changed; x+=Math.Max(1,width/32))
                for (int y=0; y<height && !changed; y+=Math.Max(1,height/32))
                    changed = original.GetPixel(x,y).ToArgb() != first;
            if (!changed) return "";
            return Scale(original,Pointer(hwnd,box),width,height,1152,864);
        }
    }

    private string Scale(System.Drawing.Bitmap original,string pointer,int width,int height,int maxWidth,int maxHeight)
    {
        double scale = Math.Min(1.0, Math.Min((double)maxWidth / width, (double)maxHeight / height));
        if (scale < 1 || original.Width!=width || original.Height!=height)
        {
            int w=Math.Max(1,(int)(width*scale)), h=Math.Max(1,(int)(height*scale));
            using (var resized = new System.Drawing.Bitmap(w,h,original.PixelFormat))
            {
                using(var g=System.Drawing.Graphics.FromImage(resized))
                    g.DrawImage(original,new System.Drawing.Rectangle(0,0,w,h),0,0,width,height,
                        System.Drawing.GraphicsUnit.Pixel);
                return EncodeFrame(resized, pointer);
            }
        }
        return EncodeFrame(original, pointer);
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

    private static readonly object outputLock = new object();
    internal static void Output(string value)
    {
        lock(outputLock)
        {
            Console.WriteLine(value);
            Console.Out.Flush();
        }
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

    private static void SetTargets(WindowTarget window,string request,bool initial)
    {
        string[] grant=request.Split('|');
        if(grant[0]!=(initial?"ALLOW":"OBSERVE") || grant.Length>27)throw new InvalidDataException();
        window.ClearTargets();
        for(int i=1;i<grant.Length;i++)
        {
            if(initial && grant[i]=="TEXT")window.ReadText=true;
            else if(initial && grant[i].StartsWith("MATCH:",StringComparison.Ordinal))window.MatchLabel(Decode(grant[i].Substring(6)));
            else if(initial && grant[i]=="DESKTOP" && window.Display==null)window.Display=new Galama.DisplayPreview();
            else {
                string[] name=grant[i].Split(':');
                if(initial && name.Length==3 && name[0]=="EXPECT")
                {
                    window.ExpectField(Decode(name[1]),Decode(name[2]));
                    continue;
                }
                if(name.Length!=2)throw new InvalidDataException();
                window.AllowTarget(name[0],Decode(name[1]));
            }
        }
    }

    internal static void Operate(WindowTarget window)
    {
        Output(window.Description());
        SetTargets(window,Console.ReadLine()??"",true);
        string status = window.Observe();
        // A confirmed window can still be loading its first controls.
        WindowPreview preview = new WindowPreview(window.PreviewHandle, window.PointerBounds,window.Display);
        Output(status);
        for (int step=0, scans=0;;)
        {
            string line = preview.Command();
            if (line == null) return;
            if (line=="ACTIVATE" && window.Display!=null && ++scans<=48)
            {
                Output(window.Display.Present(window.PreviewHandle()));
                continue;
            }
            if ((line == "OBSERVE" || line.StartsWith("OBSERVE|",StringComparison.Ordinal)) && ++scans <= 48)
            {
                SetTargets(window,line,false);
                Output(window.Observe());
                continue;
            }
            if (++step > 12) throw new InvalidOperationException();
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
                WindowPreview preview = new WindowPreview(draft.PreviewHandle, draft.PointerBounds);
                string entry = preview.Command();
                if (entry == null || !entry.StartsWith("0|")) return;
                draft.Write(Decode(entry.Substring(2)));
                Output("READY");
                // Give the viewer time to see the verified result. Never accept a second write.
                preview.Command();
                return;
            }
            if (mode == "named")
            {
                Operate(WindowTarget.ByTitle(Decode(Console.ReadLine())));
                return;
            }
            Output("COUNTDOWN");
            Thread.Sleep(5000);
            Point pos;
            if (!GetPhysicalCursorPos(out pos)) throw new InvalidOperationException();
            Operate(new WindowTarget(AutomationElement.FromPoint(new System.Windows.Point(pos.X,pos.Y))));
        }
        catch (Exception) { Output("REJECTED"); }
    }

    [STAThread]
    private static int Main(string[] args)
    {
        try
        {
            if (args.Length == 2 && args[0] == "document") return Galama.OfficeText.Read(args[1]);
            // Load the real UIA assemblies without looking up a desktop control.
            if (args.Length == 1 && args[0] == "check")
                return AutomationElement.NameProperty != null && ControlType.Edit != null ? 0 : 1;
            if (args.Length != 1 || (args[0] != "pick" && args[0] != "window" && args[0] != "named" && args[0] != "notepad")) return 2;
            if(args[0]=="window" || args[0]=="named")Galama.DisplayPreview.PhysicalPixels();
            Thread worker = new Thread(new ThreadStart(delegate {
                if (args[0] == "pick") Pick();
                else Session(args[0]);
            }));
            worker.SetApartmentState(ApartmentState.MTA);
            worker.IsBackground = true;
            worker.Start();
            return worker.Join(args[0] == "pick" ? 132000 : 602000) ? 0 : 3;
        }
        catch (Exception) { return 1; }
    }
}
