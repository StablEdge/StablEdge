// pc-control overlay: cursor follow layer. KEEP THIS FILE PURE ASCII.
// While a control session is active (view.follow == true) one click-through layered window tracks the REAL
// cursor: GetCursorPos every follow.interval_ms, an enlarged arrow (tip exactly on the hotspot) drawn over the
// system cursor, plus a highlight ring; agent clicks add a ripple (same ripple_* style keys as the agent cursor).
// The system cursor itself is never touched: no cursor replacement API, no cursor-size system parameter,
// no registry writes. The layer is a plain Layer(true): WS_EX_LAYERED | WS_EX_TRANSPARENT (mouse passes
// through) | WS_EX_TOPMOST | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE, excluded from capture (WDA_EXCLUDEFROMCAPTURE).
// Per-monitor DPI: the process is per-monitor-v2 aware, so GetCursorPos and window positions are physical
// pixels on every monitor; the bitmap is re-rendered with the DPI scale of the monitor under the cursor.
using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Runtime.InteropServices;

namespace PcOverlay {
  public class Follow {
    const int GWL_EXSTYLE = -20;
    [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr h, int index);

    // follow config keys (sent in init.follow); MUST match overlay-session-constants.mjs FOLLOW_CONFIG
    const string K_INTERVAL = "interval_ms", K_SCALE = "scale", K_USER = "user", K_LINGER = "linger_ms";

    readonly Layer layer = new Layer(true);
    readonly System.Windows.Forms.Timer timer = new System.Windows.Forms.Timer();
    Style st;
    double cursorScale, lingerMs;
    bool followUser;
    bool active;                       // session running / waiting
    DateTime agentAt = DateTime.MinValue, rippleAt = DateTime.MinValue;
    DateTime enterAt = DateTime.MinValue, exitAt = DateTime.MinValue;
    double enterMs, exitMs;
    int lastX = int.MinValue, lastY = int.MinValue;
    double lastScale;
    bool rippleDrawn;
    int originX, originY;              // hotspot offset inside the bitmap

    public Follow() { timer.Tick += (s, e) => Tick(); }

    public bool Excluded { get { return layer.Excluded; } }

    // true when the window really carries WS_EX_TRANSPARENT (mouse click-through); checked once at init
    public bool ClickThrough { get { return (GetWindowLong(layer.Handle, GWL_EXSTYLE) & Native.WS_EX_TRANSPARENT) != 0; } }

    public void Configure(Style s, Dictionary<string, object> cfg) {
      st = s;
      int interval = (int)Io.Num(Io.Get(cfg, K_INTERVAL), 0);
      cursorScale = Io.Num(Io.Get(cfg, K_SCALE), 0);
      followUser = Io.Bool(cfg, K_USER);
      lingerMs = Io.Num(Io.Get(cfg, K_LINGER), 0);
      if (interval > 0) timer.Interval = interval;
    }

    bool Configured { get { return st != null && cursorScale > 0 && timer.Interval > 0; } }

    // on: session running / waiting; enter: fade-in ms when the layer appears; exit: fade-out ms (0 = hide now)
    public void SetActive(bool on, double enter, double exit) {
      if (!Configured) return;
      if (on) {
        bool wasOff = !active || exitAt != DateTime.MinValue;
        active = true; exitAt = DateTime.MinValue;
        if (wasOff && enter > 0) { enterAt = DateTime.UtcNow; enterMs = enter; }
        else if (wasOff) enterAt = DateTime.MinValue;
        if (wasOff && !layer.Visible) layer.Opacity = enterAt == DateTime.MinValue ? 1 : 0;
        timer.Start(); Tick();
        return;
      }
      if (!active && exitAt == DateTime.MinValue) return;
      active = false; enterAt = DateTime.MinValue;
      if (exit > 0 && layer.Visible) { exitAt = DateTime.UtcNow; exitMs = exit; timer.Start(); return; }
      Stop();
    }

    // the agent moved the mouse (pc.click / move / drag ...): keeps the layer up when not following the user
    public void Agent(bool click) {
      agentAt = DateTime.UtcNow;
      if (click) rippleAt = agentAt;
      if (active) Tick();
    }

    void Stop() {
      timer.Stop(); exitAt = DateTime.MinValue;
      layer.Hide(); lastX = int.MinValue; rippleDrawn = false;
    }

    bool Wanted(DateTime now) {
      if (followUser) return true;
      return lingerMs > 0 && (now - agentAt).TotalMilliseconds < lingerMs;
    }

    bool Rippling(DateTime now) {
      double d = st.N("ripple_ms");
      return d > 0 && (now - rippleAt).TotalMilliseconds < d;
    }

    void Tick() {
      if (!Configured) { Stop(); return; }
      var now = DateTime.UtcNow;
      double alpha = 1;
      if (exitAt != DateTime.MinValue) {
        double t = exitMs > 0 ? Anim.Clamp01((now - exitAt).TotalMilliseconds / exitMs) : 1;
        if (t >= 1) { Stop(); return; }
        layer.Opacity = 1 - t;
        return;   // keep the last position while fading out
      }
      if (!active) { Stop(); return; }
      if (!Wanted(now)) { if (layer.Visible) { layer.Hide(); lastX = int.MinValue; } return; }
      if (enterAt != DateTime.MinValue) {
        alpha = enterMs > 0 ? Anim.Clamp01((now - enterAt).TotalMilliseconds / enterMs) : 1;
        if (alpha >= 1) enterAt = DateTime.MinValue;
      }
      Native.POINT p;
      if (!Native.GetCursorPos(out p)) return;   // secure desktop / lock screen: keep the last frame
      double scale = Native.ScaleAt(p.X, p.Y);
      bool rip = Rippling(now);
      // re-render only when the monitor DPI changed or a ripple frame is due; otherwise just move the window
      if (!layer.Visible || rip || rippleDrawn || Math.Abs(scale - lastScale) > double.Epsilon) {
        var bmp = Render(scale, now, rip);
        rippleDrawn = rip; lastScale = scale;
        layer.Opacity = alpha;
        layer.Show(bmp, p.X - originX, p.Y - originY);
      } else {
        if (p.X != lastX || p.Y != lastY) layer.MoveTo(p.X - originX, p.Y - originY);
        layer.Opacity = alpha;
      }
      lastX = p.X; lastY = p.Y;
    }

    // arrow outline in 96-DPI px relative to the tip, scaled by DPI and the cursor scale
    PointF[] Arrow(double scale) {
      var a = st.Arr("follow_arrow");
      int n = a.Length / 2;
      var pts = new PointF[n];
      float k = (float)(scale * cursorScale);
      for (int i = 0; i < n; i++) pts[i] = new PointF((float)a[2 * i] * k, (float)a[2 * i + 1] * k);
      return pts;
    }

    Bitmap Render(double scale, DateTime now, bool rip) {
      var arrow = Arrow(scale);
      float ring = st.Px("follow_ring", scale), pad = st.Px("follow_pad", scale);
      float stroke = st.Px("follow_arrow_stroke_width", scale);
      float ripMax = ring * (float)Math.Max(1, st.N("ripple_to"));
      float half = Math.Max(ring, ripMax) / 2 + pad + stroke;
      float maxX = 0, maxY = 0;
      foreach (var q in arrow) { maxX = Math.Max(maxX, q.X); maxY = Math.Max(maxY, q.Y); }
      int ox = (int)Math.Ceiling(half), oy = (int)Math.Ceiling(half);
      int W = (int)Math.Ceiling(ox + Math.Max(half, maxX + stroke + pad));
      int H = (int)Math.Ceiling(oy + Math.Max(half, maxY + stroke + pad));
      originX = ox; originY = oy;
      var bmp = new Bitmap(Math.Max(1, W), Math.Max(1, H), System.Drawing.Imaging.PixelFormat.Format32bppPArgb);
      using (var g = Paint.Begin(bmp)) {
        var hr = new RectangleF(ox - ring / 2, oy - ring / 2, ring, ring);
        using (var b = new SolidBrush(st.C("glow", st.N("follow_ring_fill_alpha")))) g.FillEllipse(b, hr);
        using (var pen = new Pen(st.C("glow", st.N("follow_ring_alpha")), st.Px("follow_ring_width", scale))) g.DrawEllipse(pen, hr);
        if (rip) {
          double t = Anim.Clamp01((now - rippleAt).TotalMilliseconds / st.N("ripple_ms"));
          float d = ring * (float)Anim.Lerp(st.N("ripple_from"), st.N("ripple_to"), t);
          using (var pen = new Pen(st.C("glow", 1 - t), st.Px("target_width", scale))) g.DrawEllipse(pen, ox - d / 2, oy - d / 2, d, d);
        }
        if (arrow.Length >= 3) {
          var pts = new PointF[arrow.Length];
          for (int i = 0; i < arrow.Length; i++) pts[i] = new PointF(arrow[i].X + ox, arrow[i].Y + oy);
          using (var path = new GraphicsPath()) {
            path.AddPolygon(pts);
            using (var b = new SolidBrush(st.C("follow_arrow_fill", 1))) g.FillPath(b, path);
            using (var pen = new Pen(st.C("follow_arrow_stroke", 1), stroke)) { pen.LineJoin = LineJoin.Round; g.DrawPath(pen, path); }
          }
        }
      }
      return bmp;
    }

    public void Dispose() { timer.Stop(); timer.Dispose(); layer.Dispose(); }
  }
}
