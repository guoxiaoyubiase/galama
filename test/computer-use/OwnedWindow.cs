// This test creates one in-memory form and addresses only that form's controls.
// There is no enumeration of other windows, screenshot, global key or pointer input.
using System;
using System.Diagnostics;
using System.Drawing;
using System.Threading;
using System.Windows.Automation;
using System.Windows.Forms;

internal sealed class OwnedWindow : Form
{
    private readonly TextBox title = new TextBox();
    private readonly Button apply = new Button();
    private readonly Label result = new Label();
    private readonly string expected;
    private readonly System.Windows.Forms.Timer limit = new System.Windows.Forms.Timer();
    private int exitCode = 2;

    protected override bool ShowWithoutActivation { get { return true; } }

    private OwnedWindow(string text)
    {
        expected = text;
        Text = "小狐娘 · 本地控件测试";
        StartPosition = FormStartPosition.Manual;
        Location = new Point(-30000, -30000);
        ClientSize = new Size(300, 140);
        ShowInTaskbar = false;
        title.SetBounds(10, 10, 200, 25);
        title.AccessibleName = "标题";
        apply.SetBounds(10, 45, 90, 30);
        apply.Text = "应用";
        result.SetBounds(10, 85, 270, 30);
        result.Text = "待填写";
        apply.Click += delegate { result.Text = "已应用 " + title.Text; };
        Controls.AddRange(new Control[] { title, apply, result });
        limit.Interval = 8000;
        limit.Tick += delegate { limit.Stop(); Close(); };
        Shown += delegate
        {
            IntPtr ownHandle = Handle;
            int ownProcess = Process.GetCurrentProcess().Id;
            limit.Start();
            Thread t = new Thread(new ThreadStart(delegate { Check(ownHandle, ownProcess); }));
            t.SetApartmentState(ApartmentState.MTA);
            t.IsBackground = true;
            t.Start();
        };
    }

    private static AutomationElement Match(AutomationElement root, string name, ControlType type, int process)
    {
        Condition filter = new AndCondition(
            new PropertyCondition(AutomationElement.NameProperty, name),
            new PropertyCondition(AutomationElement.ControlTypeProperty, type),
            new PropertyCondition(AutomationElement.ProcessIdProperty, process));
        return root.FindFirst(TreeScope.Children, filter);
    }

    private void Check(IntPtr ownHandle, int ownProcess)
    {
        try
        {
            AutomationElement root = AutomationElement.FromHandle(ownHandle);
            if (root.Current.ProcessId != ownProcess) throw new Exception("Unexpected window");
            AutomationElement input = Match(root, "标题", ControlType.Edit, ownProcess);
            AutomationElement button = Match(root, "应用", ControlType.Button, ownProcess);
            if (input == null || button == null) throw new Exception("Test controls unavailable");
            ValuePattern value = (ValuePattern)input.GetCurrentPattern(ValuePattern.Pattern);
            value.SetValue(expected);
            if (value.Current.Value != expected) throw new Exception("Value verification failed");
            ((InvokePattern)button.GetCurrentPattern(InvokePattern.Pattern)).Invoke();
            for (int attempt = 0; attempt < 40; ++attempt)
            {
                if (Match(root, "已应用 " + expected, ControlType.Text, ownProcess) != null)
                {
                    exitCode = 0;
                    break;
                }
                Thread.Sleep(30);
            }
        }
        catch (Exception ex) { Console.Error.WriteLine(ex.Message); exitCode = 1; }
        finally
        {
            try { BeginInvoke(new MethodInvoker(Close)); }
            catch (InvalidOperationException) { }
        }
    }

    [STAThread]
    private static int Main(string[] args)
    {
        if (args.Length != 1 || (args[0] != "安装指南" && args[0] != "发布清单")) return 3;
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        using (OwnedWindow form = new OwnedWindow(args[0]))
        {
            Application.Run(form);
            form.limit.Dispose();
            return form.exitCode;
        }
    }
}
