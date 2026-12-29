// Separate, explicit whole-monitor path for Windows 7 and later. The
// ordinary window session never creates this capability. The only client
// is the local, visible live viewer. There is no recording or input hook.
namespace Galama
{
    using System;
    using System.Drawing;
    using System.Drawing.Imaging;
    using System.Runtime.InteropServices;

    internal sealed class DisplayPreview
    {
        [StructLayout(LayoutKind.Sequential)]
        private struct Rect { internal int Left, Top, Right, Bottom; }
        [StructLayout(LayoutKind.Sequential)]
        private struct MonitorInfo { internal int Size; internal Rect Bounds, Work; internal int Flags; }

        [DllImport("user32.dll")]
        private static extern bool SetProcessDPIAware();
        [DllImport("shcore.dll")]
        private static extern int SetProcessDpiAwareness(int level);
        [DllImport("user32.dll")]
        private static extern IntPtr MonitorFromWindow(IntPtr hwnd, uint flags);
        [DllImport("user32.dll",CharSet=CharSet.Unicode)]
        private static extern bool GetMonitorInfo(IntPtr monitor, ref MonitorInfo info);
        [DllImport("user32.dll")]
        private static extern bool GetCursorPos(out Point point);
        [DllImport("user32.dll")]
        private static extern bool SetForegroundWindow(IntPtr hwnd);
        [DllImport("user32.dll")]
        private static extern IntPtr GetForegroundWindow();

        [DllImport("user32.dll")]
        private static extern bool SetWindowPos(IntPtr hwnd, IntPtr after, int x, int y, int width, int height, uint flags);
        [DllImport("user32.dll")]
        private static extern bool GetWindowRect(IntPtr hwnd, out Rect bounds);
        [DllImport("user32.dll")]
        private static extern IntPtr WindowFromPoint(Point point);
        [DllImport("user32.dll")]
        private static extern IntPtr GetAncestor(IntPtr hwnd,uint flags);

        private static bool VisibleAtCentre(IntPtr hwnd)
        {
            Rect r;
            if (!GetWindowRect(hwnd,out r))return false;
            Point p=new Point((r.Left+r.Right)/2,(r.Top+r.Bottom)/2);
            IntPtr hit=WindowFromPoint(p);
            return hit==hwnd || GetAncestor(hit,2)==hwnd;
        }

        internal static void PhysicalPixels()
        {
            // shcore is optional. Never load it on Windows 7.
            Version version = Environment.OSVersion.Version;
            if (version.Major>6 || (version.Major==6 && version.Minor>=3))
            {
                try { if (SetProcessDpiAwareness(2)==0) return; }
                catch (DllNotFoundException) {}
                catch (EntryPointNotFoundException) {}
            }
            SetProcessDPIAware();
        }

        internal string Present(IntPtr hwnd)
        {
            if (hwnd==IntPtr.Zero) return "BACKGROUND";
            if (GetForegroundWindow()!=hwnd) SetForegroundWindow(hwnd);
            if (GetForegroundWindow()==hwnd) return "FOREGROUND";
            // The system can keep keyboard focus in the user's app.
            // Raise only the approved window within the normal Z order.
            // No activation, moving, resizing, or always-on-top flag.
            const uint keepFocusAndBounds=0x0010|0x0002|0x0001|0x0200;
            if (!VisibleAtCentre(hwnd))
                SetWindowPos(hwnd,IntPtr.Zero,0,0,0,0,keepFocusAndBounds);
            return VisibleAtCentre(hwnd) ? "VISIBLE" : "BACKGROUND";
        }

        private static Rectangle Monitor(IntPtr hwnd)
        {
            IntPtr id=MonitorFromWindow(hwnd,0);
            MonitorInfo info=new MonitorInfo();
            info.Size=Marshal.SizeOf(info);
            if(id==IntPtr.Zero || !GetMonitorInfo(id,ref info))return Rectangle.Empty;
            Rect r=info.Bounds;
            return Rectangle.FromLTRB(r.Left,r.Top,r.Right,r.Bottom);
        }

        internal delegate string Encoder(Bitmap image, string pointer);

        internal string Capture(IntPtr hwnd, WindowPreview.BoundWindow verify,
            WindowPreview.BoundControl last, Encoder encode)
        {
            Rectangle bounds=Monitor(hwnd);
            Point mouse;
            int width=bounds.Width, height=bounds.Height;
            if(width<12 || height<12 || (long)width*height>36000000 ||
                GetForegroundWindow()==IntPtr.Zero || !GetCursorPos(out mouse)) return "";
            using(var image=new Bitmap(width,height,PixelFormat.Format24bppRgb))
            {
                using(var graphics=Graphics.FromImage(image))
                    graphics.CopyFromScreen(bounds.Location,Point.Empty,bounds.Size,CopyPixelOperation.SourceCopy);
                // A move or a lock during capture invalidates the entire frame.
                if(verify()!=hwnd || bounds!=Monitor(hwnd) || !GetCursorPos(out mouse))return "";
                string pointer=WindowPreview.Marker(last(),bounds.X,bounds.Y,width,height);
                if(pointer.Length==0 && bounds.Contains(mouse))
                    pointer=WindowPreview.Marker(new System.Windows.Rect(mouse.X,mouse.Y,1,1),bounds.X,bounds.Y,width,height);
                return encode(image,pointer);
            }
        }
    }
}
