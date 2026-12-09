# Dot-source from an interactive user task. The caller verifies that this HWND
# contains the authenticated Favorites panel before and after capture. Return
# only the panel bitmap in memory. The caller owns and disposes that bitmap.
function Get-FavoritesWindowBitmap {
    [CmdletBinding()]
    [OutputType([System.Drawing.Bitmap])]
    param(
        [Parameter(Mandatory)][IntPtr]$WindowHandle,
        [Parameter(Mandatory)][ValidateRange(1, 2147483647)][int]$ExpectedProcessId,
        [Parameter(Mandatory)][int]$Left,
        [Parameter(Mandatory)][int]$Top,
        [Parameter(Mandatory)][int]$Right,
        [Parameter(Mandatory)][int]$Bottom
    )

    if (-not ('TrFavoritesCapture.Native' -as [type])) {
        Add-Type -AssemblyName System.Drawing
        Add-Type -ReferencedAssemblies System.Drawing -TypeDefinition @'
using System;
using System.Drawing;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;

namespace TrFavoritesCapture {
    public static class Native {
        [StructLayout(LayoutKind.Sequential)]
        struct Rect { public int Left, Top, Right, Bottom; }

        [StructLayout(LayoutKind.Sequential)]
        struct Point { public int X, Y; }

        [DllImport("user32.dll")] static extern bool IsWindow(IntPtr hwnd);
        [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hwnd);
        [DllImport("user32.dll")] static extern bool IsIconic(IntPtr hwnd);
        [DllImport("user32.dll")] static extern bool IsHungAppWindow(IntPtr hwnd);
        [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
        [DllImport("user32.dll")] static extern bool GetClientRect(IntPtr hwnd, out Rect rect);
        [DllImport("user32.dll")] static extern bool ClientToScreen(IntPtr hwnd, ref Point position);
        [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
        [DllImport("user32.dll")] static extern bool PrintWindow(IntPtr hwnd, IntPtr hdc, uint flags);

        static Rectangle ClientBounds(IntPtr hwnd, uint expectedPid) {
            uint actualPid;
            Rect client;
            Point origin = new Point();
            if (hwnd == IntPtr.Zero || !IsWindow(hwnd) || !IsWindowVisible(hwnd) ||
                IsIconic(hwnd) || GetWindowThreadProcessId(hwnd, out actualPid) == 0 ||
                actualPid != expectedPid || !GetClientRect(hwnd, out client) ||
                !ClientToScreen(hwnd, ref origin))
                throw new InvalidOperationException("Verified window unavailable.");
            int width = checked(client.Right - client.Left), height = checked(client.Bottom - client.Top);
            if (width <= 0 || height <= 0 || (long)width * height > 32000000)
                throw new InvalidOperationException("Invalid client bounds.");
            return new Rectangle(origin.X, origin.Y, width, height);
        }

        static bool HasContent(Bitmap panel) {
            // A successful Win32 call can still return a blank or nearly uniform
            // Chromium GPU surface. Test the cropped pixels, not the browser frame.
            int[] histogram = new int[256];
            int pixels = checked(panel.Width * panel.Height);
            int sentinel = 0;
            Rectangle rect = new Rectangle(0, 0, panel.Width, panel.Height);
            BitmapData data = panel.LockBits(rect, ImageLockMode.ReadOnly, PixelFormat.Format24bppRgb);
            try {
                byte[] row = new byte[checked(panel.Width * 3)];
                for (int y = 0; y < panel.Height; y++) {
                    Marshal.Copy(IntPtr.Add(data.Scan0, y * data.Stride), row, 0, row.Length);
                    for (int i = 0; i < row.Length; i += 3) {
                        int b = row[i], g = row[i + 1], r = row[i + 2];
                        if (r == 253 && g == 0 && b == 251) sentinel++;
                        histogram[(54 * r + 183 * g + 19 * b) >> 8]++;
                    }
                }
            } finally { panel.UnlockBits(data); }
            if (sentinel > Math.Max(4, pixels / 1000)) return false;
            int threshold = Math.Max(4, Math.Min(128, pixels / 1000));
            int low = 0, high = 255, sum = 0;
            while (low < 255 && (sum += histogram[low]) < threshold) low++;
            sum = 0;
            while (high > 0 && (sum += histogram[high]) < threshold) high--;
            return high - low >= 20;
        }

        public static Bitmap Capture(IntPtr hwnd, int pid, int left, int top, int right, int bottom) {
            if (pid <= 0 || right <= left || bottom <= top)
                throw new ArgumentException("Invalid process or panel bounds.");
            Rectangle screenPanel = new Rectangle(left, top, checked(right - left), checked(bottom - top));
            // UI Automation reports physical screen coordinates. Keep the HWND
            // client dimensions and screen origin in the same physical units.
            IntPtr previous = SetThreadDpiAwarenessContext(new IntPtr(-4));
            if (previous == IntPtr.Zero) throw new InvalidOperationException("Physical DPI context unavailable.");
            try {
                Rectangle client = ClientBounds(hwnd, (uint)pid);
                if (!client.Contains(screenPanel) || IsHungAppWindow(hwnd))
                    throw new InvalidOperationException("Panel is outside the client or the window is not responsive.");
                using (Bitmap window = new Bitmap(client.Width, client.Height, PixelFormat.Format32bppRgb)) {
                    using (Graphics graphics = Graphics.FromImage(window)) {
                        graphics.Clear(Color.FromArgb(253, 0, 251));
                        IntPtr dc = graphics.GetHdc();
                        try {
                            const uint PW_CLIENTONLY = 1, PW_RENDERFULLCONTENT = 2;
                            if (!PrintWindow(hwnd, dc, PW_CLIENTONLY | PW_RENDERFULLCONTENT))
                                throw new InvalidOperationException("Window rendering failed.");
                        } finally { graphics.ReleaseHdc(dc); }
                    }
                    if (ClientBounds(hwnd, (uint)pid) != client)
                        throw new InvalidOperationException("Window moved or resized during capture.");
                    Rectangle localPanel = new Rectangle(left - client.Left, top - client.Top,
                                                         screenPanel.Width, screenPanel.Height);
                    Bitmap panel = window.Clone(localPanel, PixelFormat.Format24bppRgb);
                    try {
                        if (!HasContent(panel)) throw new InvalidOperationException("Panel rendering was blank or incomplete.");
                        return panel;
                    } catch { panel.Dispose(); throw; }
                }
            } finally { SetThreadDpiAwarenessContext(previous); }
        }
    }
}
'@
    }

    return [TrFavoritesCapture.Native]::Capture($WindowHandle, $ExpectedProcessId, $Left, $Top, $Right, $Bottom)
}
