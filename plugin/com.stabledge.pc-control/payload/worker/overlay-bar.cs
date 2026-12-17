// pc-control overlay: the control bar (the ONLY clickable overlay element). KEEP THIS FILE PURE ASCII.
// Top-centre of the monitor the agent is working on, draggable. Clicks synthesized by SendInput are ignored
// (the worker also refuses agent input inside the bar rect with CONTROL_BAR_PROTECTED).
using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Windows.Forms;

namespace PcOverlay {
  public class BarButton {
    public string Action, Label, Style, Icon, Kbd, Tip;   // Kbd empty when the hotkey failed to register
    public RectangleF Box;
  }

  public class Bar {
    public const string DOT_PING = "ping", DOT_RING = "ring", DOT_STOP = "stop";
    public const string BTN_STOP = "stop", BTN_GO = "go";
    public const string ICON_PAUSE = "pause", ICON_PLAY = "play", ICON_STOP = "stop";
    const int DRAG_THRESHOLD_PX = 3;   // below this a press+release counts as a click, not a drag
    // pause / stop / end fire on WM_LBUTTONDOWN: every millisecond until release is more agent input on screen.
    // MUST match overlay-constants.mjs BAR_ACTION.PAUSE / STOP / END. Other buttons still fire on release.
    public const string ACT_PAUSE = "pause", ACT_STOP = "stop", ACT_END = "end";
    public static bool FiresOnPress(string action) { return action == ACT_PAUSE || action == ACT_STOP || action == ACT_END; }
    [System.Runtime.InteropServices.DllImport("user32.dll")] static extern IntPtr SetCapture(IntPtr h);
    [System.Runtime.InteropServices.DllImport("user32.dll")] static extern bool ReleaseCapture();

    public Action<string> OnClick;
    public Action<int[]> OnRect;
    readonly Layer layer = new Layer(false);
    Style st;
    string title = "", sub = "", dot = DOT_PING;
    readonly List<BarButton> buttons = new List<BarButton>();
    double[] anchor;
    Rectangle mon;
    double scale = 1;
    int hover = -1, pressed = -1;
    bool down, dragging, tracking, firedOnPress;
    Native.POINT downAt;
    int downX, downY;
    Point? dragged;            // user-chosen position on monitor `draggedMon`
    Rectangle draggedMon;
    DateTime shownAt = DateTime.UtcNow, fadeStart;
    double fadeDelay = -1, fadeMs;
    bool shown, exiting;       // exiting: session exit fade, old content kept, clicks ignored
    DateTime enterAt = DateTime.MinValue;
    double enterMs;
    int[] lastRect;

    readonly Tip tip;

    public Bar() { layer.OnMsg = Msg; tip = new Tip(layer.Handle); }
    public bool Excluded { get { return layer.Excluded; } }
    // still fading in or out: the frame timer must keep running even when the view is already idle
    public bool Animating { get { return shown && (fadeDelay >= 0 || enterAt != DateTime.MinValue); } }
    public void SetStyle(Style s) { st = s; }

    public void Set(Dictionary<string, object> v) {
      var fade0 = Io.Obj(v, "fade");
      // session exit (empty title): keep the current content and fade it out instead of vanishing
      if (string.IsNullOrEmpty(Io.Str(v, "title")) && shown && fade0 != null && Io.Num(Io.Get(fade0, "ms"), 0) > 0) {
        bool scheduled = fadeDelay >= 0;   // stop / resumed views already fade out on their own schedule
        exiting = true; enterAt = DateTime.MinValue;
        if (scheduled) return;
        fadeDelay = Io.Num(Io.Get(fade0, "delay_ms"), 0); fadeMs = Io.Num(Io.Get(fade0, "ms"), 0);
        shownAt = DateTime.UtcNow; fadeStart = DateTime.MinValue; hover = -1; pressed = -1; tip.Hide();
        return;
      }
      exiting = false;
      var enter = Io.Obj(v, "enter");
      double em = enter == null ? 0 : Io.Num(Io.Get(enter, "fade_ms"), 0);
      bool startFade = em > 0 && !shown;   // fade in from transparent only when the bar was not on screen
      if (startFade) { enterMs = em; enterAt = DateTime.UtcNow; }
      else if (em > 0) enterAt = DateTime.MinValue;   // re-entered while still on screen (e.g. new turn)
      // a view without `enter` (running -> waiting) keeps an enter fade that is still in progress
      title = Io.Str(v, "title"); sub = Io.Str(v, "sub"); dot = Io.Str(v, "dot");
      anchor = Io.Nums(Io.Get(v, "anchor"));
      buttons.Clear();
      var arr = Io.Get(v, "buttons") as object[];
      if (arr != null) foreach (var o in arr) {
        var d = o as Dictionary<string, object>; if (d == null) continue;
        buttons.Add(new BarButton { Action = Io.Str(d, "action"), Label = Io.Str(d, "label"), Style = Io.Str(d, "style"),
                                    Icon = Io.Str(d, "icon"), Kbd = Io.Str(d, "kbd"), Tip = Io.Str(d, "tip") });
      }
      var fade = Io.Obj(v, "fade");
      fadeDelay = fade == null ? -1 : Io.Num(Io.Get(fade, "delay_ms"), 0);
      fadeMs = fade == null ? 0 : Io.Num(Io.Get(fade, "ms"), 0);
      shownAt = DateTime.UtcNow; fadeStart = DateTime.MinValue;
      hover = -1; pressed = -1; tip.Hide();
      if (string.IsNullOrEmpty(title)) { Hide(); return; }
      if (startFade) layer.Opacity = 0;
      else if (enterAt == DateTime.MinValue) layer.Opacity = 1;
      shown = true;
      Render(true);
    }

    void Hide() {
      exiting = false;
      if (!shown && !layer.Visible) return;
      shown = false; layer.Hide(); tip.Hide();
      Report(null);
    }

    // the worker keeps the rect as the no-click zone; only report changes
    void Report(int[] r) {
      bool same = r == null ? lastRect == null : lastRect != null && r[0] == lastRect[0] && r[1] == lastRect[1] && r[2] == lastRect[2] && r[3] == lastRect[3];
      if (same) return;
      lastRect = r;
      if (OnRect != null) OnRect(r);
    }

    Rectangle PickMonitor() {
      Point p;
      if (anchor != null && anchor.Length >= 2) p = new Point((int)anchor[0], (int)anchor[1]);
      else { Native.POINT c; Native.GetCursorPos(out c); p = new Point(c.X, c.Y); }
      return Screen.FromPoint(p).Bounds;
    }

    // re-render the bitmap (dot ping / hover) and, when relayout, re-pick the monitor and position
    void Render(bool relayout) {
      if (st == null || !shown) return;
      if (relayout || mon.IsEmpty) { mon = PickMonitor(); scale = Native.ScaleAt(mon.X + mon.Width / 2, mon.Y + mon.Height / 2); }
      var bmp = Draw();
      int x, y;
      if (dragged.HasValue && draggedMon == mon) { x = dragged.Value.X; y = dragged.Value.Y; }
      else { x = mon.X + (mon.Width - bmp.Width) / 2; y = mon.Y + (int)Math.Round(st.Px("bar_top", scale)); }
      double rise = FadeT() * st.Px("fade_rise", scale);
      layer.Show(bmp, x, y - (int)Math.Round(rise));
      Report(new int[] { layer.X, layer.Y, layer.W, layer.H });
    }

    double FadeT() {
      if (fadeDelay < 0 || fadeStart == DateTime.MinValue || fadeMs <= 0) return 0;
      return Anim.Clamp01((DateTime.UtcNow - fadeStart).TotalMilliseconds / fadeMs);
    }

    public void Tick() {
      if (!shown || st == null) return;
      double ms = (DateTime.UtcNow - shownAt).TotalMilliseconds;
      if (enterAt != DateTime.MinValue) {
        double et = enterMs > 0 ? Anim.Clamp01((DateTime.UtcNow - enterAt).TotalMilliseconds / enterMs) : 1;
        layer.Opacity = et;
        if (et >= 1) enterAt = DateTime.MinValue;
      }
      if (fadeDelay >= 0 && ms >= fadeDelay && (hover < 0 || exiting)) {
        if (fadeStart == DateTime.MinValue) fadeStart = DateTime.UtcNow;
        double t = FadeT();
        if (t >= 1) { Hide(); return; }
        layer.Opacity = 1 - t;
        Render(false);
        return;
      }
      if (dot == DOT_PING && !down) Render(false);
    }

    // ---------- drawing ----------
    Bitmap Draw() {
      float h = st.Px("bar_height", scale), padL = st.Px("bar_pad_left", scale), padR = st.Px("bar_pad_right", scale);
      float gap = st.Px("bar_gap", scale), dotSz = st.Px("dot_size", scale), whatMax = st.Px("bar_what_max", scale);
      float btnGap = st.Px("btn_gap", scale);
      using (var fTitle = st.F(st.N("bar_font_size"), scale, FontStyle.Bold))
      using (var fSub = st.F(st.N("bar_font_size"), scale, FontStyle.Regular))
      using (var fBtn = st.F(st.N("bar_font_size"), scale, FontStyle.Regular))
      using (var fKbd = st.F(st.N("kbd_size"), scale, FontStyle.Regular))
      using (var probe = new Bitmap(1, 1))
      using (var mg = Graphics.FromImage(probe)) {
        var fmt = StringFormat.GenericTypographic;
        float wTitle = mg.MeasureString(title, fTitle, PointF.Empty, fmt).Width;
        float wSub = string.IsNullOrEmpty(sub) ? 0 : Math.Min(whatMax, mg.MeasureString(sub, fSub, PointF.Empty, fmt).Width);
        float x = padL + dotSz + gap + wTitle + (wSub > 0 ? gap + wSub : 0);
        float sepX = 0;
        if (buttons.Count > 0) { x += gap; sepX = x; x += 1 + gap; }
        float bh = st.Px("btn_height", scale), pad = st.Px("btn_pad", scale), icon = st.Px("btn_icon", scale);
        float iconGap = st.Px("btn_icon_gap", scale), kbdGap = st.Px("kbd_gap", scale);
        for (int i = 0; i < buttons.Count; i++) {
          var b = buttons[i];
          float w = pad * 2 + mg.MeasureString(b.Label, fBtn, PointF.Empty, fmt).Width;
          if (b.Icon != "none" && !string.IsNullOrEmpty(b.Icon)) w += icon + iconGap;
          if (!string.IsNullOrEmpty(b.Kbd)) w += kbdGap + mg.MeasureString(b.Kbd, fKbd, PointF.Empty, fmt).Width;
          b.Box = new RectangleF(x, (h - bh) / 2, w, bh);
          x += w + (i < buttons.Count - 1 ? btnGap : 0);
        }
        x += buttons.Count > 0 ? padR : padL;
        int W = (int)Math.Ceiling(x), H = (int)Math.Ceiling(h);
        var bmp = new Bitmap(W, H, System.Drawing.Imaging.PixelFormat.Format32bppPArgb);
        using (var g = Paint.Begin(bmp)) {
          var r = new RectangleF(0.5f, 0.5f, W - 1, H - 1);
          Paint.FillRound(g, st.C("bar_bg", st.N("bar_bg_alpha")), r, st.Px("bar_radius", scale));
          using (var path = Paint.Round(r, st.Px("bar_radius", scale))) using (var pen = new Pen(st.C("white", st.N("bar_line_alpha")), 1)) g.DrawPath(pen, path);
          DrawDot(g, padL + dotSz / 2, h / 2, dotSz);
          float tx = padL + dotSz + gap;
          using (var fg = new SolidBrush(st.C("bar_fg", 1))) g.DrawString(title, fTitle, fg, tx, (h - fTitle.GetHeight(g)) / 2, fmt);
          if (wSub > 0) {
            var sf = new StringFormat(fmt); sf.Trimming = StringTrimming.EllipsisCharacter; sf.FormatFlags |= StringFormatFlags.NoWrap;
            float lh = fSub.GetHeight(g);
            using (var fg2 = new SolidBrush(st.C("bar_fg2", 1))) g.DrawString(sub, fSub, fg2, new RectangleF(tx + wTitle + gap, (h - lh) / 2, wSub + 1, lh), sf);
          }
          if (buttons.Count > 0) {
            float sh = st.Px("sep_height", scale);
            using (var b = new SolidBrush(st.C("white", st.N("bar_line_alpha")))) g.FillRectangle(b, sepX, (h - sh) / 2, Math.Max(1, (float)scale), sh);
          }
          for (int i = 0; i < buttons.Count; i++) DrawButton(g, buttons[i], i, fBtn, fKbd, fmt, icon, iconGap, kbdGap, pad);
        }
        return bmp;
      }
    }

    void DrawDot(Graphics g, float cx, float cy, float d) {
      var rect = new RectangleF(cx - d / 2, cy - d / 2, d, d);
      if (dot == DOT_RING) {
        using (var pen = new Pen(st.C("glow", 1), st.Px("dot_ring_width", scale))) g.DrawEllipse(pen, rect);
        return;
      }
      if (dot == DOT_PING) {
        double ms = (DateTime.UtcNow - shownAt).TotalMilliseconds, period = st.N("dot_ping_ms");
        double t = period > 0 ? (ms % period) / period : 1;
        float spread = (float)(t * st.Px("dot_ping_spread", scale));
        var ring = RectangleF.Inflate(rect, spread, spread);
        using (var b = new SolidBrush(st.C("glow", st.N("dot_ping_alpha") * (1 - t)))) g.FillEllipse(b, ring);
      }
      using (var b = new SolidBrush(st.C(dot == DOT_STOP ? "stop" : "glow", 1))) g.FillEllipse(b, rect);
    }

    void DrawButton(Graphics g, BarButton b, int i, Font fBtn, Font fKbd, StringFormat fmt, float icon, float iconGap, float kbdGap, float pad) {
      Color bg;
      if (b.Style == BTN_STOP) bg = st.C("stop", i == hover ? 1 : st.N("btn_stop_alpha"));
      else if (b.Style == BTN_GO) bg = st.C("glow", 1);
      else bg = st.C("white", i == hover ? st.N("btn_hover_alpha") : st.N("btn_bg_alpha"));
      Paint.FillRound(g, bg, b.Box, st.Px("btn_radius", scale));
      bool white = b.Style == BTN_STOP || b.Style == BTN_GO;
      Color fgc = white ? st.C("white", 1) : st.C("bar_fg", 1);
      float x = b.Box.X + pad, cy = b.Box.Y + b.Box.Height / 2;
      using (var fg = new SolidBrush(fgc)) {
        if (b.Icon != "none" && !string.IsNullOrEmpty(b.Icon)) { DrawIcon(g, fg, b.Icon, x, cy - icon / 2, icon); x += icon + iconGap; }
        g.DrawString(b.Label, fBtn, fg, x, cy - fBtn.GetHeight(g) / 2, fmt);
        x += g.MeasureString(b.Label, fBtn, PointF.Empty, fmt).Width;
      }
      if (!string.IsNullOrEmpty(b.Kbd)) {
        using (var fk = new SolidBrush(Color.FromArgb(Paint.A(st.N("kbd_alpha")), fgc))) g.DrawString(b.Kbd, fKbd, fk, x + kbdGap, cy - fKbd.GetHeight(g) / 2, fmt);
      }
    }

    // 12x12 glyphs from the style sheet's SVG icons, scaled to `s`
    static void DrawIcon(Graphics g, Brush b, string icon, float x, float y, float s) {
      float u = s / 12f;
      if (icon == ICON_PAUSE) {
        Paint.FillRound(g, ((SolidBrush)b).Color, new RectangleF(x + 2 * u, y + 1.5f * u, 3 * u, 9 * u), u);
        Paint.FillRound(g, ((SolidBrush)b).Color, new RectangleF(x + 7 * u, y + 1.5f * u, 3 * u, 9 * u), u);
      } else if (icon == ICON_PLAY) {
        g.FillPolygon(b, new PointF[] { new PointF(x + 3 * u, y + 1.5f * u), new PointF(x + 10.5f * u, y + 6 * u), new PointF(x + 3 * u, y + 10.5f * u) });
      } else if (icon == ICON_STOP) {
        Paint.FillRound(g, ((SolidBrush)b).Color, new RectangleF(x + 2 * u, y + 2 * u, 8 * u, 8 * u), 1.5f * u);
      }
    }

    // ---------- mouse ----------
    int HitButton(int x, int y) {
      for (int i = 0; i < buttons.Count; i++) if (buttons[i].Box.Contains(x, y)) return i;
      return -1;
    }

    bool Msg(ref Message m) {
      int lp = m.LParam.ToInt32();
      int mx = (short)(lp & 0xFFFF), my = (short)((lp >> 16) & 0xFFFF);
      switch (m.Msg) {
        case Native.WM_MOUSEMOVE:
          if (Native.Injected()) return true;
          if (!tracking) {
            var t = new Native.TRACKMOUSEEVENT(); t.Size = System.Runtime.InteropServices.Marshal.SizeOf(t);
            t.Flags = Native.TME_LEAVE; t.Hwnd = layer.Handle; tracking = Native.TrackMouseEvent(ref t);
          }
          if (down) {
            Native.POINT c; Native.GetCursorPos(out c);
            if (!dragging && (Math.Abs(c.X - downAt.X) > DRAG_THRESHOLD_PX || Math.Abs(c.Y - downAt.Y) > DRAG_THRESHOLD_PX)) dragging = true;
            if (dragging) { layer.MoveTo(downX + c.X - downAt.X, downY + c.Y - downAt.Y); }
            return true;
          }
          int h = HitButton(mx, my);
          if (h != hover) { hover = h; Render(false); }
          tip.Show(h >= 0 ? buttons[h].Tip : null);
          return true;
        case Native.WM_MOUSELEAVE:
          tracking = false; tip.Hide();
          if (hover >= 0 && !down) { hover = -1; Render(false); }
          return true;
        case Native.WM_LBUTTONDOWN:
          if (Native.Injected()) return true;
          down = true; dragging = false; pressed = HitButton(mx, my); tip.Hide();
          Native.GetCursorPos(out downAt); downX = layer.X; downY = layer.Y;
          SetCapture(layer.Handle);
          firedOnPress = !exiting && pressed >= 0 && FiresOnPress(buttons[pressed].Action) && OnClick != null;
          if (firedOnPress) OnClick(buttons[pressed].Action);
          return true;
        case Native.WM_LBUTTONUP:
          if (!down) return true;
          down = false; ReleaseCapture();
          if (dragging) {
            dragging = false; dragged = new Point(layer.X, layer.Y); draggedMon = mon;
            Report(new int[] { layer.X, layer.Y, layer.W, layer.H });
          } else if (!firedOnPress && !exiting && pressed >= 0 && pressed < buttons.Count && pressed == HitButton(mx, my) && OnClick != null) {
            OnClick(buttons[pressed].Action);
          }
          pressed = -1; firedOnPress = false;
          return true;
      }
      return false;
    }

    public void Dispose() { tip.Dispose(); layer.Dispose(); }
  }
}
