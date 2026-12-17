// pc-control overlay: agent cursor (halo + label + click ripple) and target highlight. KEEP THIS FILE PURE ASCII.
// Both are click-through layered windows; the target falls back to a crosshair ring when no control box is known.
using System;
using System.Collections.Generic;
using System.Drawing;

namespace PcOverlay {
  public class Cursor {
    public const string RUN = "run", DIM = "dim", STOP = "stop", NONE = "none";
    readonly Layer layer = new Layer(true);
    Style st;
    string mode = NONE, label = "";
    double fromX, fromY, toX, toY;
    bool placed;
    DateTime moveAt = DateTime.MinValue, rippleAt = DateTime.MinValue;

    public bool Excluded { get { return layer.Excluded; } }
    public void SetStyle(Style s) { st = s; }

    public void SetMode(string m, string lbl) {
      mode = m; label = lbl ?? "";
      if (m == NONE || !placed) { layer.Hide(); return; }
      Render();
    }

    public void MoveTo(double x, double y, bool click) {
      var p = Pos();
      fromX = placed ? p.X : x; fromY = placed ? p.Y : y; toX = x; toY = y; placed = true;
      moveAt = DateTime.UtcNow;
      if (click) rippleAt = DateTime.UtcNow;
      if (mode != NONE) Render();
    }

    PointF Pos() {
      if (st == null) return new PointF((float)toX, (float)toY);
      double dur = st.N("cursor_move_ms");
      double t = dur > 0 ? Anim.Clamp01((DateTime.UtcNow - moveAt).TotalMilliseconds / dur) : 1;
      t = 1 - Math.Pow(1 - t, 3);   // ease-out
      return new PointF((float)Anim.Lerp(fromX, toX, t), (float)Anim.Lerp(fromY, toY, t));
    }

    public bool Animating {
      get {
        if (st == null || mode == NONE) return false;
        double ms = (DateTime.UtcNow - moveAt).TotalMilliseconds, rip = (DateTime.UtcNow - rippleAt).TotalMilliseconds;
        return ms < st.N("cursor_move_ms") || rip < st.N("ripple_ms");
      }
    }

    public void Tick() { if (Animating) Render(); }

    void Render() {
      if (st == null || mode == NONE || !placed) return;
      var p = Pos();
      double scale = Native.ScaleAt((int)p.X, (int)p.Y);
      float halo = st.Px("cursor_halo", scale), maxRip = halo * (float)st.N("ripple_to");
      using (var f = st.F(st.N("cursor_label_size"), scale, FontStyle.Bold))
      using (var probe = new Bitmap(1, 1))
      using (var mg = Graphics.FromImage(probe)) {
        var fmt = StringFormat.GenericTypographic;
        SizeF ts = string.IsNullOrEmpty(label) ? SizeF.Empty : mg.MeasureString(label, f, PointF.Empty, fmt);
        float lx = st.Px("cursor_label_dx", scale), ly = st.Px("cursor_label_dy", scale);
        float px = st.Px("cursor_label_pad_x", scale), py = st.Px("cursor_label_pad_y", scale);
        float lw = ts.Width + 2 * px, lh = f.GetHeight() + 2 * py;
        float half = Math.Max(maxRip, halo) / 2 + 2;
        int W = (int)Math.Ceiling(half + Math.Max(half, lx + lw + 2)), H = (int)Math.Ceiling(half + Math.Max(half, ly + lh + 2));
        float cx = half, cy = half;
        var bmp = new Bitmap(W, H, System.Drawing.Imaging.PixelFormat.Format32bppPArgb);
        double dim = mode == DIM ? st.N("cursor_dim_alpha") : 1;
        string color = mode == STOP ? "stop" : "glow";
        using (var g = Paint.Begin(bmp)) {
          var hr = new RectangleF(cx - halo / 2, cy - halo / 2, halo, halo);
          using (var b = new SolidBrush(st.C(color, st.N("cursor_fill_alpha") * dim))) g.FillEllipse(b, hr);
          using (var pen = new Pen(st.C(color, st.N("cursor_ring_alpha") * dim), st.Px("cursor_ring_width", scale))) g.DrawEllipse(pen, hr);
          double rms = (DateTime.UtcNow - rippleAt).TotalMilliseconds, rdur = st.N("ripple_ms");
          if (rdur > 0 && rms < rdur) {
            double t = rms / rdur;
            float d = halo * (float)Anim.Lerp(st.N("ripple_from"), st.N("ripple_to"), t);
            using (var pen = new Pen(st.C(color, 1 - t), st.Px("target_width", scale))) g.DrawEllipse(pen, cx - d / 2, cy - d / 2, d, d);
          }
          if (ts.Width > 0) {
            var lr = new RectangleF(cx + lx, cy + ly, lw, lh);
            Paint.FillRound(g, st.C(color, dim), lr, st.Px("cursor_label_radius", scale));
            using (var fg = new SolidBrush(st.C("white", dim))) g.DrawString(label, f, fg, lr.X + px, lr.Y + py, fmt);
          }
        }
        layer.Opacity = 1;
        layer.Show(bmp, (int)Math.Round(p.X - cx), (int)Math.Round(p.Y - cy));
      }
    }

    public void Hide() { placed = false; layer.Hide(); }
    public void Dispose() { layer.Dispose(); }
  }

  public class Target {
    readonly Layer layer = new Layer(true);
    Style st;
    public bool Excluded { get { return layer.Excluded; } }
    public void SetStyle(Style s) { st = s; }

    // box = [x, y, w, h] physical px of a control; null => crosshair ring at (x, y)
    public void Show(int[] box, int x, int y, string label) {
      if (st == null) return;
      int cxs = box != null ? box[0] + box[2] / 2 : x, cys = box != null ? box[1] + box[3] / 2 : y;
      double scale = Native.ScaleAt(cxs, cys);
      float halo = st.Px("target_halo", scale), out3 = st.Px("target_outset", scale), lgap = st.Px("target_label_gap", scale);
      float lh = st.Px("target_label_height", scale), pad = st.Px("target_label_pad", scale);
      float cross = st.Px("target_cross_radius", scale), arm = st.Px("target_cross_arm", scale), lw0 = st.Px("target_width", scale);
      RectangleF r = box != null ? new RectangleF(box[0] - out3, box[1] - out3, box[2] + 2 * out3, box[3] + 2 * out3)
                                 : new RectangleF(x - cross, y - cross, 2 * cross, 2 * cross);
      using (var f = st.F(st.N("target_label_size"), scale, FontStyle.Regular))
      using (var probe = new Bitmap(1, 1))
      using (var mg = Graphics.FromImage(probe)) {
        var fmt = StringFormat.GenericTypographic;
        float tw = string.IsNullOrEmpty(label) ? 0 : mg.MeasureString(label, f, PointF.Empty, fmt).Width + 2 * pad;
        float m = halo + arm + 2;
        float left = r.X - m, top = r.Y - Math.Max(m, lgap + 2);
        int W = (int)Math.Ceiling(Math.Max(r.Width + 2 * m, tw + m + 2)), H = (int)Math.Ceiling(r.Bottom + m - top);
        var bmp = new Bitmap(W, H, System.Drawing.Imaging.PixelFormat.Format32bppPArgb);
        var rr = new RectangleF(r.X - left, r.Y - top, r.Width, r.Height);
        using (var g = Paint.Begin(bmp)) {
          if (box != null) {
            float rad = st.Px("target_radius", scale);
            using (var path = Paint.Round(RectangleF.Inflate(rr, halo / 2, halo / 2), rad + halo / 2))
            using (var pen = new Pen(st.C("glow", st.N("target_halo_alpha")), halo)) g.DrawPath(pen, path);
            using (var path = Paint.Round(rr, rad)) using (var pen = new Pen(st.C("glow", 1), lw0)) g.DrawPath(pen, path);
          } else {
            using (var pen = new Pen(st.C("glow", st.N("target_halo_alpha")), halo)) g.DrawEllipse(pen, rr);
            using (var pen = new Pen(st.C("glow", 1), lw0)) {
              g.DrawEllipse(pen, rr);
              float cx = rr.X + rr.Width / 2, cy = rr.Y + rr.Height / 2, rad = rr.Width / 2;
              g.DrawLine(pen, cx - rad - arm, cy, cx - rad + arm, cy); g.DrawLine(pen, cx + rad - arm, cy, cx + rad + arm, cy);
              g.DrawLine(pen, cx, cy - rad - arm, cx, cy - rad + arm); g.DrawLine(pen, cx, cy + rad - arm, cx, cy + rad + arm);
            }
          }
          if (tw > 0) {
            var lr = new RectangleF(rr.X - lw0, rr.Y - lgap, tw, lh);
            Paint.FillRound(g, st.C("glow", 1), lr, st.Px("target_label_radius", scale));
            using (var fg = new SolidBrush(st.C("white", 1))) g.DrawString(label, f, fg, lr.X + pad, lr.Y + (lh - f.GetHeight()) / 2, fmt);
          }
        }
        layer.Opacity = 1;
        layer.Show(bmp, (int)Math.Floor(left), (int)Math.Floor(top));
      }
    }

    public void SetDim(double a) { layer.Opacity = a; }
    public void Hide() { layer.Hide(); }
    public void Dispose() { layer.Dispose(); }
  }
}
