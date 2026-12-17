// pc-control overlay: Win32 interop, NDJSON I/O and drawing helpers. KEEP THIS FILE PURE ASCII.
// All user-visible text arrives from the worker as JSON (\uXXXX escapes), never as literals here.
using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Globalization;
using System.Runtime.InteropServices;
using System.Web.Script.Serialization;

namespace PcOverlay {
  public static class Native {
    public const int WS_EX_LAYERED = 0x00080000;
    public const int WS_EX_TRANSPARENT = 0x00000020;   // mouse click-through
    public const int WS_EX_TOPMOST = 0x00000008;
    public const int WS_EX_TOOLWINDOW = 0x00000080;
    public const int WS_EX_NOACTIVATE = 0x08000000;    // never steals focus
    public const uint WDA_EXCLUDEFROMCAPTURE = 0x00000011; // Win10 2004+: invisible to screen capture
    public const int WM_MOUSEACTIVATE = 0x0021;
    public const int MA_NOACTIVATE = 3;
    public const int WM_HOTKEY = 0x0312;
    public const int WM_MOUSEMOVE = 0x0200;
    public const int WM_LBUTTONDOWN = 0x0201;
    public const int WM_LBUTTONUP = 0x0202;
    public const int WM_MOUSELEAVE = 0x02A3;
    public const uint MOD_NOREPEAT = 0x4000;
    public const int IMO_INJECTED = 0x2;               // INPUT_MESSAGE_ORIGIN_ID: came from SendInput
    public const uint TME_LEAVE = 0x2;
    public const int BASE_DPI = 96;
    const int ULW_ALPHA = 2;
    const byte AC_SRC_ALPHA = 1;
    const uint SWP_NOSIZE = 0x1, SWP_NOMOVE = 0x2, SWP_NOACTIVATE = 0x10;
    const uint MONITOR_DEFAULTTONEAREST = 2;
    const int MDT_EFFECTIVE_DPI = 0;
    static readonly IntPtr HWND_TOPMOST = new IntPtr(-1);
    static readonly IntPtr DPI_PER_MONITOR_V2 = new IntPtr(-4);

    [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X, Y; }
    [StructLayout(LayoutKind.Sequential)] struct SIZE { public int W, H; }
    [StructLayout(LayoutKind.Sequential, Pack = 1)] struct BLENDFUNCTION { public byte Op, Flags, Alpha, Format; }
    [StructLayout(LayoutKind.Sequential)] struct INPUT_MESSAGE_SOURCE { public int DeviceType, OriginId; }
    [StructLayout(LayoutKind.Sequential)] public struct TRACKMOUSEEVENT { public int Size; public uint Flags; public IntPtr Hwnd; public uint Hover; }

    [DllImport("user32.dll")] static extern bool UpdateLayeredWindow(IntPtr h, IntPtr dst, ref POINT pt, ref SIZE sz, IntPtr src, ref POINT srcPt, int key, ref BLENDFUNCTION bf, int flags);
    [DllImport("user32.dll", EntryPoint = "UpdateLayeredWindow")] static extern bool UpdateLayeredAlpha(IntPtr h, IntPtr dst, IntPtr pt, IntPtr sz, IntPtr src, IntPtr srcPt, int key, ref BLENDFUNCTION bf, int flags);
    [DllImport("user32.dll")] static extern IntPtr GetDC(IntPtr h);
    [DllImport("user32.dll")] static extern int ReleaseDC(IntPtr h, IntPtr dc);
    [DllImport("gdi32.dll")] static extern IntPtr CreateCompatibleDC(IntPtr dc);
    [DllImport("gdi32.dll")] static extern bool DeleteDC(IntPtr dc);
    [DllImport("gdi32.dll")] static extern IntPtr SelectObject(IntPtr dc, IntPtr o);
    [DllImport("gdi32.dll")] static extern bool DeleteObject(IntPtr o);
    [DllImport("user32.dll", SetLastError = true)] static extern bool SetWindowDisplayAffinity(IntPtr h, uint a);
    [DllImport("user32.dll", SetLastError = true)] static extern bool RegisterHotKey(IntPtr h, int id, uint mods, uint vk);
    [DllImport("user32.dll")] public static extern bool UnregisterHotKey(IntPtr h, int id);
    [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int w, int hh, uint f);
    [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr v);
    [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
    [DllImport("user32.dll")] static extern IntPtr MonitorFromPoint(POINT p, uint f);
    [DllImport("shcore.dll")] static extern int GetDpiForMonitor(IntPtr m, int t, out uint x, out uint y);
    [DllImport("user32.dll")] static extern bool GetCurrentInputMessageSource(out INPUT_MESSAGE_SOURCE s);
    [DllImport("user32.dll")] public static extern bool TrackMouseEvent(ref TRACKMOUSEEVENT t);
    [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT p);
    [DllImport("dwmapi.dll")] static extern int DwmFlush();

    public static void InitDpi() {
      try { if (SetProcessDpiAwarenessContext(DPI_PER_MONITOR_V2)) return; } catch {}
      try { SetProcessDPIAware(); } catch {}
    }

    // effective DPI scale of the monitor nearest to (x, y); every monitor uses its own DPI
    public static double ScaleAt(int x, int y) {
      try {
        var p = new POINT(); p.X = x; p.Y = y;
        uint dx, dy;
        if (GetDpiForMonitor(MonitorFromPoint(p, MONITOR_DEFAULTTONEAREST), MDT_EFFECTIVE_DPI, out dx, out dy) == 0 && dx > 0)
          return dx / (double)BASE_DPI;
      } catch {}
      return 1.0;
    }

    public static bool Exclude(IntPtr h) {
      try { return SetWindowDisplayAffinity(h, WDA_EXCLUDEFROMCAPTURE); } catch { return false; }
    }

    const uint WDA_NONE = 0;
    public static void Include(IntPtr h) { try { SetWindowDisplayAffinity(h, WDA_NONE); } catch {} }

    public static string Hotkey(IntPtr h, int id, uint mods, uint vk) {
      try { return RegisterHotKey(h, id, mods | MOD_NOREPEAT, vk) ? null : ("win32 error " + Marshal.GetLastWin32Error()); }
      catch (Exception e) { return e.Message; }
    }

    // mouse messages synthesized by SendInput (the agent) must never operate the control bar
    public static bool Injected() {
      try { INPUT_MESSAGE_SOURCE s; return GetCurrentInputMessageSource(out s) && s.OriginId == IMO_INJECTED; } catch { return false; }
    }

    public static void Flush() { try { DwmFlush(); } catch {} }

    public static void Topmost(IntPtr h) { SetWindowPos(h, HWND_TOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE); }

    public static void MoveTo(IntPtr h, int x, int y) { SetWindowPos(h, HWND_TOPMOST, x, y, 0, 0, SWP_NOSIZE | SWP_NOACTIVATE); }

    // per-pixel alpha: transparent pixels stay fully transparent (no backdrop, no border)
    public static void Push(IntPtr h, Bitmap bmp, int x, int y, byte alpha) {
      IntPtr screen = GetDC(IntPtr.Zero), mem = CreateCompatibleDC(screen), hb = IntPtr.Zero, old = IntPtr.Zero;
      try {
        hb = bmp.GetHbitmap(Color.FromArgb(0)); old = SelectObject(mem, hb);
        var sz = new SIZE(); sz.W = bmp.Width; sz.H = bmp.Height;
        var dst = new POINT(); dst.X = x; dst.Y = y;
        var src = new POINT();
        var bf = Blend(alpha);
        UpdateLayeredWindow(h, screen, ref dst, ref sz, mem, ref src, 0, ref bf, ULW_ALPHA);
      } finally {
        if (old != IntPtr.Zero) SelectObject(mem, old);
        if (hb != IntPtr.Zero) DeleteObject(hb);
        DeleteDC(mem); ReleaseDC(IntPtr.Zero, screen);
      }
    }

    // opacity-only update (breathing / fades) without re-rendering the bitmap
    public static void SetAlpha(IntPtr h, byte alpha) {
      var bf = Blend(alpha);
      UpdateLayeredAlpha(h, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero, 0, ref bf, ULW_ALPHA);
    }

    static BLENDFUNCTION Blend(byte alpha) {
      var bf = new BLENDFUNCTION(); bf.Op = 0; bf.Flags = 0; bf.Alpha = alpha; bf.Format = AC_SRC_ALPHA; return bf;
    }
  }

  // one JSON object per line; worker -> overlay on stdin, overlay -> worker on stdout
  public static class Io {
    static readonly object Gate = new object();
    static readonly JavaScriptSerializer Ser = new JavaScriptSerializer();

    public static Dictionary<string, object> Parse(string line) { return Ser.DeserializeObject(line) as Dictionary<string, object>; }

    public static void Emit(Dictionary<string, object> m) {
      string s = Ser.Serialize(m);
      lock (Gate) { Console.Out.WriteLine(s); Console.Out.Flush(); }
    }

    public static Dictionary<string, object> Ev(string ev) { var m = new Dictionary<string, object>(); m["ev"] = ev; return m; }

    public static object Get(Dictionary<string, object> m, string k) { object v; return m != null && m.TryGetValue(k, out v) ? v : null; }
    public static string Str(Dictionary<string, object> m, string k) { var v = Get(m, k); return v == null ? "" : Convert.ToString(v, CultureInfo.InvariantCulture); }
    public static bool Bool(Dictionary<string, object> m, string k) { var v = Get(m, k); return v is bool && (bool)v; }
    public static Dictionary<string, object> Obj(Dictionary<string, object> m, string k) { return Get(m, k) as Dictionary<string, object>; }

    public static double Num(object v, double d) {
      if (v == null) return d;
      try { return Convert.ToDouble(v, CultureInfo.InvariantCulture); } catch { return d; }
    }

    public static double[] Nums(object v) {
      var a = v as object[]; if (a == null) return null;
      var r = new double[a.Length];
      for (int i = 0; i < a.Length; i++) r[i] = Num(a[i], 0);
      return r;
    }
  }

  public static class Paint {
    public const int OPAQUE = 255;

    public static int A(double a) { return Math.Max(0, Math.Min(OPAQUE, (int)Math.Round(a * OPAQUE))); }

    public static Graphics Begin(Bitmap bmp) {
      var g = Graphics.FromImage(bmp);
      g.SmoothingMode = SmoothingMode.AntiAlias;
      g.PixelOffsetMode = PixelOffsetMode.HighQuality;
      // grayscale AA: ClearType needs an opaque backdrop and leaves colour fringes on alpha pixels
      g.TextRenderingHint = System.Drawing.Text.TextRenderingHint.AntiAliasGridFit;
      g.Clear(Color.Transparent);
      return g;
    }

    public static GraphicsPath Round(RectangleF r, float rad) {
      var p = new GraphicsPath();
      float d = Math.Min(rad * 2, Math.Min(r.Width, r.Height));
      if (d <= 0) { p.AddRectangle(r); return p; }
      p.AddArc(r.X, r.Y, d, d, 180, 90);
      p.AddArc(r.Right - d, r.Y, d, d, 270, 90);
      p.AddArc(r.Right - d, r.Bottom - d, d, d, 0, 90);
      p.AddArc(r.X, r.Bottom - d, d, d, 90, 90);
      p.CloseFigure();
      return p;
    }

    public static void FillRound(Graphics g, Color c, RectangleF r, float rad) {
      using (var p = Round(r, rad)) using (var b = new SolidBrush(c)) g.FillPath(b, p);
    }

    // four bands of a rectangular frame, inset px from the outside, t px thick
    public static void Frame(Graphics g, Brush b, float inset, float t, float w, float h) {
      g.FillRectangle(b, inset, inset, w - 2 * inset, t);
      g.FillRectangle(b, inset, h - inset - t, w - 2 * inset, t);
      g.FillRectangle(b, inset, inset + t, t, h - 2 * inset - 2 * t);
      g.FillRectangle(b, w - inset - t, inset + t, t, h - 2 * inset - 2 * t);
    }
  }
}
