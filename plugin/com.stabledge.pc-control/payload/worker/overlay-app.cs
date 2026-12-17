// pc-control overlay process: message loop, stdin reader, global hotkeys, UIA probe. KEEP THIS FILE PURE ASCII.
// Runs in its own PowerShell process (overlay.ps1), never in the input host, so its message loop keeps
// working while the host is busy sending input. It only talks to the worker (stdin/stdout NDJSON).
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Automation;
using System.Windows.Forms;

namespace PcOverlay {
  // message-only window that owns the RegisterHotKey registrations
  class HotkeyWindow : NativeWindow {
    static readonly IntPtr HWND_MESSAGE = new IntPtr(-3);
    public Action<int> OnHotkey;
    public HotkeyWindow() { var cp = new CreateParams(); cp.Parent = HWND_MESSAGE; CreateHandle(cp); }
    protected override void WndProc(ref Message m) {
      if (m.Msg == Native.WM_HOTKEY && OnHotkey != null) { OnHotkey(m.WParam.ToInt32()); return; }
      base.WndProc(ref m);
    }
  }

  public class App : ApplicationContext {
    // message types (worker -> overlay); MUST match overlay-client.mjs MSG
    const string T_INIT = "init", T_VIEW = "view", T_POINT = "point", T_BOX = "box", T_CAPTURE = "capture", T_QUIT = "quit";
    // event names (overlay -> worker); MUST match overlay-client.mjs EV
    const string E_READY = "ready", E_HOTKEYS = "hotkeys", E_CLICK = "click", E_HOTKEY = "hotkey", E_BAR = "bar", E_ACK = "ack", E_LOG = "log";
    const string VIEW_STOPPED = "stopped", VIEW_IDLE = "idle";
    const int FIRST_HOTKEY_ID = 1;
    const int DEFAULT_FRAME_MS = 40;

    readonly Control invoker = new Control();
    readonly HotkeyWindow hot = new HotkeyWindow();
    readonly Edges edges = new Edges();
    readonly Bar bar = new Bar();
    readonly Cursor cursor = new Cursor();
    readonly Target target = new Target();
    readonly Follow follow = new Follow();
    readonly System.Windows.Forms.Timer timer = new System.Windows.Forms.Timer();
    readonly Dictionary<int, string> hotkeyActions = new Dictionary<int, string>();
    Style st;
    string view = VIEW_IDLE;
    int probeSeq;

    public static void Run() {
      Native.InitDpi();
      Application.EnableVisualStyles();
      Application.Run(new App());
    }

    App() {
      invoker.CreateControl();
      var unused = invoker.Handle;
      bar.OnClick = (a) => { var m = Io.Ev(E_CLICK); m["action"] = a; Io.Emit(m); };
      bar.OnRect = (r) => { var m = Io.Ev(E_BAR); m["rect"] = r; Io.Emit(m); };
      hot.OnHotkey = (id) => {
        string a; if (!hotkeyActions.TryGetValue(id, out a)) return;
        var m = Io.Ev(E_HOTKEY); m["action"] = a; Io.Emit(m);
      };
      timer.Interval = DEFAULT_FRAME_MS;
      timer.Tick += (s, e) => Frame();
      var reader = new Thread(ReadLoop); reader.IsBackground = true; reader.Start();
    }

    void ReadLoop() {
      string line;
      try {
        while ((line = Console.In.ReadLine()) != null) {
          if (line.Trim().Length == 0) continue;
          Dictionary<string, object> m;
          try { m = Io.Parse(line); } catch (Exception e) { Log("bad line: " + e.Message); continue; }
          if (m == null) continue;
          invoker.BeginInvoke((MethodInvoker)(() => Safe(m)));
        }
      } catch (Exception e) { Log("stdin: " + e.Message); }
      // worker went away: quit (never leave a stray overlay on screen)
      try { invoker.BeginInvoke((MethodInvoker)Quit); } catch { Environment.Exit(0); }
    }

    static void Log(string s) { var m = Io.Ev(E_LOG); m["msg"] = s; Io.Emit(m); }

    void Safe(Dictionary<string, object> m) {
      try { Handle(m); } catch (Exception e) { Log(Io.Str(m, "t") + ": " + e.Message); }
    }

    void Handle(Dictionary<string, object> m) {
      switch (Io.Str(m, "t")) {
        case T_INIT: Init(m); break;
        case T_VIEW: View(m); break;
        case T_POINT: Point(m); break;
        case T_BOX: {
          var b = Io.Nums(Io.Get(m, "box"));
          if (b != null && b.Length == 4 && view != VIEW_IDLE) target.Show(new int[] { (int)b[0], (int)b[1], (int)b[2], (int)b[3] }, 0, 0, Io.Str(m, "label"));
          break;
        }
        case T_CAPTURE: {
          Layer.SetCaptureHidden(Io.Bool(m, "hide"));
          var ack = Io.Ev(E_ACK); ack["id"] = Io.Get(m, "id"); Io.Emit(ack);
          break;
        }
        case T_QUIT: Quit(); break;
      }
    }

    void Init(Dictionary<string, object> m) {
      st = new Style(Io.Obj(m, "style"));
      Layer.Capturable = Io.Bool(m, "capturable");
      edges.SetStyle(st); bar.SetStyle(st); cursor.SetStyle(st); target.SetStyle(st);
      follow.Configure(st, Io.Obj(m, "follow"));
      timer.Interval = Math.Max(1, (int)(st.N("frame_ms") > 0 ? st.N("frame_ms") : DEFAULT_FRAME_MS));
      var results = new List<object>();
      int id = FIRST_HOTKEY_ID;
      var list = Io.Get(m, "hotkeys") as object[];
      if (list != null) foreach (var o in list) {
        var h = o as Dictionary<string, object>; if (h == null) continue;
        string err = Native.Hotkey(hot.Handle, id, (uint)Io.Num(Io.Get(h, "mods"), 0), (uint)Io.Num(Io.Get(h, "vk"), 0));
        if (err == null) hotkeyActions[id] = Io.Str(h, "action");
        var r = new Dictionary<string, object>();
        r["action"] = Io.Str(h, "action"); r["label"] = Io.Str(h, "label"); r["ok"] = err == null;
        if (err != null) r["error"] = err;
        results.Add(r); id++;
      }
      var ready = Io.Ev(E_READY);
      // WDA_EXCLUDEFROMCAPTURE accepted on every overlay window => screenshots need no hide/show
      ready["affinity"] = edges.Excluded() && bar.Excluded && cursor.Excluded && target.Excluded && follow.Excluded;
      ready["follow_click_through"] = follow.ClickThrough;
      ready["pid"] = Process.GetCurrentProcess().Id;
      Io.Emit(ready);
      var hk = Io.Ev(E_HOTKEYS); hk["results"] = results.ToArray(); Io.Emit(hk);
    }

    void View(Dictionary<string, object> m) {
      if (st == null) return;
      view = Io.Str(m, "view");
      var enter = Io.Obj(m, "enter");
      double enterMs = enter == null ? 0 : Io.Num(Io.Get(enter, "fade_ms"), 0), sweepMs = enter == null ? 0 : Io.Num(Io.Get(enter, "sweep_ms"), 0);
      double exitMs = Io.Num(Io.Get(m, "exit_ms"), 0);
      edges.Set(Io.Str(m, "edge"), Io.Num(Io.Get(m, "edge_flash_ms"), 0), enterMs, sweepMs, exitMs);
      bar.Set(m);
      cursor.SetMode(Io.Str(m, "cursor"), Io.Str(m, "cursor_label"));
      // follow layer: only while the session is running / waiting; hidden on pause / stop, faded on exit
      follow.SetActive(Io.Bool(m, "follow"), enterMs, exitMs);
      // idle, or a view without the agent cursor (paused after the turn ended, resumed notice): drop the target box too
      if (view == VIEW_IDLE || Io.Str(m, "cursor") == Cursor.NONE) { cursor.Hide(); target.Hide(); }
      timer.Start();
    }

    void Point(Dictionary<string, object> m) {
      if (st == null || view == VIEW_IDLE) return;
      int x = (int)Io.Num(Io.Get(m, "x"), 0), y = (int)Io.Num(Io.Get(m, "y"), 0);
      string label = Io.Str(m, "label"), verb = Io.Str(m, "verb"), sep = Io.Str(m, "sep");
      cursor.MoveTo(x, y, Io.Bool(m, "click"));
      follow.Agent(Io.Bool(m, "click"));
      int seq = ++probeSeq;
      if (!Io.Bool(m, "probe")) { target.Show(null, x, y, label); return; }
      int ms = (int)Io.Num(Io.Get(m, "probe_ms"), 0);
      double maxFrac = st.N("target_max_screen_fraction");
      // UIA can hang on unresponsive apps: probe off the UI thread with a deadline, fall back to a crosshair
      Task.Run(() => {
        Hit hit = null;
        var t = Task.Run(() => Probe(x, y, maxFrac));
        try { if (t.Wait(ms)) hit = t.Result; } catch { hit = null; }
        try {
          invoker.BeginInvoke((MethodInvoker)(() => {
            if (seq != probeSeq || view == VIEW_IDLE) return;
            if (hit != null) target.Show(hit.Box, x, y, string.IsNullOrEmpty(hit.Name) ? label : verb + sep + Clip(hit.Name));
            else target.Show(null, x, y, label);
          }));
        } catch {}
      });
    }

    class Hit { public int[] Box; public string Name; }

    string Clip(string s) {
      int n = (int)st.N("target_name_max");
      s = s.Replace("\r", " ").Replace("\n", " ");
      return n > 0 && s.Length > n ? s.Substring(0, n) + st.S("ellipsis") : s;
    }

    static Hit Probe(int x, int y, double maxFrac) {
      var el = AutomationElement.FromPoint(new System.Windows.Point(x, y));
      if (el == null) return null;
      if (el.Current.ProcessId == Process.GetCurrentProcess().Id) return null;
      var r = el.Current.BoundingRectangle;
      if (r.IsEmpty || r.Width <= 0 || r.Height <= 0) return null;
      var scr = Screen.FromPoint(new System.Drawing.Point(x, y)).Bounds;
      // a box covering most of the screen is a window/pane, not a target: draw the crosshair instead
      if (r.Width * r.Height > maxFrac * scr.Width * scr.Height) return null;
      return new Hit { Name = el.Current.Name,
                       Box = new int[] { (int)Math.Round(r.X), (int)Math.Round(r.Y), (int)Math.Round(r.Width), (int)Math.Round(r.Height) } };
    }

    void Frame() {
      edges.Tick(); bar.Tick(); cursor.Tick();
      if (view == VIEW_STOPPED && !edges.Animating) { cursor.Hide(); target.Hide(); }
      if (view == VIEW_IDLE && !edges.Animating && !bar.Animating) timer.Stop();
    }

    void Quit() {
      timer.Stop();
      foreach (var id in hotkeyActions.Keys) Native.UnregisterHotKey(hot.Handle, id);
      follow.Dispose(); edges.Dispose(); bar.Dispose(); cursor.Dispose(); target.Dispose();
      ExitThread();
    }
  }
}
