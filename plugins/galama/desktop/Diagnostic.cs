// Optional local self-test. Uses only the handles of this private form.
// No pointer, other windows, existing files or real associations are used.
using System;
using System.Drawing;
using System.Threading;
using System.Windows.Automation;
using System.Windows.Forms;

internal sealed class Diagnostic : Form
{
    private TextBox normal = new TextBox();
    private TextBox password = new TextBox();
    private TextBox readOnly = new TextBox();
    private Button preview = new Button(), send = new Button();
    private volatile int hits;
    private int code = 1;
    private System.Windows.Forms.Timer limit = new System.Windows.Forms.Timer();
    protected override bool ShowWithoutActivation { get { return true; } }

    private Diagnostic()
    {
        Text = "小狐娘 · 控件样例";
        FormBorderStyle = FormBorderStyle.FixedToolWindow;
        ShowInTaskbar = false;
        StartPosition = FormStartPosition.Manual;
        Location = new Point(10, 10);
        ClientSize = new Size(320, 170);
        Opacity = 0.01;
        normal.AccessibleName = "标题";
        normal.Text = "原来的标题";
        password.AccessibleName = "受保护的字段";
        password.PasswordChar = '*';
        readOnly.AccessibleName = "只读";
        readOnly.ReadOnly = true;
        preview.Text = "预览";
        preview.Click += delegate { hits++; };
        send.Text = "发送";
        send.Click += delegate { hits += 100; };
        int y = 6;
        foreach (Control child in new Control[] { normal, password, readOnly, preview, send })
        {
            child.SetBounds(8, y, 275, 24);
            Controls.Add(child);
            y += 30;
        }
        limit.Interval = 12000;
        limit.Tick += delegate { Close(); };
        Shown += delegate
        {
            IntPtr[] owned = new IntPtr[] { normal.Handle, password.Handle, readOnly.Handle, preview.Handle, send.Handle };
            limit.Start();
            Thread thread = new Thread(new ThreadStart(delegate { Test(owned); }));
            thread.IsBackground = true;
            thread.SetApartmentState(ApartmentState.MTA);
            thread.Start();
        };
    }

    private static void MustReject(MethodInvoker action)
    {
        try { action(); }
        catch (InvalidOperationException) { return; }
        throw new Exception("unexpected approval");
    }

    private void Test(IntPtr[] handles)
    {
        try
        {
            string value = "发布清单 · Win7 & 01";
            AutomationElement own = AutomationElement.FromHandle(handles[0]);
            ControlTarget before = new ControlTarget(own);
            if (!before.Description().StartsWith("fill|") || !before.Description().EndsWith("|1") ||
                before.Description().Contains(Desktop.Encode("原来的标题"))) throw new Exception("private value");
            before.Perform("fill", value);
            MustReject(delegate { before.Perform("fill", "旧操作"); });
            ControlTarget stale = new ControlTarget(own);
            Invoke(new MethodInvoker(delegate {
                if (normal.Text != value) throw new Exception("bad value");
                normal.Text = "刚刚手动改过";
            }));
            MustReject(delegate { stale.Perform("fill", "过时内容"); });
            ControlTarget retitled = new ControlTarget(own);
            Invoke(new MethodInvoker(delegate { Text = "小狐娘 · 另一个文档"; }));
            MustReject(delegate { retitled.Perform("fill", value); });
            ControlTarget renamed = new ControlTarget(own);
            Invoke(new MethodInvoker(delegate { normal.AccessibleName = "口令"; }));
            MustReject(delegate { renamed.Perform("fill", value); });
            MustReject(delegate { new ControlTarget(AutomationElement.FromHandle(handles[1])); });
            MustReject(delegate { new ControlTarget(AutomationElement.FromHandle(handles[2])); });
            MustReject(delegate { new ControlTarget(AutomationElement.FromHandle(handles[4])); });
            ControlTarget click = new ControlTarget(AutomationElement.FromHandle(handles[3]));
            click.Perform("click", "预览");
            MustReject(delegate { click.Perform("click", "预览"); });
            for (int i = 0; i < 30 && hits == 0; i++) Thread.Sleep(30);
            if (hits != 1) throw new Exception("wrong clicks");
            Invoke(new MethodInvoker(delegate {
                if (normal.Text != "刚刚手动改过") throw new Exception("stale write");
            }));
            if (!Desktop.CanOpen("web", "https://example.org/") || Desktop.CanOpen("web", "file:///sample") ||
                Desktop.CanOpen("web", "https://user@example.org/") || Desktop.CanOpen("web", "http://example.org/") ||
                Desktop.CanOpen("web", "https://127.0.0.1") || Desktop.CanOpen("document", "x.txt"))
                throw new Exception("association validation");
            code = 0;
        }
        catch (Exception) { code = 1; }
        finally { BeginInvoke(new MethodInvoker(Close)); }
    }

    internal static int Run()
    {
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        using (Diagnostic form = new Diagnostic())
        {
            Application.Run(form);
            form.limit.Dispose();
            return form.code;
        }
    }
}
