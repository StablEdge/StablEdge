// pc-control overlay: glowing screen edge, one click-through layered window per monitor. KEEP THIS FILE PURE ASCII.
// Everything except the drawn edge/glow pixels is alpha 0 (fully transparent, no backdrop, no outline).
// Session enter: fade in over enter_ms while the frame sweeps open from the four corners (sweep_ms);
// session exit: fade out over exit_ms, then hide. All durations come from the worker's view message.
using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Windows.Forms;

namespace PcOverlay {
  public class Edges {
    public const string RUN = "run", PAUSED = "paused", STOP = "stop", NONE = "none";
    readonly List<Layer> layers = new List<Layer>();
    readonly List<Rectangle> bounds = new List<Rectangle>();
    Style st;
    string mode = NONE;
    DateTime since = DateTime.UtcNow;
    double flashMs;
    DateTime enterAt = DateTime.MinValue, exitAt = DateTime.MinValue;
    double enterMs, sweepMs, exitMs, exitFrom = 1;
    readonly List<Bitmap> full = new List<Bitmap>();   // unclipped frames, kept only while sweeping

    public void SetStyle(Style s) { st = s; }

    bool AnyVisible() { foreach (var l in layers) if (l.Visible) return true; return false; }
    void DropFull() { foreach (var b in full) b.Dispose(); full.Clear(); }

    bool ScreensChanged() {
      var all = Screen.AllScreens;
      if (all.Length != bounds.Count) return true;
      for (int i = 0; i < all.Length; i++) if (all[i].Bounds != bounds[i]) return true;
      return false;
    }

    void Rebuild() {
      foreach (var l in layers) l.Dispose();
      layers.Clear(); bounds.Clear();
      foreach (var s in Screen.AllScreens) { layers.Add(new Layer(true)); bounds.Add(s.Bounds); }
    }

    public bool Excluded() {
      if (ScreensChanged()) Rebuild();
      foreach (var l in layers) if (!l.Excluded) return false;
      return layers.Count > 0;
    }

    // enter > 0 / sweep > 0: session enter transition; exit > 0 (with m == NONE): fade out instead of hiding at once
    public void Set(string m, double flash, double enter = 0, double sweep = 0, double exit = 0) {
      if (st == null) return;
      bool entering = enter > 0 || sweep > 0;
      if (m == mode && m != STOP && !entering && !ScreensChanged()) return;
      DropFull(); enterAt = DateTime.MinValue;
      if (m == NONE) {
        bool fade = exit > 0 && AnyVisible() && mode != NONE;
        mode = NONE; since = DateTime.UtcNow;
        if (fade) { exitAt = DateTime.UtcNow; exitMs = exit; exitFrom = layers.Count > 0 ? layers[0].Opacity : 1; return; }
        if (exitAt != DateTime.MinValue && exit > 0) return;   // already fading out
        exitAt = DateTime.MinValue;
        foreach (var l in layers) l.Hide();
        return;
      }
      mode = m; since = DateTime.UtcNow; flashMs = flash; exitAt = DateTime.MinValue;
      if (entering) { enterAt = DateTime.UtcNow; enterMs = enter; sweepMs = sweep; }
      if (ScreensChanged()) Rebuild();
      for (int i = 0; i < layers.Count; i++) {
        var b = bounds[i];
        double scale = Native.ScaleAt(b.X + b.Width / 2, b.Y + b.Height / 2);
        var bmp = Render(b.Width, b.Height, scale);
        layers[i].Opacity = enter > 0 ? 0 : 1;
        if (sweep > 0) { full.Add(bmp); layers[i].Show(Sweep(bmp, 0), b.X, b.Y); }
        else layers[i].Show(bmp, b.X, b.Y);
      }
    }

    public bool Animating { get { return mode == RUN || mode == STOP || enterAt != DateTime.MinValue || exitAt != DateTime.MinValue; } }

    // per-frame opacity: breathing while running, keyframed red flash on stop (then hidden),
    // multiplied by the enter fade; exit fade from the opacity at exit time down to 0
    public void Tick() {
      if (st == null || !Animating) return;
      var now = DateTime.UtcNow;
      if (exitAt != DateTime.MinValue) {
        double et = exitMs > 0 ? Anim.Clamp01((now - exitAt).TotalMilliseconds / exitMs) : 1;
        if (et >= 1) { exitAt = DateTime.MinValue; foreach (var l in layers) l.Hide(); return; }
        foreach (var l in layers) l.Opacity = exitFrom * (1 - et);
        return;
      }
      double ms = (now - since).TotalMilliseconds;
      double a = 1;
      if (mode == RUN) a = Anim.Breathe(ms, st.N("breathe_ms"), st.N("breathe_min_alpha"));
      else if (mode == STOP) {
        double dur = flashMs > 0 ? flashMs : st.N("stop_flash_ms");
        if (ms >= dur) { Set(NONE, 0); return; }
        a = Anim.Keys(st.Arr("stop_flash_times"), st.Arr("stop_flash_keys"), ms / dur);
      }
      if (enterAt != DateTime.MinValue) {
        double em = (now - enterAt).TotalMilliseconds;
        if (enterMs > 0) a *= Anim.Clamp01(em / enterMs);
        if (full.Count > 0) {
          double sw = sweepMs > 0 ? Anim.Clamp01(em / sweepMs) : 1;
          for (int i = 0; i < full.Count && i < layers.Count; i++) {
            if (sw >= 1) layers[i].Show(full[i], bounds[i].X, bounds[i].Y);   // layer takes ownership
            else layers[i].Show(Sweep(full[i], sw), bounds[i].X, bounds[i].Y);
          }
          if (sw >= 1) full.Clear();
        }
        if (em >= Math.Max(enterMs, sweepMs)) enterAt = DateTime.MinValue;
      }
      foreach (var l in layers) l.Opacity = a;
    }

    // frame revealed from the four corners towards the middle of every side: t = 0 nothing, t = 1 everything
    static Bitmap Sweep(Bitmap src, double t) {
      double e = 1 - Math.Pow(1 - Anim.Clamp01(t), 3);   // ease-out
      int w = src.Width, h = src.Height;
      int cw = (int)Math.Ceiling(w / 2.0 * e), ch = (int)Math.Ceiling(h / 2.0 * e);
      var bmp = new Bitmap(w, h, System.Drawing.Imaging.PixelFormat.Format32bppPArgb);
      if (cw <= 0 || ch <= 0) return bmp;
      using (var g = Graphics.FromImage(bmp)) {
        g.Clear(Color.Transparent);
        g.CompositingMode = CompositingMode.SourceCopy;
        foreach (var r in new Rectangle[] { new Rectangle(0, 0, cw, ch), new Rectangle(w - cw, 0, cw, ch),
                                            new Rectangle(0, h - ch, cw, ch), new Rectangle(w - cw, h - ch, cw, ch) })
          g.DrawImage(src, r, r, GraphicsUnit.Pixel);
      }
      return bmp;
    }

    Bitmap Render(int w, int h, double scale) {
      var bmp = new Bitmap(w, h, System.Drawing.Imaging.PixelFormat.Format32bppPArgb);
      using (var g = Paint.Begin(bmp)) {
        g.SmoothingMode = SmoothingMode.None;
        bool stop = mode == STOP, paused = mode == PAUSED;
        string color = stop ? "stop" : "glow";
        float blur = st.Px(paused ? "paused_glow_blur" : "edge_glow_blur", scale);
        float spread = st.Px(paused ? "paused_glow_spread" : "edge_glow_spread", scale);
        double glowA = paused ? st.N("paused_glow_alpha") : stop ? st.N("edge_stop_glow_alpha") : st.N("edge_glow_alpha");
        Glow(g, color, w, h, spread, blur, glowA);
        if (paused) Dashed(g, w, h, scale);
        else {
          float t = Math.Max(1, st.Px("edge_width", scale));
          using (var b = new SolidBrush(st.C(color, st.N("edge_alpha")))) Paint.Frame(g, b, 0, t, w, h);
        }
      }
      return bmp;
    }

    // inset glow: solid for `spread` px, then a smooth falloff over `blur` px (approximates CSS inset box-shadow)
    void Glow(Graphics g, string color, int w, int h, float spread, float blur, double alpha) {
      int total = (int)Math.Ceiling(spread + blur);
      double falloff = st.N("edge_glow_falloff");
      for (int d = 0; d < total && 2 * d < Math.Min(w, h); d++) {
        double t = d < spread ? 0 : (d - spread) / Math.Max(1.0, blur);
        double a = alpha * Math.Pow(1 - Anim.Clamp01(t), falloff);
        if (a <= 0) continue;
        using (var b = new SolidBrush(st.C(color, a))) Paint.Frame(g, b, d, 1, w, h);
      }
    }

    void Dashed(Graphics g, int w, int h, double scale) {
      float t = Math.Max(1, st.Px("paused_dash_width", scale));
      using (var pen = new Pen(st.C("glow", st.N("paused_dash_alpha")), t)) {
        // DashPattern is in units of pen width
        pen.DashPattern = new float[] { (float)st.N("paused_dash_on"), (float)st.N("paused_dash_off") };
        g.DrawRectangle(pen, t / 2, t / 2, w - t, h - t);
      }
    }

    public void Dispose() { DropFull(); foreach (var l in layers) l.Dispose(); layers.Clear(); bounds.Clear(); }
  }
}
