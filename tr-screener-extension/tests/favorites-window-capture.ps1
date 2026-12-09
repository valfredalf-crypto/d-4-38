[CmdletBinding()]
param(
    [string]$HelperPath = (Join-Path $PSScriptRoot '../autorun/capture-favorites-window.ps1')
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
. $HelperPath
# Compile the dot-sourced helper before exercising it from a different desktop.
try {
    $null = Get-FavoritesWindowBitmap -WindowHandle ([IntPtr]::Zero) -ExpectedProcessId $PID -Left 0 -Top 0 -Right 10 -Bottom 10
} catch {
    if (-not ('TrFavoritesCapture.Native' -as [type])) { throw }
}

Add-Type -ReferencedAssemblies System.Drawing,System.Windows.Forms -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Diagnostics;
using System.Drawing;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;

public static class FavoritesWindowFixture {
    [DllImport("user32.dll", SetLastError=true, CharSet=CharSet.Unicode)]
    static extern IntPtr CreateDesktop(string name, IntPtr device, IntPtr mode, uint flags, uint access, IntPtr security);
    [DllImport("user32.dll", SetLastError=true)] static extern bool SetThreadDesktop(IntPtr desktop);
    [DllImport("user32.dll")] static extern bool CloseDesktop(IntPtr desktop);
    [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr hwnd, IntPtr after, int x, int y, int w, int h, uint flags);
    [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr hwnd, uint command);

    // All UI exists exclusively on a newly-created desktop. The test never
    // opens or switches the input desktop, operates broker windows, or saves images.
    class PatternForm : Form {
        public int Mode;
        public PatternForm() {
            StartPosition = FormStartPosition.Manual;
            AutoScaleMode = AutoScaleMode.None;
            Location = new Point(42, 47);
            ClientSize = new Size(280, 180);
            ShowInTaskbar = false;
        }
        protected override bool ShowWithoutActivation { get { return true; } }
        void PaintPattern(Graphics g) {
            g.Clear(Mode == 1 ? Color.White : Mode == 2 ? Color.Black : Mode == 3 ? Color.Magenta : Color.DarkBlue);
            if (Mode != 0) return;
            g.FillRectangle(Brushes.White, 21, 27, 117, 75);
            g.FillRectangle(Brushes.Black, 21, 27, 13, 16);
            g.FillRectangle(Brushes.Gold, 127, 95, 11, 7);
        }
        protected override void OnPaint(PaintEventArgs e) { PaintPattern(e.Graphics); }
        protected override void WndProc(ref Message m) {
            if ((m.Msg == 0x317 || m.Msg == 0x318) && m.WParam != IntPtr.Zero) {
                using (Graphics g = Graphics.FromHdc(m.WParam)) PaintPattern(g);
                m.Result = new IntPtr(1);
                return;
            }
            base.WndProc(ref m);
        }
    }

    static Bitmap Read(MethodInfo capture, PatternForm target, int pid, Rectangle rect) {
        return (Bitmap)capture.Invoke(null, new object[]{target.Handle,pid,rect.Left,rect.Top,rect.Right,rect.Bottom});
    }
    static void Rejected(MethodInfo capture, PatternForm target, int pid, Rectangle rect, string expected) {
        try { using (Bitmap ignored = Read(capture,target,pid,rect)) {} }
        catch (TargetInvocationException e) {
            if (e.InnerException != null && e.InnerException.Message.IndexOf(expected,StringComparison.OrdinalIgnoreCase) >= 0) return;
            throw;
        }
        throw new InvalidOperationException("Expected rejection for " + expected);
    }
    public static string Run(Type implementation) {
        MethodInfo capture = implementation.GetMethod("Capture");
        IntPtr desktop = CreateDesktop("TR-Favorites-QA-"+Guid.NewGuid().ToString("N"),IntPtr.Zero,IntPtr.Zero,0,0x00c3,IntPtr.Zero);
        if (desktop == IntPtr.Zero) throw new Win32Exception(Marshal.GetLastWin32Error());
        Exception failure = null;
        Thread run = new Thread(delegate() {
            try {
                if (!SetThreadDesktop(desktop)) throw new Win32Exception(Marshal.GetLastWin32Error());
                IntPtr oldDpi = SetThreadDpiAwarenessContext(new IntPtr(-4));
                if (oldDpi == IntPtr.Zero) throw new Exception("Fixture requires per-monitor DPI support.");
                try {
                    using (PatternForm target=new PatternForm())
                    using (PatternForm cover=new PatternForm()) {
                        target.Show(); cover.Mode=3;cover.Show();Application.DoEvents();
                        if (!SetWindowPos(cover.Handle,IntPtr.Zero,0,0,0,0,0x13))
                            throw new Exception("Could not order the fixture windows.");
                        bool behind=false;
                        for (IntPtr next=GetWindow(cover.Handle,2); next!=IntPtr.Zero; next=GetWindow(next,2))
                            if (next==target.Handle) { behind=true; break; }
                        if (!behind) throw new Exception("Cover was not above target in the z-order.");
                        if (cover.Bounds != target.Bounds) throw new Exception("Fixture window bounds differ.");
                        Point topLeft=target.PointToScreen(new Point(21,27));
                        Rectangle rect=new Rectangle(topLeft,new Size(117,75));
                        IntPtr foreground=GetForegroundWindow();
                        int pid=Process.GetCurrentProcess().Id;
                        using (Bitmap image=Read(capture,target,pid,rect)) {
                            if(image.Size!=rect.Size || image.GetPixel(0,0).ToArgb()!=Color.Black.ToArgb() ||
                                image.GetPixel(13,0).ToArgb()!=Color.White.ToArgb() ||
                                image.GetPixel(116,74).ToArgb()!=Color.Gold.ToArgb())
                                throw new Exception("Wrong capture pixels or client/screen coordinate mapping.");
                        }
                        if (GetForegroundWindow()!=foreground) throw new Exception("Foreground changed during capture.");
                        Rejected(capture,target,pid+1,rect,"window unavailable");
                        Rejected(capture,target,pid,new Rectangle(rect.Left-1000,rect.Top,30,40),"outside");
                        target.Mode=1;target.Refresh();Application.DoEvents();
                        Rejected(capture,target,pid,rect,"blank");
                        target.Mode=2;target.Refresh();Application.DoEvents();
                        Rejected(capture,target,pid,rect,"blank");
                        target.Hide();Rejected(capture,target,pid,rect,"window unavailable");
                        target.Show();target.WindowState=FormWindowState.Minimized;Application.DoEvents();
                        Rejected(capture,target,pid,rect,"window unavailable");
                    }
                } finally { SetThreadDpiAwarenessContext(oldDpi); }
            } catch(Exception e) {failure=e;}
        });
        run.IsBackground=true;run.SetApartmentState(ApartmentState.STA);run.Start();
        if (!run.Join(12000)) throw new TimeoutException("Fixture exceeded time limit.");
        CloseDesktop(desktop);
        if (failure!=null) throw new Exception("Isolated fixture failed: "+failure.GetBaseException().Message, failure);
        return "PASS isolated covered HWND, exact physical crop, foreground unchanged, unexpected PID, outside bounds, white, black, hidden, minimized";
    }
}
'@
[FavoritesWindowFixture]::Run([TrFavoritesCapture.Native])
