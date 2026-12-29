// Test-only. Inspect the region of the PET window belonging to this
// test's own Electron process. Never capture pixels or move the mouse.
using System;
using System.Runtime.InteropServices;
internal static class PetRegion {
    [StructLayout(LayoutKind.Sequential)] struct Rect {internal int Left,Top,Right,Bottom;}
    [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
    [DllImport("user32.dll")] static extern int GetWindowRgn(IntPtr win,IntPtr rgn);
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr win,out Rect rect);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr win,out uint pid);
    [DllImport("gdi32.dll")] static extern IntPtr CreateRectRgn(int l,int t,int r,int b);
    [DllImport("gdi32.dll")] static extern bool PtInRegion(IntPtr region,int x,int y);
    [DllImport("gdi32.dll")] static extern bool DeleteObject(IntPtr obj);
    static int Main(string[] args) {
        SetProcessDPIAware();
        IntPtr hwnd=new IntPtr(long.Parse(args[0]));
        Rect r; uint id;
        if(GetWindowThreadProcessId(hwnd,out id)==0 || id!=uint.Parse(args[1]) || !GetWindowRect(hwnd,out r))return 2;
        IntPtr region=CreateRectRgn(0,0,0,0);
        try {
            int kind=GetWindowRgn(hwnd,region);
            Console.Write(kind+" "+(r.Right-r.Left)+" "+(r.Bottom-r.Top));
            for(int n=2;n<args.Length;n+=2) {
                int x=int.Parse(args[n])*(r.Right-r.Left)/10000;
                int y=int.Parse(args[n+1])*(r.Bottom-r.Top)/10000;
                Console.Write(PtInRegion(region,x,y)?" 1":" 0");
            }
            return 0;
        }finally{DeleteObject(region);}
    }
}