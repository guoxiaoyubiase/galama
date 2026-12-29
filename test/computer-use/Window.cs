// A private WinForms fixture. No mouse, keyboard, system Notepad, live
// desktop selection, document or pre-existing process is touched.
using System;
using System.Drawing;
using System.Runtime.InteropServices;
using System.Text;
using System.Diagnostics;
using System.Threading;
using System.Windows.Automation;
using System.Windows.Forms;

internal sealed class WindowProbe : Form
{
    [DllImport("user32.dll",CharSet=CharSet.Unicode)]
    private static extern IntPtr CreateWindowEx(int extra,string cls,string name,int style,int x,int y,int w,int h,
        IntPtr parent, IntPtr menu, IntPtr instance, IntPtr data);
    [DllImport("user32.dll",CharSet=CharSet.Unicode)]
    private static extern int GetWindowText(IntPtr hwnd,StringBuilder text,int capacity);
    [DllImport("user32.dll")]
    private static extern bool DestroyWindow(IntPtr hwnd);
    [DllImport("user32.dll")]
    private static extern IntPtr SendMessage(IntPtr hwnd,uint message,IntPtr wParam,IntPtr lParam);
    private readonly TextBox title = new TextBox(), body = new TextBox(), stale = new TextBox();
    private readonly Button preview = new Button(), deny = new Button(), noChange = new Button();
    private readonly CheckBox match = new CheckBox(), wrap = new CheckBox(), blocked = new CheckBox();
    private readonly RadioButton up = new RadioButton(), down = new RadioButton();
    private readonly TabControl tabs = new TabControl();
    private readonly Label status = new Label();
    private readonly ListBox choices = new ListBox();
    private readonly TreeView folders = new TreeView();
    private volatile int clicks;
    private bool delayed;
    private readonly System.Windows.Forms.Timer refresh = new System.Windows.Forms.Timer();
    private int code = 1;
    private readonly System.Windows.Forms.Timer limit = new System.Windows.Forms.Timer();
    protected override bool ShowWithoutActivation { get { return true; } }

    private readonly ComboBox period=new ComboBox();
    private readonly TextBox custom=new TextBox();
    private readonly CheckBox hints=new CheckBox();
    private void AdditionalControls()
    {
        ClientSize=new Size(350,640);
        period.AccessibleName="分组";
        period.DropDownStyle=ComboBoxStyle.DropDownList;
        period.Items.Add("按日");
        period.Items.Add("按周");
        period.SelectedIndex=0;
        period.SetBounds(4,500,270,30);
        custom.AccessibleName="活动代号";
        custom.SetBounds(4,534,270,26);
        hints.Text="显示标尺";
        hints.SetBounds(4,566,270,28);
        var render=new Button();
        render.Text="生成预览";
        render.SetBounds(4,596,270,30);
        render.Click+=delegate{clicks++;status.Text="预览成功";};
        Controls.AddRange(new Control[]{period,custom,hints,render});
    }

    private WindowProbe(bool controlled, string externalName)
    {
        Text = externalName ?? "Galama window test";
        StartPosition = FormStartPosition.Manual;
        Location = new Point(20,20);
        FormBorderStyle = FormBorderStyle.FixedToolWindow;
        ClientSize = new Size(350,495);
        Opacity = 0.01;
        ShowInTaskbar = false;
        title.AccessibleName="标题";
        body.AccessibleName="内容";
        stale.AccessibleName="主题";
        stale.Text="private old entry";
        preview.Text="预览";
        noChange.Text="查找";
        deny.Text="忽略";
        status.Text="尚未预览";
        Button next = new Button();
        next.Text="下一页";
        next.Enabled=false;
        refresh.Interval=2200;
        refresh.Tick+=delegate {refresh.Stop();status.Text="预览完成";next.Enabled=true;};
        preview.Click+=delegate {
            clicks++;
            if(delayed){status.Text="正在预览";refresh.Start();}
            else {status.Text="预览完成";next.Enabled=true;}
        };
        next.Click+=delegate {clicks++;status.Text="第二页";};
        noChange.Click+=delegate {clicks++;};
        deny.Click+=delegate {clicks+=99;};
        int y=6;
        foreach (Control c in new Control[]{title,body,stale,preview,noChange,deny,status,next})
        {
            c.SetBounds(4,y,295,27);
            Controls.Add(c);
            y+=31;
        }
        tabs.SetBounds(5,250,308,65);
        tabs.TabPages.Add("概览");
        tabs.TabPages.Add("详情");
        tabs.TabPages.Add("忽略");
        choices.SetBounds(5,390,145,92);
        choices.AccessibleName="文章";
        choices.Items.Add("未批准的项目");
        choices.Items.Add("沙丘笔记");
        for(int row=1;row<=8;row++)choices.Items.Add("条目 "+row.ToString());
        choices.Items.Add("星河札记");
        choices.SelectedIndex=0;
        if(controlled)status.Text="第 864 页";
        folders.SetBounds(161,390,145,92);
        folders.Nodes.Add("参考资料").Nodes.Add("书签");
        Controls.Add(choices);
        Controls.Add(folders);
        Controls.Add(tabs);
        match.Text="区分大小写";
        wrap.Text="自动换行";
        wrap.Checked=true;
        blocked.Text="同步数据";
        up.Text="向上";
        up.Checked=true;
        down.Text="向下";
        int x=5;
        foreach(Control c in new Control[]{match,wrap,blocked,up,down})
        {
            c.SetBounds(x%330,320+32*(x/330),103,28);
            Controls.Add(c);
            x+=110;
        }
        limit.Interval=controlled || externalName!=null ? 180000 : 36000;
        limit.Tick+=delegate {Close();};
        Shown+=delegate {
            IntPtr first=title.Handle;
            limit.Start();
            Thread t = new Thread(new ThreadStart(delegate {
                if(externalName==null)Test(first,controlled);
                else External();
            }));
            t.IsBackground=true;
            t.SetApartmentState(ApartmentState.MTA);
            t.Start();
        };
    }

    private void External()
    {
        Console.WriteLine("READY");
        Console.Out.Flush();
        string command;
        while ((command=Console.ReadLine())!=null)
        {
            if (command=="BLANK" || command=="SLOW" || command=="NORMAL" || command=="MOVE" || command=="DELAY")
            {
                Invoke(new MethodInvoker(delegate {
                    if(command=="DELAY")delayed=true;
                    if(command=="BLANK")Hide();
                    if(command=="NORMAL")Show();
                    if(command=="MOVE")Location = new Point(184,100);
                    Console.WriteLine("OK");
                    Console.Out.Flush();
                    if(command=="SLOW")
                    {
                        Console.WriteLine("CAPTURING");
                        Console.Out.Flush();
                        Thread.Sleep(3000);
                    }
                }));
                continue;
            }
            if(command=="CHANGE-STATUS" || command=="TYPE-BODY" || command=="RESET-FIELDS" || command=="DUPLICATE"){
                Invoke(new MethodInvoker(delegate{
                    if (command=="CHANGE-STATUS") status.Text="尚未排版";
                    if (command=="TYPE-BODY") body.Text="我自己的内容";
                    if (command=="RESET-FIELDS") {status.Text="尚未预览";body.Text="";}
                    if (command=="DUPLICATE") {
                        Label second=new Label();
                        second.Text="尚未开始";
                        second.Location=new Point(270,120);
                        Controls.Add(second);
                        second.BringToFront();
                    }
                    Console.WriteLine("OK");
                    Console.Out.Flush();
                }));
                continue;
            }
            if(command=="CUSTOM"){
                Invoke(new MethodInvoker(delegate{
                    AdditionalControls();
                    Console.WriteLine("OK");
                    Console.Out.Flush();
                }));
                continue;
            }
            if(command=="CUSTOM-READ"){
                Invoke(new MethodInvoker(delegate{
                    Console.WriteLine(Desktop.Encode(custom.Text)+"|"+period.SelectedIndex+"|"+(hints.Checked?1:0)+"|"+clicks);
                    Console.Out.Flush();
                }));
                continue;
            }
            if(command=="SCREEN-BOUNDS"){
                Invoke(new MethodInvoker(delegate{
                    Rectangle r=Screen.FromControl(this).Bounds;
                    Rectangle t=title.RectangleToScreen(title.ClientRectangle);
                    Console.WriteLine(String.Join("|",new string[]{
                        r.Width.ToString(),r.Height.ToString(),(t.Left-r.Left).ToString(),(t.Top-r.Top).ToString(),
                        (t.Right-r.Left).ToString(),(t.Bottom-r.Top).ToString()
                    }));
                    Console.Out.Flush();
                }));
                continue;
            }
            if(command=="MATCH-BOUNDS" || command=="TITLE-BOUNDS") {
                Invoke(new MethodInvoker(delegate {
                    Control c=command=="MATCH-BOUNDS"?(Control)match:title;
                    Console.WriteLine(String.Join("|",new string[]{
                        c.Left.ToString(),c.Top.ToString(),c.Right.ToString(),c.Bottom.ToString(),
                        ClientSize.Width.ToString(),ClientSize.Height.ToString()
                    }));
                    Console.Out.Flush();
                }));
                continue;
            }
            if(command!="READ")break;
            Invoke(new MethodInvoker(delegate {
                Console.WriteLine(String.Join("|",new string[] {
                    Desktop.Encode(title.Text),Desktop.Encode(body.Text),clicks.ToString(),
                    tabs.SelectedIndex.ToString(),match.Checked?"1":"0",wrap.Checked?"1":"0",down.Checked?"1":"0"
                }));
                Console.Out.Flush();
            }));
        }
        code = 0;
        BeginInvoke(new MethodInvoker(Close));
    }

    private static int Pick(string line, string label)
    {
        string[] fields = line.Split('|');
        for(int i=1; i<fields.Length;i++) if(fields[i].EndsWith(":"+Desktop.Encode(label))) return i-1;
        throw new Exception("control missing: "+label+" "+line);
    }

    private static void Reject(MethodInvoker action)
    {
        try { action(); }
        catch(InvalidOperationException) { return; }
        throw new Exception("stale or protected action accepted");
    }

    private void Test(IntPtr first,bool controlled)
    {
        try
        {
            AutomationElement main = AutomationElement.FromHandle(first);
            WindowTarget w = new WindowTarget(main);
            if(controlled)
            {
                // The production protocol, bound exclusively to the form we
                // just created. Never sample a pointer or look up other windows.
                Console.WriteLine("COUNTDOWN");
                Console.Out.Flush();
                Desktop.Operate(w);
                return;
            }
            string available = w.Observe();
            if(available.Contains(Desktop.Encode("沙丘笔记")) || available.Contains("text:"))throw new Exception("unapproved item or text");
            WindowTarget list=new WindowTarget(main);
            list.ReadText=true;
            list.AllowTarget("scrollBottom","文章");
            list.AllowTarget("scrollTop","文章");
            list.AllowTarget("item","星河札记");
            list.AllowTarget("item","沙丘笔记");
            list.AllowTarget("openNode","参考资料");
            list.AllowTarget("closeNode","参考资料");
            list.AllowTarget("tab","忽略");
            string labels=list.Observe();
            if(!labels.Contains("text:") || labels.Contains(Desktop.Encode("未批准的项目")))throw new Exception("label boundary");
            if(Encoding.UTF8.GetString(Convert.FromBase64String(labels.Split(new string[] {"text:"},StringSplitOptions.None)[1])).Contains("private old entry"))throw new Exception("input disclosed");
            if(labels.Contains(Desktop.Encode("星河札记")))throw new Exception("offscreen item visible");
            string bottom=list.Perform(Pick(labels,"文章"),"");
            string end=list.Perform(Pick(bottom,"星河札记"),"");
            Invoke(new MethodInvoker(delegate{
                if(choices.TopIndex==0 || choices.SelectedIndex!=10)throw new Exception("last row not selected");
            }));
            string top=list.Perform(Pick(end,"文章"),"");
            string selected=list.Perform(Pick(top,"沙丘笔记"),"");
            string expanded=list.Perform(Pick(selected,"参考资料"),"");
            Invoke(new MethodInvoker(delegate{
                if(choices.SelectedIndex!=1 || !folders.Nodes[0].IsExpanded)throw new Exception("node state");
            }));
            string collapsed=list.Perform(Pick(expanded,"参考资料"),"");
            list.Perform(Pick(collapsed,"忽略"),"");
            Invoke(new MethodInvoker(delegate{
                if(folders.Nodes[0].IsExpanded || tabs.SelectedIndex!=2)throw new Exception("toggle");
                tabs.SelectedIndex=0;
                choices.SelectedIndex=0;
            }));
            available=w.Observe();
            if(available.Contains(Desktop.Encode("主题")) || available.Contains(Desktop.Encode("忽略")) ||
               available.Contains(Desktop.Encode("private old entry"))) throw new Exception("foreign data disclosed");
            string switched = w.Perform(Pick(available,"详情"),"");
            if(switched.Contains(Desktop.Encode("详情")) || !switched.Contains(Desktop.Encode("概览")))throw new Exception("selection not verified");
            Invoke(new MethodInvoker(delegate {if(tabs.SelectedIndex!=1)throw new Exception("tab state mismatch");}));
            if(switched.Contains(Desktop.Encode("同步数据")))throw new Exception("unexpected option");
            string checkedBox=w.Perform(Pick(switched,"区分大小写"),"");
            string uncheckedBox=w.Perform(Pick(checkedBox,"自动换行"),"");
            string direction=w.Perform(Pick(uncheckedBox,"向下"),"");
            Invoke(new MethodInvoker(delegate {
                if(!match.Checked || wrap.Checked || !down.Checked || up.Checked || blocked.Checked)
                    throw new Exception("local selection mismatch");
            }));
            string one = w.Perform(Pick(direction,"标题"),"小狐娘");
            string two = w.Perform(Pick(one,"内容"),"窗口测试");
            string three = w.Perform(Pick(two,"预览"),"");
            if(clicks!=1 || three.Contains(Desktop.Encode("预览"))) throw new Exception("click not verified");
            if(w.Perform(Pick(three,"查找"),"")!="UNCHANGED" || clicks!=2) throw new Exception("false success");
            IntPtr blank = IntPtr.Zero;
            Invoke(new MethodInvoker(delegate {
                // Like Notepad, allow text beyond the visible edit area.
                blank=CreateWindowEx(0,"EDIT","",0x500000C4,4,230,290,95,Handle,IntPtr.Zero,IntPtr.Zero,IntPtr.Zero);
            }));
            using(Process self=Process.GetCurrentProcess())
            {
                BlankDraft fresh = new BlankDraft(AutomationElement.FromHandle(blank),self);
                fresh.Write("第一行\n第二行");
                Reject(delegate { fresh.Write("extra"); });
                Reject(delegate { new BlankDraft(AutomationElement.FromHandle(blank),self); });
            }
            Invoke(new MethodInvoker(delegate {
                StringBuilder text = new StringBuilder(300);
                GetWindowText(blank,text,text.Capacity);
                if(title.Text!="小狐娘" || body.Text!="窗口测试" || stale.Text!="private old entry" ||
                   text.ToString()!="第一行\r\n第二行") throw new Exception("failed readback");
                if(SendMessage(blank,0x00B8,IntPtr.Zero,IntPtr.Zero)==IntPtr.Zero)
                    throw new Exception("draft not marked modified");
                title.Clear();
                DestroyWindow(blank);
            }));
            WindowTarget retained = new WindowTarget(main);
            retained.ExpectField("内容","窗口测试");
            retained.Observe();
            WindowTarget mismatch = new WindowTarget(main);
            mismatch.ExpectField("内容","不是窗口测试");
            Reject(delegate { mismatch.Observe(); });
            WindowTarget missing = new WindowTarget(main);
            missing.ExpectField("不存在的字段","缺失");
            Reject(delegate { missing.Observe(); });
            WindowTarget second = new WindowTarget(main);
            int id = Pick(second.Observe(),"标题");
            string changed = second.Perform(id,"本机填写");
            Invoke(new MethodInvoker(delegate { title.Text="用户更改了已填框"; }));
            Reject(delegate { second.Perform(Pick(changed,"预览"),""); });
            Invoke(new MethodInvoker(delegate { title.Clear(); }));
            second = new WindowTarget(main);
            id = Pick(second.Observe(),"标题");
            Invoke(new MethodInvoker(delegate { title.Text="手动修改"; }));
            Reject(delegate { second.Perform(id,"过期"); });
            Invoke(new MethodInvoker(delegate {
                if(title.Text!="手动修改") throw new Exception("overwritten");
                title.PasswordChar='*';
            }));
            Invoke(new MethodInvoker(delegate { first=title.Handle; }));
            Reject(delegate { new WindowTarget(AutomationElement.FromHandle(first)).Observe(); });
            Invoke(new MethodInvoker(delegate { title.PasswordChar='\0'; title.Clear(); first=title.Handle; }));
            main=AutomationElement.FromHandle(first);
            WindowTarget third = new WindowTarget(main);
            id=Pick(third.Observe(),"标题");
            Invoke(new MethodInvoker(delegate { Text="重命名"; }));
            Reject(delegate { third.Perform(id,"不要写"); });
            code=0;
        }
        catch(Exception e) {Console.Error.WriteLine(e.ToString());code=1;}
        finally {BeginInvoke(new MethodInvoker(Close));}
    }

    [STAThread]
    public static int Main(string[] args)
    {
        bool surface=args.Length==2 && args[0]=="surface";
        if(surface)Galama.DisplayPreview.PhysicalPixels();
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        using(WindowProbe f=new WindowProbe(args.Length==1 && args[0]=="window",
            surface || (args.Length==2 && args[0]=="external") ? args[1] : null))
        {
            if(surface){
                f.Opacity=1;
                if(System.Diagnostics.Process.GetCurrentProcess().ProcessName=="PreviewProbe")
                    f.Location=new Point(415,60);
            }
            Application.Run(f);
            f.limit.Dispose();
            return f.code;
        }
    }
}
