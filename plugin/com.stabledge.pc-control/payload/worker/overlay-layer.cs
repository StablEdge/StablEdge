// pc-control overlay: style table (sent by the worker) and the layered-window wrapper. KEEP THIS FILE PURE ASCII.
using System;
using System.Collections.Generic;
using System.Drawing;
using System.Windows.Forms;

namespace PcOverlay {
  public delegate bool MsgHandler(ref Message m);

  // every size/colour/duration comes from overlay-style.mjs; sizes are 96-DPI logical px
  public class Style {
    readonly Dictionary<string, object> d;
    public Style(Dictionary<string, object> src) { d = src ?? new Dictionary<string, object>(); }
    public double N(string k) { return Io.Num(Io.Get(d, k), 0); }
    public float Px(string k, double scale) { return (float)(N(k) * scale); }
    public string S(string k) { return Io.Str(d, k); }
    public double[] Arr(string k) { return Io.Nums(Io.Get(d, k)) ?? new double[0]; }
    public Color C(string k, double alpha) {
      var a = Arr(k);
      if (a.Length < 3) return Color.FromArgb(Paint.A(alpha), 0, 0, 0);
      return Color.FromArgb(Paint.A(alpha), (int)a[0], (int)a[1], (int)a[2]);
    }
    public Font F(double sizeLogical, double scale, FontStyle fs) {
      float px = (float)(sizeLogical * scale);
      try {
        var f = new Font(S("font_family"), px, fs, GraphicsUnit.Pixel);
        if (f.Name == S("font_family")) return f;
        f.Dispose();
      } catch {}
      return new Font(S("font_fallback"), px, fs, GraphicsUnit.Pixel);
    }
  }

  // one top-most layered popup. clickThrough=true adds WS_EX_TRANSPARENT (mouse passes through).
  // Never activates (WS_EX_NOACTIVATE + MA_NOACTIVATE), never in the taskbar (WS_EX_TOOLWINDOW),
  // excluded from capture when WDA_EXCLUDEFROMCAPTURE is supported.
  public class Layer : NativeWindow {
    const int WS_POPUP = unchecked((int)0x80000000);
    const int SW_HIDE = 0, SW_SHOWNOACTIVATE = 4;
    [System.Runtime.InteropServices.DllImport("user32.dll")] static extern bool ShowWindow(IntPtr h, int cmd);

    public static readonly List<Layer> All = new List<Layer>();
    public static bool CaptureHidden;
    public readonly bool Excluded;
    public MsgHandler OnMsg;
    public int X, Y, W, H;
    public bool Visible;
    double opacity = 1.0;
    Bitmap bmp;

    public Layer(bool clickThrough) {
      var cp = new CreateParams();
      cp.Caption = "";
      cp.Style = WS_POPUP;
      cp.ExStyle = Native.WS_EX_LAYERED | Native.WS_EX_TOPMOST | Native.WS_EX_TOOLWINDOW | Native.WS_EX_NOACTIVATE |
                   (clickThrough ? Native.WS_EX_TRANSPARENT : 0);
      CreateHandle(cp);
      Excluded = Native.Exclude(Handle);
      All.Add(this);
    }

    byte Effective() { return CaptureHidden ? (byte)0 : (byte)Paint.A(opacity); }

    // takes ownership of b
    public void Show(Bitmap b, int x, int y) {
      if (bmp != null && bmp != b) bmp.Dispose();
      bmp = b; X = x; Y = y; W = b.Width; H = b.Height;
      ApplyCapturable();
      Native.Push(Handle, b, x, y, Effective());
      if (!Visible) { ShowWindow(Handle, SW_SHOWNOACTIVATE); Visible = true; }
      Native.Topmost(Handle);
    }

    public void MoveTo(int x, int y) { X = x; Y = y; Native.MoveTo(Handle, x, y); }

    public double Opacity {
      get { return opacity; }
      set {
        double v = Math.Max(0, Math.Min(1, value));
        if (Math.Abs(v - opacity) < double.Epsilon && Visible) return;
        opacity = v;
        if (Visible) Native.SetAlpha(Handle, Effective());
      }
    }

    public void Hide() {
      if (!Visible) return;
      ShowWindow(Handle, SW_HIDE); Visible = false;
      if (bmp != null) { bmp.Dispose(); bmp = null; }
    }

    public void Refresh() { if (Visible) Native.SetAlpha(Handle, Effective()); }

    // screenshot fallback when WDA_EXCLUDEFROMCAPTURE is unavailable: hide everything, flush DWM, ack
    public static void SetCaptureHidden(bool hidden) {
      CaptureHidden = hidden;
      foreach (var l in All) l.Refresh();
      Native.Flush();
    }

    // tests only (init.capturable): make the overlay visible to screenshots so its pixels can be inspected
    public static bool Capturable;
    public void ApplyCapturable() { if (Capturable) Native.Include(Handle); }

    public static bool AllExcluded() {
      foreach (var l in All) if (!l.Excluded) return false;
      return All.Count > 0;
    }

    protected override void WndProc(ref Message m) {
      if (m.Msg == Native.WM_MOUSEACTIVATE) { m.Result = new IntPtr(Native.MA_NOACTIVATE); return; }
      if (OnMsg != null && OnMsg(ref m)) return;
      base.WndProc(ref m);
    }

    public void Dispose() {
      Hide();
      All.Remove(this);
      DestroyHandle();
    }
  }

  // time helpers shared by the animations
  public static class Anim {
    public static double Clamp01(double v) { return v < 0 ? 0 : v > 1 ? 1 : v; }
    public static double Lerp(double a, double b, double t) { return a + (b - a) * t; }
    // keyframes: values at times (both 0..1 normalised); linear in between
    public static double Keys(double[] times, double[] vals, double t) {
      if (vals.Length == 0) return 1;
      if (times.Length != vals.Length || t <= times[0]) return vals[0];
      for (int i = 1; i < times.Length; i++) {
        if (t <= times[i]) {
          double span = times[i] - times[i - 1];
          return Lerp(vals[i - 1], vals[i], span <= 0 ? 1 : (t - times[i - 1]) / span);
        }
      }
      return vals[vals.Length - 1];
    }
    // ease-in-out breathing: 1 at the start of a period, minAlpha half way
    public static double Breathe(double elapsedMs, double periodMs, double minAlpha) {
      if (periodMs <= 0) return 1;
      double ph = (elapsedMs % periodMs) / periodMs;
      return 1 - (1 - minAlpha) * (0.5 - 0.5 * Math.Cos(2 * Math.PI * ph));
    }
  }
}
