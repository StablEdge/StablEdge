# pc-control host: long-lived PowerShell. One JSON command per stdin line, one JSON result per stdout line.
# Uses only Win32 (user32) + System.Drawing/Forms. KEEP THIS FILE PURE ASCII: Windows PowerShell 5.1
# reads BOM-less files as ANSI, so non-ASCII literals would be garbled.
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = New-Object System.Text.UTF8Encoding $false
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false
Add-Type -AssemblyName System.Drawing

$script:NATIVE_SRC = @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

public static class PcNative {
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X, Y; }
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }
  [StructLayout(LayoutKind.Sequential)] struct MOUSEINPUT { public int dx, dy; public uint data, flags, time; public IntPtr extra; }
  [StructLayout(LayoutKind.Sequential)] struct KEYBDINPUT { public ushort vk, scan; public uint flags, time; public IntPtr extra; }
  [StructLayout(LayoutKind.Explicit)] struct UNION { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; }
  [StructLayout(LayoutKind.Sequential)] struct INPUT { public uint type; public UNION u; }

  [DllImport("user32.dll")] static extern uint SendInput(uint n, INPUT[] inputs, int size);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT p);
  [DllImport("user32.dll")] public static extern int GetSystemMetrics(int i);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int cmd);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr h);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern int GetWindowTextLength(IntPtr h);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern bool AttachThreadInput(uint a, uint b, bool attach);
  [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
  [DllImport("user32.dll")] static extern short VkKeyScan(char c);
  delegate bool EnumProc(IntPtr h, IntPtr p);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc f, IntPtr p);
  [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr v);
  [DllImport("user32.dll")] static extern bool SetProcessDPIAware();

  public static void InitDpi() {
    try { if (SetProcessDpiAwarenessContext(new IntPtr(-4))) return; } catch {}
    try { SetProcessDPIAware(); } catch {}
  }

  // pause/stop flag (halt-native.cs, compiled together with this class) is checked before every press/move/wheel
  static void Send(params INPUT[] arr) {
    foreach (var i in arr) { if (!PcHalt.IsRelease(i.type, i.u.ki.flags, i.u.mi.flags)) { PcHalt.CheckHalt(); break; } }
    if (SendInput((uint)arr.Length, arr, Marshal.SizeOf(typeof(INPUT))) != arr.Length)
      throw new Exception("INPUT_BLOCKED: SendInput was blocked (target window runs elevated, or secure desktop/UAC/lock screen is active)");
  }
  static INPUT M(uint flags, uint data) { var i = new INPUT(); i.type = 0; i.u.mi.flags = flags; i.u.mi.data = data; return i; }
  static INPUT K(ushort vk, ushort scan, uint flags) { var i = new INPUT(); i.type = 1; i.u.ki.vk = vk; i.u.ki.scan = scan; i.u.ki.flags = flags; return i; }

  // Real input events (MOVE|ABSOLUTE|VIRTUALDESK) so apps that track pointer input (new Paint, games,
  // drag sources) see the motion; SetCursorPos alone only warps the cursor.
  static void SendMoveAbs(int x, int y) {
    int vx = GetSystemMetrics(76), vy = GetSystemMetrics(77), vw = GetSystemMetrics(78), vh = GetSystemMetrics(79);
    var i = new INPUT(); i.type = 0;
    i.u.mi.dx = (int)Math.Round((x - vx) * 65535.0 / Math.Max(1, vw - 1));
    i.u.mi.dy = (int)Math.Round((y - vy) * 65535.0 / Math.Max(1, vh - 1));
    i.u.mi.flags = 0x0001u | 0x8000u | 0x4000u;
    Send(i);
  }
  public static void Move(int x, int y, int ms) {
    POINT p; GetCursorPos(out p);
    int steps = Math.Max(1, ms / 10);
    for (int s = 1; s <= steps; s++) {
      SendMoveAbs(p.X + (x - p.X) * s / steps, p.Y + (y - p.Y) * s / steps);
      if (steps > 1) Thread.Sleep(10);
    }
    // no SetCursorPos snap here: mixing it with SendInput moves makes Paint record a stray spike
  }
  public static void Button(string b, bool down) {
    uint f = b == "right" ? (down ? 0x0008u : 0x0010u) : b == "middle" ? (down ? 0x0020u : 0x0040u) : (down ? 0x0002u : 0x0004u);
    Send(M(f, 0));
  }
  public static void Click(string b, int n) {
    for (int i = 0; i < n; i++) { Button(b, true); Thread.Sleep(15); Button(b, false); if (i < n - 1) Thread.Sleep(60); }
  }
  // raw wheel units (WHEEL_DELTA 120 = one notch); vertical >0 = up, horizontal (HWHEEL) >0 = right
  public static void Wheel(int delta, bool horizontal) {
    Send(M(horizontal ? 0x01000u : 0x0800u, unchecked((uint)delta)));
  }
  static bool IsExtended(ushort vk) {
    return (vk >= 0x21 && vk <= 0x2E) || vk == 0x5B || vk == 0x5C || vk == 0x5D || vk == 0x6F || vk == 0x90 || vk == 0xA3 || vk == 0xA5;
  }
  public static void Key(ushort vk, bool down) {
    uint f = (down ? 0u : 0x2u) | (IsExtended(vk) ? 0x1u : 0u);
    Send(K(vk, 0, f));
  }
  public static void TypeText(string text, int delayMs) {
    foreach (char ch in text) {
      if (ch == '\r') continue;
      if (ch == '\n') { Key(0x0D, true); Key(0x0D, false); }
      else if (ch == '\t') { Key(0x09, true); Key(0x09, false); }
      else Send(K(0, ch, 0x4u), K(0, ch, 0x4u | 0x2u));
      if (delayMs > 0) Thread.Sleep(delayMs);
    }
  }
  public static int CharVk(char c) { return VkKeyScan(c); }

  public static string Title(IntPtr h) {
    int n = GetWindowTextLength(h); if (n <= 0) return "";
    var sb = new StringBuilder(n + 1); GetWindowText(h, sb, sb.Capacity); return sb.ToString();
  }
  public static List<object[]> Windows() {
    var res = new List<object[]>();
    EnumWindows((h, p) => {
      if (!IsWindowVisible(h)) return true;
      string t = Title(h); if (t.Trim().Length == 0) return true;
      RECT r; GetWindowRect(h, out r);
      if (r.R - r.L <= 1 || r.B - r.T <= 1) return true;
      uint pid; GetWindowThreadProcessId(h, out pid);
      res.Add(new object[] { h.ToInt64(), t, r.L, r.T, r.R - r.L, r.B - r.T, IsIconic(h), (long)pid });
      return true;
    }, IntPtr.Zero);
    return res;
  }
  public static bool Focus(long handle) {
    IntPtr h = new IntPtr(handle);
    if (IsIconic(h)) ShowWindow(h, 9);
    IntPtr fg = GetForegroundWindow();
    uint dummy;
    uint a = GetWindowThreadProcessId(fg, out dummy), me = GetCurrentThreadId();
    // foreground lock workaround: tap Alt, then attach input threads
    Key(0x12, true); Key(0x12, false);
    if (a != me) AttachThreadInput(me, a, true);
    BringWindowToTop(h); bool ok = SetForegroundWindow(h);
    if (a != me) AttachThreadInput(me, a, false);
    Thread.Sleep(150);
    return ok && GetForegroundWindow() == h;
  }
}
'@
Add-Type -ReferencedAssemblies System.Drawing -TypeDefinition ($script:NATIVE_SRC + [IO.File]::ReadAllText((Join-Path $PSScriptRoot 'halt-native.cs')))
[PcNative]::InitDpi()

# ---------------- UI Automation (structured control tree) ----------------
# Compiled lazily on first ui_* call so plain mouse/keyboard ops keep a fast startup.
# Elements are handed out as short refs ("e12"); refs stay valid while this host process lives
# and the element exists (STALE_REF otherwise). Coordinates are physical pixels, same space as
# screenshot/click because this process is per-monitor DPI aware.
$script:UIA_SRC = @'
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Threading;
using System.Windows;
using System.Windows.Automation;

// partial: the walk (Walk/Tree/Find), get_value Read and RunTimed live in uia-walk.cs, compiled in the same Add-Type
public static partial class PcUia {
  static readonly Dictionary<string, AutomationElement> Refs = new Dictionary<string, AutomationElement>();
  static int seq = 0;
  static CacheRequest req;

  static readonly AutomationProperty[] Props = new AutomationProperty[] {
    AutomationElement.NameProperty, AutomationElement.ControlTypeProperty, AutomationElement.AutomationIdProperty,
    AutomationElement.ClassNameProperty, AutomationElement.BoundingRectangleProperty, AutomationElement.IsEnabledProperty,
    AutomationElement.IsOffscreenProperty, AutomationElement.HasKeyboardFocusProperty,
    AutomationElement.IsInvokePatternAvailableProperty, AutomationElement.IsValuePatternAvailableProperty,
    AutomationElement.IsTogglePatternAvailableProperty, AutomationElement.IsSelectionItemPatternAvailableProperty,
    AutomationElement.IsExpandCollapsePatternAvailableProperty, AutomationElement.IsScrollItemPatternAvailableProperty,
    AutomationElement.IsTextPatternAvailableProperty, AutomationElement.IsScrollPatternAvailableProperty,
    ScrollPattern.VerticallyScrollableProperty, ScrollPattern.HorizontallyScrollableProperty,
    ValuePattern.ValueProperty, TogglePattern.ToggleStateProperty,
    ExpandCollapsePattern.ExpandCollapseStateProperty, SelectionItemPattern.IsSelectedProperty
  };

  static readonly HashSet<string> ITypes = new HashSet<string>(new string[] {
    "button", "edit", "checkbox", "radiobutton", "combobox", "listitem", "menuitem", "tabitem", "hyperlink",
    "slider", "spinner", "treeitem", "splitbutton", "document", "dataitem"
  });

  internal static CacheRequest Req() {
    if (req == null) {
      var r = new CacheRequest();
      r.TreeFilter = Automation.ControlViewCondition;
      r.TreeScope = TreeScope.Element;
      foreach (var p in Props) r.Add(p);
      req = r;
    }
    return req;
  }

  // ---------- property helpers ----------
  static object P(AutomationElement e, AutomationProperty p, bool cached) {
    try {
      object v = cached ? e.GetCachedPropertyValue(p, true) : e.GetCurrentPropertyValue(p, true);
      if (v == AutomationElement.NotSupported) return null;
      return v;
    } catch { return null; }
  }
  internal static bool B(AutomationElement e, AutomationProperty p, bool c) { object v = P(e, p, c); return v is bool && (bool)v; }
  static string S(AutomationElement e, AutomationProperty p, bool c) { return P(e, p, c) as string; }
  static string Trunc(string s, int n) {
    if (s == null) return null;
    s = s.Replace("\r", " ").Replace("\n", " ");
    return s.Length > n ? s.Substring(0, n) + "..." : s;
  }
  static string TypeName(AutomationElement e, bool c) {
    var ct = P(e, AutomationElement.ControlTypeProperty, c) as ControlType;
    if (ct == null) return "unknown";
    string n = ct.ProgrammaticName; int i = n.LastIndexOf('.');
    return (i >= 0 ? n.Substring(i + 1) : n).ToLowerInvariant();
  }
  internal static int[] Box(AutomationElement e, bool c) {
    object v = P(e, AutomationElement.BoundingRectangleProperty, c);
    if (!(v is Rect)) return null;
    Rect r = (Rect)v;
    if (r.IsEmpty || double.IsInfinity(r.X) || double.IsNaN(r.X) || r.Width <= 0 || r.Height <= 0) return null;
    return new int[] { (int)Math.Round(r.X), (int)Math.Round(r.Y), (int)Math.Round(r.Width), (int)Math.Round(r.Height) };
  }

  // ---------- refs ----------
  static string Register(AutomationElement e) {
    if (Refs.Count > 20000) Refs.Clear();
    string id = "e" + (++seq);
    Refs[id] = e;
    return id;
  }
  public static AutomationElement Get(string id) {
    AutomationElement e;
    if (string.IsNullOrEmpty(id) || !Refs.TryGetValue(id, out e))
      throw new Exception("UNKNOWN_REF: '" + id + "' is not a live ref; take a fresh ui_tree/ui_find/ui_at");
    return e;
  }
  public static AutomationElement FromHandle(long h) {
    if (h == 0) throw new Exception("WINDOW_NOT_FOUND: no foreground window");
    try { return AutomationElement.FromHandle(new IntPtr(h)); }
    catch (Exception ex) { throw new Exception("WINDOW_NOT_FOUND: " + ex.Message); }
  }

  internal static Dictionary<string, object> Describe(AutomationElement e, int depth, bool c) {
    var d = new Dictionary<string, object>();
    d["ref"] = Register(e);
    if (depth >= 0) d["depth"] = depth;
    d["type"] = TypeName(e, c);
    string s = S(e, AutomationElement.NameProperty, c); if (!string.IsNullOrEmpty(s)) d["name"] = Trunc(s, 120);
    s = S(e, AutomationElement.AutomationIdProperty, c); if (!string.IsNullOrEmpty(s)) d["aid"] = Trunc(s, 80);
    s = S(e, AutomationElement.ClassNameProperty, c); if (!string.IsNullOrEmpty(s)) d["class"] = Trunc(s, 60);
    var box = Box(e, c); if (box != null) d["box"] = box;
    object en = P(e, AutomationElement.IsEnabledProperty, c); if (en is bool && !(bool)en) d["disabled"] = true;
    if (B(e, AutomationElement.HasKeyboardFocusProperty, c)) d["focused"] = true;
    var can = new List<string>();
    if (B(e, AutomationElement.IsInvokePatternAvailableProperty, c)) can.Add("invoke");
    if (B(e, AutomationElement.IsValuePatternAvailableProperty, c)) can.Add("set_value");
    if (B(e, AutomationElement.IsTogglePatternAvailableProperty, c)) can.Add("toggle");
    if (B(e, AutomationElement.IsSelectionItemPatternAvailableProperty, c)) can.Add("select");
    if (B(e, AutomationElement.IsExpandCollapsePatternAvailableProperty, c)) can.Add("expand");
    if (B(e, AutomationElement.IsScrollItemPatternAvailableProperty, c)) can.Add("scroll_into_view");
    if (B(e, AutomationElement.IsTextPatternAvailableProperty, c)) can.Add("read_text");
    if (B(e, AutomationElement.IsScrollPatternAvailableProperty, c)) can.Add("scroll");
    if (can.Count > 0) d["can"] = can.ToArray();
    string v = P(e, ValuePattern.ValueProperty, c) as string; if (!string.IsNullOrEmpty(v)) d["value"] = Trunc(v, 200);
    object ts = P(e, TogglePattern.ToggleStateProperty, c); if (ts is ToggleState) d["toggle"] = ts.ToString().ToLowerInvariant();
    object es = P(e, ExpandCollapsePattern.ExpandCollapseStateProperty, c);
    if (es is ExpandCollapseState && (ExpandCollapseState)es != ExpandCollapseState.LeafNode) d["expand"] = es.ToString().ToLowerInvariant();
    if (B(e, SelectionItemPattern.IsSelectedProperty, c)) d["selected"] = true;
    return d;
  }

  static bool Interactive(AutomationElement e) {
    if (B(e, AutomationElement.IsInvokePatternAvailableProperty, true) || B(e, AutomationElement.IsValuePatternAvailableProperty, true)
        || B(e, AutomationElement.IsTogglePatternAvailableProperty, true) || B(e, AutomationElement.IsSelectionItemPatternAvailableProperty, true)
        || B(e, AutomationElement.IsExpandCollapsePatternAvailableProperty, true)) return true;
    return ITypes.Contains(TypeName(e, true));
  }

  internal static AutomationElement Cached(AutomationElement e) { try { return e.GetUpdatedCache(Req()); } catch { return e; } }

  public static Dictionary<string, object> At(int x, int y) {
    AutomationElement e;
    try { e = AutomationElement.FromPoint(new Point(x, y)); }
    catch (Exception ex) { throw new Exception("UIA_ERROR: " + ex.Message); }
    var res = new Dictionary<string, object>();
    res["element"] = Describe(Cached(e), -1, true);
    var chain = new List<object>();
    var w = TreeWalker.ControlViewWalker;
    var root = AutomationElement.RootElement;
    AutomationElement p = null;
    try { p = w.GetParent(e); } catch { }
    int g = 0;
    while (p != null && g++ < 12 && !Automation.Compare(p, root)) {
      chain.Add(Describe(Cached(p), -1, true));
      try { p = w.GetParent(p); } catch { p = null; }
    }
    res["ancestors"] = chain;
    return res;
  }

  public static Dictionary<string, object> Focused() {
    AutomationElement e;
    try { e = AutomationElement.FocusedElement; }
    catch (Exception ex) { throw new Exception("UIA_ERROR: " + ex.Message); }
    if (e == null) throw new Exception("UIA_ERROR: nothing has keyboard focus");
    var res = new Dictionary<string, object>();
    res["element"] = Describe(Cached(e), -1, true);
    res["window_handle"] = TopHandle(e);
    return res;
  }

  static long TopHandle(AutomationElement e) {
    try {
      var w = TreeWalker.ControlViewWalker; var root = AutomationElement.RootElement; var cur = e; int g = 0;
      while (g++ < 80) { var p = w.GetParent(cur); if (p == null || Automation.Compare(p, root)) break; cur = p; }
      return (long)cur.Current.NativeWindowHandle;
    } catch { return 0; }
  }

  static int[] Center(AutomationElement e) {
    var b = Box(e, false);
    if (b != null) return new int[] { b[0] + b[2] / 2, b[1] + b[3] / 2 };
    Point pt;
    try { if (e.TryGetClickablePoint(out pt)) return new int[] { (int)Math.Round(pt.X), (int)Math.Round(pt.Y) }; } catch { }
    throw new Exception("NO_CLICK_POINT: element has no on-screen box (offscreen, collapsed or window minimized)");
  }

  static void Done(Dictionary<string, object> r, bool finished, string method) {
    r["method"] = method;
    if (!finished) { r["pending"] = true; r["note"] = "provider has not returned yet (often a modal dialog opened); take a screenshot to check"; }
  }
  static object Need(AutomationElement e, AutomationPattern pat, string label) {
    object p;
    if (!e.TryGetCurrentPattern(pat, out p)) throw new Exception("NOT_SUPPORTED: element does not support " + label + "; try action=click");
    return p;
  }

  public static Dictionary<string, object> Act(string id, string action, string value, int maxChars, int timeoutMs) {
    var e = Get(id);
    var r = new Dictionary<string, object>();
    r["ref"] = id; r["action"] = action;
    try {
      object p;
      switch (action) {
        case "invoke":
          if (e.TryGetCurrentPattern(InvokePattern.Pattern, out p)) { var ip = (InvokePattern)p; Done(r, RunTimed(() => ip.Invoke(), timeoutMs), "invoke_pattern"); }
          else if (e.TryGetCurrentPattern(TogglePattern.Pattern, out p)) { var tp = (TogglePattern)p; Done(r, RunTimed(() => tp.Toggle(), timeoutMs), "toggle_pattern"); }
          else if (e.TryGetCurrentPattern(SelectionItemPattern.Pattern, out p)) { var sp = (SelectionItemPattern)p; Done(r, RunTimed(() => sp.Select(), timeoutMs), "selection_item_pattern"); }
          else { r["method"] = "click"; r["click_at"] = Center(e); r["window_handle"] = TopHandle(e); }
          break;
        case "click":
          r["method"] = "click"; r["click_at"] = Center(e); r["window_handle"] = TopHandle(e);
          break;
        case "focus":
          e.SetFocus(); r["method"] = "set_focus";
          break;
        case "set_value": {
          string v = value ?? "";
          if (e.TryGetCurrentPattern(ValuePattern.Pattern, out p) && !((ValuePattern)p).Current.IsReadOnly) {
            var vp = (ValuePattern)p; Done(r, RunTimed(() => vp.SetValue(v), timeoutMs), "value_pattern");
          } else {
            try { e.SetFocus(); } catch { }
            r["method"] = "keyboard"; r["type_text"] = v; r["window_handle"] = TopHandle(e);
          }
          break;
        }
        case "toggle": {
          var tp = (TogglePattern)Need(e, TogglePattern.Pattern, "toggle");
          Done(r, RunTimed(() => tp.Toggle(), timeoutMs), "toggle_pattern");
          try { r["toggle"] = tp.Current.ToggleState.ToString().ToLowerInvariant(); } catch { }
          break;
        }
        case "select": {
          var sp = (SelectionItemPattern)Need(e, SelectionItemPattern.Pattern, "select");
          Done(r, RunTimed(() => sp.Select(), timeoutMs), "selection_item_pattern");
          break;
        }
        case "expand":
        case "collapse": {
          var xp = (ExpandCollapsePattern)Need(e, ExpandCollapsePattern.Pattern, "expand/collapse");
          if (action == "expand") Done(r, RunTimed(() => xp.Expand(), timeoutMs), "expand_collapse_pattern");
          else Done(r, RunTimed(() => xp.Collapse(), timeoutMs), "expand_collapse_pattern");
          break;
        }
        case "scroll_into_view": {
          var sp = (ScrollItemPattern)Need(e, ScrollItemPattern.Pattern, "scroll_into_view");
          sp.ScrollIntoView(); r["method"] = "scroll_item_pattern";
          var box = Box(e, false); if (box != null) r["box"] = box;
          break;
        }
        case "get_value":
          Read(e, r, maxChars, timeoutMs);   // uia-walk.cs: bounded by timeout_ms, UIA_TIMEOUT when it overruns
          break;
        default:
          throw new Exception("BAD_ARGS: unknown ui action '" + action + "' (invoke/click/focus/set_value/toggle/select/expand/collapse/scroll_into_view/get_value)");
      }
    }
    catch (ElementNotAvailableException) { throw new Exception("STALE_REF: element " + id + " no longer exists; take a fresh ui_tree/ui_find"); }
    catch (ElementNotEnabledException) { throw new Exception("ELEMENT_DISABLED: element " + id + " is disabled"); }
    catch (InvalidOperationException ex) { throw new Exception("UIA_INVALID_OP: " + ex.Message); }
    return r;
  }
}
'@

# ---------------- window frames: precise bounds, z-order visibility, single-window capture ----------------
$script:WIN_SRC = @'
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;
using System.Text;

public class PcCap {
  public Bitmap Bmp; public int X, Y, W, H; public string Method; public bool Occluded; public bool Offscreen;
  public string Warning; public long Handle; public string Title;
}

public static class PcWin {
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }
  [StructLayout(LayoutKind.Sequential)] public struct PT { public int X, Y; }
  delegate bool EnumProc(IntPtr h, IntPtr p);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc f, IntPtr p);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsWindow(IntPtr h);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] static extern bool GetClientRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] static extern bool ClientToScreen(IntPtr h, ref PT p);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr h, int i);
  [DllImport("user32.dll")] static extern int GetSystemMetrics(int i);
  [DllImport("user32.dll")] static extern bool PrintWindow(IntPtr h, IntPtr hdc, uint flags);
  [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr h, int attr, out RECT r, int size);
  [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr h, int attr, out int v, int size);

  static readonly Color[] Palette = new Color[] {
    Color.FromArgb(230, 25, 75), Color.FromArgb(0, 130, 200), Color.FromArgb(60, 170, 60), Color.FromArgb(245, 130, 48),
    Color.FromArgb(145, 30, 180), Color.FromArgb(0, 150, 150), Color.FromArgb(220, 40, 200), Color.FromArgb(170, 110, 40),
    Color.FromArgb(90, 90, 230), Color.FromArgb(128, 0, 0)
  };

  public static string Title(IntPtr h) { var sb = new StringBuilder(512); GetWindowText(h, sb, sb.Capacity); return sb.ToString(); }
  static string Cls(IntPtr h) { var sb = new StringBuilder(256); GetClassName(h, sb, sb.Capacity); return sb.ToString(); }

  // DWM extended frame = what you actually see (GetWindowRect adds ~7px invisible resize borders on Win10/11)
  public static Rectangle FrameRect(IntPtr h) {
    RECT r;
    if (DwmGetWindowAttribute(h, 9, out r, Marshal.SizeOf(typeof(RECT))) == 0 && r.R > r.L && r.B > r.T)
      return Rectangle.FromLTRB(r.L, r.T, r.R, r.B);
    GetWindowRect(h, out r);
    return Rectangle.FromLTRB(r.L, r.T, r.R, r.B);
  }
  public static Rectangle ClientRectScreen(IntPtr h) {
    RECT c; GetClientRect(h, out c);
    PT p = new PT(); ClientToScreen(h, ref p);
    return new Rectangle(p.X, p.Y, c.R - c.L, c.B - c.T);
  }
  static Rectangle Virtual() { return new Rectangle(GetSystemMetrics(76), GetSystemMetrics(77), GetSystemMetrics(78), GetSystemMetrics(79)); }
  static bool Cloaked(IntPtr h) { int v; return DwmGetWindowAttribute(h, 14, out v, 4) == 0 && v != 0; }
  // WS_EX_TRANSPARENT click-through overlays (game/GPU overlays) do not hide what is below them
  static bool ClickThrough(IntPtr h) { return (GetWindowLong(h, -20) & 0x20) != 0; }
  static bool Shown(IntPtr h) { return IsWindowVisible(h) && !IsIconic(h) && !Cloaked(h) && !ClickThrough(h); }

  // shown top-level windows, top of z-order first
  static List<IntPtr> ZOrder() {
    var l = new List<IntPtr>();
    EnumWindows((h, p) => { if (Shown(h)) l.Add(h); return true; }, IntPtr.Zero);
    return l;
  }

  static double Area(Region rg) {
    double a = 0;
    using (var m = new Matrix()) foreach (var s in rg.GetRegionScans(m)) a += (double)s.Width * s.Height;
    return a;
  }

  static string ProcName(uint pid, Dictionary<uint, string> cache) {
    string n;
    if (cache.TryGetValue(pid, out n)) return n;
    try { n = Process.GetProcessById((int)pid).ProcessName; } catch { n = ""; }
    cache[pid] = n; return n;
  }

  static string Short(string s, int n) { return s.Length > n ? s.Substring(0, n - 1) + "~" : s; }

  // Lists app windows that are visible inside the captured area (index 1 = topmost) and optionally draws
  // their visible outline + "[n] title" on bmp. ox/oy = screen coords of the bitmap's top-left, scale = image/screen.
  public static List<Dictionary<string, object>> Annotate(Bitmap bmp, int ox, int oy, double scale, string filter, bool draw) {
    var cap = new Rectangle(ox, oy, (int)Math.Ceiling(bmp.Width / scale), (int)Math.Ceiling(bmp.Height / scale));
    var vr = Virtual();
    var covered = new Region(); covered.MakeEmpty();
    var outl = new List<Dictionary<string, object>>();
    var procs = new Dictionary<uint, string>();
    IntPtr fg = GetForegroundWindow();
    Graphics g = null; Font font = null;
    if (draw) {
      g = Graphics.FromImage(bmp);
      g.SmoothingMode = SmoothingMode.None;
      g.TextRenderingHint = System.Drawing.Text.TextRenderingHint.AntiAliasGridFit;
      font = new Font("Microsoft YaHei UI", 12f, FontStyle.Bold, GraphicsUnit.Pixel);
    }
    int idx = 0, z = 0;
    try {
      foreach (var h in ZOrder()) {
        string cls = Cls(h), t = Title(h);
        bool tray = cls == "Shell_TrayWnd" || cls == "Shell_SecondaryTrayWnd";
        bool app = t.Trim().Length > 0 && cls != "Progman" && cls != "WorkerW";
        if (!app && !tray) continue;
        var r = FrameRect(h);
        if (r.Width <= 1 || r.Height <= 1) continue;
        z++;
        if (app) {
          using (var vis = new Region(r)) {
            vis.Exclude(covered);
            vis.Intersect(vr);
            double ratio = Area(vis) / ((double)r.Width * r.Height);
            vis.Intersect(cap);
            uint pid; GetWindowThreadProcessId(h, out pid);
            string proc = ProcName(pid, procs);
            bool pass = string.IsNullOrEmpty(filter)
              || t.IndexOf(filter, StringComparison.OrdinalIgnoreCase) >= 0
              || proc.IndexOf(filter, StringComparison.OrdinalIgnoreCase) >= 0;
            if (pass && Area(vis) > 0) {
              idx++;
              var d = new Dictionary<string, object>();
              d["index"] = idx; d["handle"] = h.ToInt64(); d["title"] = t; d["process"] = proc;
              d["box"] = new int[] { r.X, r.Y, r.Width, r.Height }; d["z"] = z;
              d["visible_ratio"] = Math.Round(ratio, 2);
              if (h == fg) d["foreground"] = true;
              outl.Add(d);
              if (draw) DrawFrame(g, font, vis, r, idx, t, ox, oy, scale);
            }
          }
        }
        covered.Union(r);
      }
    } finally {
      covered.Dispose();
      if (font != null) font.Dispose();
      if (g != null) g.Dispose();
    }
    return outl;
  }

  static void DrawFrame(Graphics g, Font font, Region visScreen, Rectangle r, int idx, string title, int ox, int oy, double scale) {
    Color c = Palette[(idx - 1) % Palette.Length];
    float s = (float)scale;
    using (var img = visScreen.Clone())
    using (var m = new Matrix()) {
      m.Scale(s, s); m.Translate(-ox, -oy);       // prepend: translate first, then scale
      img.Transform(m);
      g.Clip = img;
      var rf = new RectangleF((r.X - ox) * s, (r.Y - oy) * s, r.Width * s, r.Height * s);
      using (var pen = new Pen(c, 3f)) g.DrawRectangle(pen, rf.X + 1.5f, rf.Y + 1.5f, rf.Width - 3f, rf.Height - 3f);
      // label at the top-most, left-most visible piece of the window
      RectangleF best = RectangleF.Empty;
      using (var id = new Matrix())
        foreach (var sc in img.GetRegionScans(id)) {
          if (sc.Width < 8 || sc.Height < 8) continue;
          if (best.IsEmpty || sc.Y < best.Y - 0.5f || (Math.Abs(sc.Y - best.Y) < 0.5f && sc.X < best.X)) best = sc;
        }
      if (!best.IsEmpty) {
        string text = "[" + idx + "] " + Short(title, 40);
        SizeF sz = g.MeasureString(text, font);
        float lx = best.X + 3, ly = best.Y + 3;
        using (var bg = new SolidBrush(Color.FromArgb(225, c))) g.FillRectangle(bg, lx, ly, sz.Width, sz.Height);
        g.DrawString(text, font, Brushes.White, lx, ly);
      }
      g.ResetClip();
    }
  }

  static bool Blank(Bitmap b) {
    Color first = b.GetPixel(0, 0);
    for (int i = 0; i < 16; i++)
      for (int j = 0; j < 16; j++) {
        Color p = b.GetPixel(Math.Min(b.Width - 1, i * b.Width / 16 + b.Width / 32), Math.Min(b.Height - 1, j * b.Height / 16 + b.Height / 32));
        if (p.ToArgb() != first.ToArgb()) return false;
      }
    return true;
  }

  // Precise capture of one window. method: auto (screen copy when fully visible, else PrintWindow), screen, print.
  public static PcCap Capture(long handle, bool client, string method) {
    IntPtr h = new IntPtr(handle);
    if (!IsWindow(h)) throw new Exception("WINDOW_NOT_FOUND: handle " + handle + " is not a window");
    if (IsIconic(h)) throw new Exception("WINDOW_MINIMIZED: window is minimized; restore it with pc.window_state first");
    if (!IsWindowVisible(h) || Cloaked(h)) throw new Exception("WINDOW_HIDDEN: window is hidden or on another virtual desktop");
    var box = client ? ClientRectScreen(h) : FrameRect(h);
    if (box.Width <= 0 || box.Height <= 0) throw new Exception("BAD_ARGS: window has an empty " + (client ? "client area" : "frame"));
    var res = new PcCap { X = box.X, Y = box.Y, W = box.Width, H = box.Height, Handle = handle, Title = Title(h) };
    foreach (var o in ZOrder()) {
      if (o == h) break;
      var orc = FrameRect(o);
      if (orc.Width > 1 && orc.Height > 1 && orc.IntersectsWith(box)) { res.Occluded = true; break; }
    }
    res.Offscreen = !Virtual().Contains(box);
    string m = string.IsNullOrEmpty(method) ? "auto" : method.ToLowerInvariant();
    if (m == "auto") m = (res.Occluded || res.Offscreen) ? "print" : "screen";
    if (m == "screen") {
      var bmp = new Bitmap(box.Width, box.Height);
      using (var g = Graphics.FromImage(bmp)) g.CopyFromScreen(box.X, box.Y, 0, 0, box.Size);
      res.Bmp = bmp;
      if (res.Occluded) res.Warning = "method=screen on an occluded window: other windows covering it are in the image";
    } else if (m == "print") {
      RECT wr; GetWindowRect(h, out wr);
      int ww = wr.R - wr.L, wh = wr.B - wr.T;
      if (ww <= 0 || wh <= 0) throw new Exception("CAPTURE_FAILED: empty window rect");
      var bmp = new Bitmap(box.Width, box.Height, PixelFormat.Format24bppRgb);
      using (var full = new Bitmap(ww, wh, PixelFormat.Format24bppRgb)) {
        bool ok;
        using (var g = Graphics.FromImage(full)) {
          IntPtr dc = g.GetHdc();
          try { ok = PrintWindow(h, dc, 2); } finally { g.ReleaseHdc(dc); }   // 2 = PW_RENDERFULLCONTENT
        }
        if (!ok) { bmp.Dispose(); throw new Exception("CAPTURE_FAILED: PrintWindow refused; bring the window to front and use method=screen"); }
        using (var g = Graphics.FromImage(bmp))
          g.DrawImage(full, new Rectangle(0, 0, box.Width, box.Height), new Rectangle(box.X - wr.L, box.Y - wr.T, box.Width, box.Height), GraphicsUnit.Pixel);
      }
      res.Bmp = bmp;
      if (Blank(bmp)) res.Warning = "image looks blank: this app does not render for background capture; bring it to front (pc.focus) and use method=screen";
    } else throw new Exception("BAD_ARGS: method must be auto/screen/print");
    res.Method = m;
    return res;
  }
}
'@

$script:WinReady = $false
function Ensure-Win {
  if ($script:WinReady) { return }
  try { Add-Type -ReferencedAssemblies System.Drawing -TypeDefinition $script:WIN_SRC; $script:WinReady = $true }
  catch { throw "WIN_UNAVAILABLE: $($_.Exception.Message)" }
}

$script:UiaReady = $false
$script:UIA_WALK_SRC = Join-Path $PSScriptRoot 'uia-walk.cs'
function Ensure-Uia {
  if ($script:UiaReady) { return }
  try {
    Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, WindowsBase
    $names = @('UIAutomationClient', 'UIAutomationTypes', 'WindowsBase')
    $refs = @([AppDomain]::CurrentDomain.GetAssemblies() | Where-Object { $names -contains $_.GetName().Name } | ForEach-Object { $_.Location })
    # uia-walk.cs (rest of the partial PcUia), uia-scroll.cs and uia-text.cs are appended so they land in the same assembly
    Add-Type -ReferencedAssemblies $refs -TypeDefinition ($script:UIA_SRC + [IO.File]::ReadAllText($script:UIA_WALK_SRC) +
                                                          [IO.File]::ReadAllText($script:UIA_SCROLL_SRC) + [IO.File]::ReadAllText($script:UIA_TEXT_SRC))
    # pause/stop between ScrollPattern steps (PcHalt is in the PcNative assembly, so it is wired in here)
    [PcScroll.PcUiaScroll]::HaltCheck = [Action]{ Assert-NotHalted }
    $script:UiaReady = $true
  } catch { throw "UIA_UNAVAILABLE: $($_.Exception.Message)" }
}

$VK = @{
  enter=0x0D; return=0x0D; tab=0x09; esc=0x1B; escape=0x1B; space=0x20; backspace=0x08; delete=0x2E; del=0x2E;
  insert=0x2D; home=0x24; end=0x23; pageup=0x21; pagedown=0x22; up=0x26; down=0x28; left=0x25; right=0x27;
  ctrl=0x11; control=0x11; shift=0x10; alt=0x12; win=0x5B; cmd=0x5B; capslock=0x14; printscreen=0x2C; menu=0x5D;
  volumeup=0xAF; volumedown=0xAE; volumemute=0xAD; playpause=0xB3
}
for ($i = 1; $i -le 24; $i++) { $VK["f$i"] = 0x6F + $i }

function Resolve-Vk([string]$name) {
  $k = $name.ToLowerInvariant()
  if ($VK.ContainsKey($k)) { return [uint16]$VK[$k] }
  if ($k.Length -eq 1) {
    $c = [char]$k
    if ($c -match '[a-z0-9]') { return [uint16][int][char]$k.ToUpperInvariant() }
    $s = [PcNative]::CharVk($c)
    if ($s -ne -1) { return [uint16]($s -band 0xFF) }
  }
  throw "UNKNOWN_KEY: $name"
}

# pc.key key name: 'name' wins over the 'key' alias; the app's redaction placeholder is rejected (must match key-args.mjs)
$KEY_NAME_FIELD = 'name'
$KEY_ALIAS_FIELD = 'key'
$KEY_REDACTED = '[REDACTED]'
$MSG_KEY_REDACTED_ASCII = 'BAD_ARGS: key name was redacted by the app; use pc.key {name: ...} or pc.hotkey {keys: [...]}'
function Key-Name($a) {
  $v = $a.$KEY_NAME_FIELD
  if ($null -eq $v) { $v = $a.$KEY_ALIAS_FIELD }
  $s = [string]$v
  if ($s -eq $KEY_REDACTED) { throw $MSG_KEY_REDACTED_ASCII }
  if (-not $s) { throw 'BAD_ARGS: name is required' }
  return $s
}

function Screen-Bounds {
  $x = [PcNative]::GetSystemMetrics(76); $y = [PcNative]::GetSystemMetrics(77)
  $w = [PcNative]::GetSystemMetrics(78); $h = [PcNative]::GetSystemMetrics(79)
  return @($x, $y, $w, $h)
}

# monitors sorted left-to-right so index 0 is the leftmost screen
function Monitor-List {
  $i = 0
  return @([System.Windows.Forms.Screen]::AllScreens | Sort-Object { $_.Bounds.X }, { $_.Bounds.Y } | ForEach-Object {
    @{ index = $i++; name = $_.DeviceName; primary = $_.Primary; box = @($_.Bounds.X, $_.Bounds.Y, $_.Bounds.Width, $_.Bounds.Height) } })
}

function Get-Info {
  $p = New-Object PcNative+POINT; [void][PcNative]::GetCursorPos([ref]$p)
  $fg = [PcNative]::GetForegroundWindow()
  $mons = Monitor-List
  return @{ screen = @([PcNative]::GetSystemMetrics(0), [PcNative]::GetSystemMetrics(1)); virtual = (Screen-Bounds);
            monitors = $mons; mouse = @($p.X, $p.Y); active_window = @{ handle = $fg.ToInt64(); title = [PcNative]::Title($fg) } }
}
Add-Type -AssemblyName System.Windows.Forms

function Num($v, $d) { if ($null -eq $v) { return $d } return [int]$v }

# ---------------- screenshot overlay: coordinate grid + target marks ----------------
# All labels are SCREEN coordinates (physical px), so the agent can read click targets directly
# without doing the origin/scale conversion.
$script:NICE_STEPS = @(10, 20, 25, 50, 100, 200, 250, 500, 1000, 2000, 5000)

function Grid-Step($scale, $req) {
  $minImg = 20
  if ($req -is [bool] -or [double]$req -le 0) {
    foreach ($s in $script:NICE_STEPS) { if ($s * $scale -ge 90) { return [int]$s } }
    return 5000
  }
  $s = [int]$req
  $floor = [int][Math]::Ceiling($minImg / $scale)
  if ($s -lt $floor) { $s = $floor }
  return $s
}

function Draw-Label($g, [string]$t, [double]$x, [double]$y, $font, $bg, $fg, [int]$W, [int]$H) {
  $sz = $g.MeasureString($t, $font)
  if ($x + $sz.Width -gt $W) { $x = $W - $sz.Width }
  if ($y + $sz.Height -gt $H) { $y = $H - $sz.Height }
  if ($x -lt 0) { $x = 0 }
  if ($y -lt 0) { $y = 0 }
  $g.FillRectangle($bg, [float]$x, [float]$y, [float]$sz.Width, [float]$sz.Height)
  $g.DrawString($t, $font, $fg, [float]$x, [float]$y)
}

function Draw-Grid($bmp, [int]$ox, [int]$oy, [double]$scale, [int]$step, [bool]$cross) {
  $W = $bmp.Width; $H = $bmp.Height
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::AntiAliasGridFit
  # two-tone line (dark + magenta) stays visible on both light and dark UIs
  $penA = New-Object System.Drawing.Pen ([System.Drawing.Color]::FromArgb(150, 255, 0, 200)), 1
  $penB = New-Object System.Drawing.Pen ([System.Drawing.Color]::FromArgb(90, 0, 0, 0)), 1
  $font = New-Object System.Drawing.Font 'Consolas', 11, ([System.Drawing.FontStyle]::Bold), ([System.Drawing.GraphicsUnit]::Pixel)
  $small = New-Object System.Drawing.Font 'Consolas', 10, ([System.Drawing.FontStyle]::Regular), ([System.Drawing.GraphicsUnit]::Pixel)
  $bg = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(200, 0, 0, 0))
  $bg2 = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(150, 0, 0, 0))
  $fgX = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(255, 255, 230, 0))
  $fgY = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(255, 0, 230, 255))
  $fgC = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(255, 255, 255, 255))
  $sw = $W / $scale; $sh = $H / $scale
  $xs = New-Object System.Collections.ArrayList; $ys = New-Object System.Collections.ArrayList
  for ($sx = [Math]::Ceiling($ox / $step) * $step; $sx -lt $ox + $sw; $sx += $step) {
    $ix = [int][Math]::Round(($sx - $ox) * $scale); [void]$xs.Add(@([int]$sx, $ix))
    $g.DrawLine($penB, $ix + 1, 0, $ix + 1, $H); $g.DrawLine($penA, $ix, 0, $ix, $H)
  }
  for ($sy = [Math]::Ceiling($oy / $step) * $step; $sy -lt $oy + $sh; $sy += $step) {
    $iy = [int][Math]::Round(($sy - $oy) * $scale); [void]$ys.Add(@([int]$sy, $iy))
    $g.DrawLine($penB, 0, $iy + 1, $W, $iy + 1); $g.DrawLine($penA, 0, $iy, $W, $iy)
  }
  # edge rulers: x on top/bottom (yellow), y on left/right (cyan)
  foreach ($p in $xs) {
    Draw-Label $g ([string]$p[0]) ($p[1] + 2) 0 $font $bg $fgX $W $H
    Draw-Label $g ([string]$p[0]) ($p[1] + 2) $H $font $bg $fgX $W $H
  }
  foreach ($p in $ys) {
    Draw-Label $g ([string]$p[0]) 0 ($p[1] + 2) $font $bg $fgY $W $H
    Draw-Label $g ([string]$p[0]) $W ($p[1] + 2) $font $bg $fgY $W $H
  }
  # "x,y" at every second intersection so positions in the middle of the image are readable too
  if ($cross) {
    for ($i = 1; $i -lt $xs.Count; $i += 2) {
      for ($j = 1; $j -lt $ys.Count; $j += 2) {
        # skip intersections hugging the right/bottom rulers (labels would overlap)
        if ($xs[$i][1] -gt $W - 70 -or $ys[$j][1] -gt $H - 30) { continue }
        Draw-Label $g ("{0},{1}" -f $xs[$i][0], $ys[$j][0]) ($xs[$i][1] + 2) ($ys[$j][1] + 2) $small $bg2 $fgC $W $H
      }
    }
  }
  foreach ($o in @($penA, $penB, $font, $small, $bg, $bg2, $fgX, $fgY, $fgC, $g)) { $o.Dispose() }
  return @{ x = $xs.Count; y = $ys.Count }
}

function Draw-Marks($bmp, [int]$ox, [int]$oy, [double]$scale, $marks, [string]$units = 'screen') {
  $W = $bmp.Width; $H = $bmp.Height
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
  $pen = New-Object System.Drawing.Pen ([System.Drawing.Color]::FromArgb(255, 255, 40, 40)), 2
  $halo = New-Object System.Drawing.Pen ([System.Drawing.Color]::FromArgb(200, 255, 255, 255)), 4
  $font = New-Object System.Drawing.Font 'Segoe UI', 12, ([System.Drawing.FontStyle]::Bold), ([System.Drawing.GraphicsUnit]::Pixel)
  $bg = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(230, 220, 30, 30))
  $fg = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::White)
  $out = New-Object System.Collections.ArrayList
  $n = 0
  foreach ($m in $marks) {
    $n++
    if ($m -is [array]) { $mx = [double]$m[0]; $my = [double]$m[1]; $lb = if ($m.Count -gt 2) { [string]$m[2] } else { [string]$n } }
    else { $mx = [double]$m.x; $my = [double]$m.y; $lb = if ($m.label) { [string]$m.label } else { [string]$n } }
    $ix = ($mx - $ox) * $scale; $iy = ($my - $oy) * $scale
    $inside = ($ix -ge 0 -and $iy -ge 0 -and $ix -lt $W -and $iy -lt $H)
    [void]$out.Add(@{ label = $lb; $units = @([int]$mx, [int]$my); image = @([int][Math]::Round($ix), [int][Math]::Round($iy)); visible = $inside })
    if (-not $inside) { continue }
    $r = 10
    foreach ($pp in @($halo, $pen)) {
      $g.DrawEllipse($pp, [float]($ix - $r), [float]($iy - $r), [float](2 * $r), [float](2 * $r))
      $g.DrawLine($pp, [float]($ix - $r - 6), [float]$iy, [float]($ix - 3), [float]$iy)
      $g.DrawLine($pp, [float]($ix + 3), [float]$iy, [float]($ix + $r + 6), [float]$iy)
      $g.DrawLine($pp, [float]$ix, [float]($iy - $r - 6), [float]$ix, [float]($iy - 3))
      $g.DrawLine($pp, [float]$ix, [float]($iy + 3), [float]$ix, [float]($iy + $r + 6))
    }
    Draw-Label $g ("{0} ({1},{2})" -f $lb, [int]$mx, [int]$my) ($ix + $r + 4) ($iy - $r - 16) $font $bg $fg $W $H
  }
  foreach ($o in @($pen, $halo, $font, $bg, $fg, $g)) { $o.Dispose() }
  return @($out)
}

function Find-Window($a) {
  $all = [PcNative]::Windows()
  if ($a.handle) { $hit = $all | Where-Object { $_[0] -eq [long]$a.handle } | Select-Object -First 1 }
  else {
    $kw = [string]$a.title
    if (-not $kw) { throw 'BAD_ARGS: title or handle is required' }
    $hit = $all | Where-Object { $_[1].ToLowerInvariant().Contains($kw.ToLowerInvariant()) } | Select-Object -First 1
  }
  if (-not $hit) { throw "WINDOW_NOT_FOUND: $($a.title)$($a.handle)" }
  return $hit
}

function Win-Obj($w) { @{ handle = $w[0]; title = $w[1]; box = @($w[2], $w[3], $w[4], $w[5]); minimized = $w[6]; pid = $w[7] } }

$INPUT_OPS = @('move', 'click', 'mouse_button', 'drag', 'scroll', 'type', 'key', 'hotkey')
. (Join-Path $PSScriptRoot 'host-scroll.ps1')

# root for ui_tree/ui_find: a ref, a window (title/handle) or the foreground window
function Uia-Root($a) {
  if ($a.ref) { return [PcUia]::Get([string]$a.ref) }
  if ($a.handle -or $a.title) { $w = Find-Window $a; return [PcUia]::FromHandle([long]$w[0]) }
  return [PcUia]::FromHandle([PcNative]::GetForegroundWindow().ToInt64())
}

function Ui-Action($a) {
  $act = if ($a.action) { [string]$a.action } else { 'invoke' }
  $id = [string]$a.ref
  $picked = $null
  if (-not $id) {
    # selector mode: find the index-th match inside title/handle/foreground window, then act on it
    $root = Uia-Root $a
    $idx = Num $a.index 0
    $f = [PcUia]::Find($root, [string]$a.name, [string]$a.name_contains, [string]$a.automation_id, [string]$a.type, [string]$a.'class',
                       ($idx + 1), (Num $a.max_depth 40), (Num $a.max_nodes 6000), 8000, [bool]$a.include_offscreen)
    $ms = $f['matches']
    if ($ms.Count -le $idx) { throw "ELEMENT_NOT_FOUND: no element matches the selector (found $($ms.Count), scanned $($f['scanned']), truncated=$($f['truncated']))" }
    $picked = $ms[$idx]; $id = [string]$picked['ref']
  }
  # the selector search can take seconds; a pause/stop that lands during it must stop the action itself
  # (UIA invoke/set_value/toggle... do not go through PcNative.Send). get_value is read-only.
  if ($act -ne 'get_value') { Assert-NotHalted }
  $r = [PcUia]::Act($id, $act, [string]$a.value, (Num $a.max_chars 4000), (Num $a.timeout_ms 3000))
  if ($r.ContainsKey('click_at') -or $r.ContainsKey('type_text')) {
    $wh = [long]$r['window_handle']
    if ($wh -ne 0 -and [PcNative]::GetForegroundWindow().ToInt64() -ne $wh) { [void][PcNative]::Focus($wh) }
    # Focus ends with a 150 ms settle sleep: re-check before the click / typing that follows it
    Assert-NotHalted
  }
  if ($r.ContainsKey('click_at')) {
    $pt = $r['click_at']; $b = if ($a.button) { [string]$a.button } else { 'left' }
    [PcNative]::Move([int]$pt[0], [int]$pt[1], 80); Start-Sleep -Milliseconds 30
    [PcNative]::Click($b, (Num $a.clicks 1))
  }
  if ($r.ContainsKey('type_text')) {
    # no writable ValuePattern: select all + type (replaces the field content)
    [PcNative]::Key(0x11, $true); [PcNative]::Key(0x41, $true); [PcNative]::Key(0x41, $false); [PcNative]::Key(0x11, $false)
    Start-Sleep -Milliseconds 30
    $t = [string]$r['type_text']; [PcNative]::TypeText($t, 5); $r['typed'] = $t.Length; [void]$r.Remove('type_text')
  }
  if ($picked) { $r['element'] = $picked }
  return $r
}

function Invoke-Cmd($c) {
  $a = $c.args
  if ($null -eq $a) { $a = [pscustomobject]@{} }
  $mutating = ($INPUT_OPS -contains $c.op) -or ($c.op -eq 'ui_action' -and [string]$a.action -ne 'get_value') -or
              ($c.op -eq 'ui_scroll' -and (Ui-Scroll-Mutating $a))
  # FAILSAFE: single implementation in host-scroll.ps1 (dot-sourced above); PAUSE/STOP is checked right after it
  if ($mutating) { Assert-NotParked; Assert-NotHalted }
  switch ($c.op) {
    'info' { return Get-Info }
    'move' {
      [PcNative]::Move([int]$a.x, [int]$a.y, (Num $a.duration_ms 120)); return @{ mouse = @([int]$a.x, [int]$a.y) } }
    'click' {
      $b = if ($a.button) { [string]$a.button } else { 'left' }
      if ($null -ne $a.x) { [PcNative]::Move([int]$a.x, [int]$a.y, (Num $a.duration_ms 80)); Start-Sleep -Milliseconds 30 }
      [PcNative]::Click($b, (Num $a.clicks 1)); return @{ clicked = @($a.x, $a.y); button = $b; clicks = (Num $a.clicks 1) } }
    'mouse_button' { [PcNative]::Button(([string]$a.button), [bool]$a.down); return @{ button = $a.button; down = [bool]$a.down } }
    'drag' {
      $b = if ($a.button) { [string]$a.button } else { 'left' }
      [PcNative]::Move([int]$a.x1, [int]$a.y1, 80); Start-Sleep -Milliseconds 40
      Assert-NotParked; Assert-NotHalted
      [PcNative]::Button($b, $true); Start-Sleep -Milliseconds 60
      # a pause/stop/FAILSAFE mid-drag must not leave the button held down
      try { [PcNative]::Move([int]$a.x2, [int]$a.y2, (Num $a.duration_ms 400)); Start-Sleep -Milliseconds 60 } finally { [PcNative]::Button($b, $false) }
      return @{ dragged = @($a.x1, $a.y1, $a.x2, $a.y2) } }
    'scroll' { return Wheel-Scroll $a }
    'type' {
      $t = [string]$a.text; [PcNative]::TypeText($t, (Num $a.delay_ms 5)); return @{ typed = $t.Length } }
    'key' {
      # 'name' is the preferred field ('key' values get redacted by the app); 'key' stays as an equivalent alias
      $kn = Key-Name $a
      $vk = Resolve-Vk $kn; $n = Num $a.times 1
      for ($i = 0; $i -lt $n; $i++) { if ($i -gt 0) { Assert-NotParked; Assert-NotHalted }; [PcNative]::Key($vk, $true); [PcNative]::Key($vk, $false); Start-Sleep -Milliseconds 30 }
      return @{ pressed = $kn.ToLowerInvariant(); times = $n } }
    'hotkey' {
      $ks = @($a.keys | ForEach-Object { Resolve-Vk ([string]$_) })
      $down = New-Object System.Collections.ArrayList   # every pressed key is released even if a halt lands mid-chord
      try { foreach ($k in $ks) { Assert-NotHalted; [PcNative]::Key($k, $true); [void]$down.Add($k); Start-Sleep -Milliseconds 20 } }
      finally { $down.Reverse(); foreach ($k in $down) { [PcNative]::Key($k, $false); Start-Sleep -Milliseconds 20 } }
      return @{ hotkey = $a.keys } }
    'windows' {
      $kw = [string]$a.filter
      # iterate the List directly: piping a single object[] match would unroll it into its fields
      $res = New-Object System.Collections.ArrayList
      foreach ($w in [PcNative]::Windows()) {
        if (-not $kw -or $w[1].ToLowerInvariant().Contains($kw.ToLowerInvariant())) { [void]$res.Add((Win-Obj $w)) }
      }
      return @{ windows = @($res) } }
    'focus' {
      $w = Find-Window $a; $ok = [PcNative]::Focus([long]$w[0]); $w2 = Find-Window @{ handle = $w[0] }
      return @{ focused = $ok; window = (Win-Obj $w2) } }
    'window_state' {
      $w = Find-Window $a; $cmd = @{ minimize = 6; maximize = 3; restore = 9 }[[string]$a.state]
      if ($null -eq $cmd) { throw 'BAD_ARGS: state must be minimize/maximize/restore' }
      [void][PcNative]::ShowWindow([IntPtr]::new([long]$w[0]), $cmd); return @{ window = $w[1]; state = $a.state } }
    'screenshot' {
      $cap = $null
      if ($null -ne $a.window) {
        # precise single-window capture (DWM frame or client area), works behind other windows via PrintWindow
        Ensure-Win
        $wv = $a.window
        if ($wv -is [string]) { $wh = [long](Find-Window @{ title = $wv })[0] } else { $wh = [long]$wv }
        $cap = [PcWin]::Capture($wh, [bool]$a.client, [string]$a.method)
        $bmp = $cap.Bmp; $x = $cap.X; $y = $cap.Y; $w = $cap.W; $h = $cap.H
      } else {
        if ($null -ne $a.region) { $x = [int]$a.region[0]; $y = [int]$a.region[1]; $w = [int]$a.region[2]; $h = [int]$a.region[3] }
        elseif ([string]$a.monitor -eq 'all') { $vb = Screen-Bounds; $x = $vb[0]; $y = $vb[1]; $w = $vb[2]; $h = $vb[3] }
        else {
          $mons = Monitor-List
          $m = if ($null -ne $a.monitor) { $mons[[int]$a.monitor] } else { $mons | Where-Object { $_.primary } | Select-Object -First 1 }
          if ($null -eq $m) { throw "BAD_ARGS: monitor index out of range (0..$($mons.Count - 1))" }
          $x = $m.box[0]; $y = $m.box[1]; $w = $m.box[2]; $h = $m.box[3]
        }
        $bmp = New-Object System.Drawing.Bitmap $w, $h
        $g0 = [System.Drawing.Graphics]::FromImage($bmp)
        $g0.CopyFromScreen($x, $y, 0, 0, (New-Object System.Drawing.Size $w, $h)); $g0.Dispose()
      }
      $scale = 1.0
      $maxw = Num $a.max_width 0
      if ($maxw -gt 0 -and $w -gt $maxw) {
        $scale = $maxw / $w; $nw = $maxw; $nh = [int][Math]::Round($h * $scale)
        $small = New-Object System.Drawing.Bitmap $nw, $nh
        $g2 = [System.Drawing.Graphics]::FromImage($small)
        $g2.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
        $g2.DrawImage($bmp, 0, 0, $nw, $nh); $g2.Dispose(); $bmp.Dispose(); $bmp = $small
      }
      $dir = Split-Path -Parent ([string]$c.path)
      if (-not (Test-Path $dir)) { [void](New-Item -ItemType Directory -Path $dir) }
      $out = @{ path = [string]$c.path; origin = @($x, $y); size = @($bmp.Width, $bmp.Height); scale = $scale }
      if ($cap) {
        $out.window = @{ handle = $cap.Handle; title = $cap.Title; box = @($cap.X, $cap.Y, $cap.W, $cap.H); method = $cap.Method;
                         occluded = $cap.Occluded; offscreen = $cap.Offscreen; client = [bool]$a.client }
        if ($cap.Warning) { $out.warning = $cap.Warning }
      }
      # grid/marks label origin: screen coords by default; window-local (0,0 = captured box top-left) on request
      $units = 'screen'; $lx = $x; $ly = $y
      if ($cap -and [string]$a.grid_units -eq 'window') { $units = 'window'; $lx = 0; $ly = 0 }
      $wantGrid = ($null -ne $a.grid) -and ($a.grid -ne $false)
      $wantMarks = ($null -ne $a.marks) -and (@($a.marks).Count -gt 0)
      $wantWins = (-not $cap) -and ($null -ne $a.windows) -and ($a.windows -ne $false)
      if (($wantGrid -or $wantMarks -or $wantWins) -and $a.with_clean) {
        $cp = [IO.Path]::ChangeExtension([string]$c.path, $null).TrimEnd('.') + '-clean.png'
        $bmp.Save($cp, [System.Drawing.Imaging.ImageFormat]::Png); $out.clean_path = $cp
      }
      if ($wantGrid) {
        $step = Grid-Step $scale $a.grid
        $cross = ([string]$a.grid_labels -ne 'edges')
        $cnt = Draw-Grid $bmp $lx $ly $scale $step $cross
        $out.grid = @{ step = $step; lines = @($cnt.x, $cnt.y); labels = $(if ($cross) { 'edges+cross' } else { 'edges' }); units = $units }
      }
      if ($wantWins) {
        Ensure-Win
        $flt = if ($a.windows -is [string]) { [string]$a.windows } else { '' }
        $out.windows = @([PcWin]::Annotate($bmp, $x, $y, $scale, $flt, $true))
      }
      # @() : a function returning a one-element array gets unrolled by PowerShell
      if ($wantMarks) { $out.marks = @(Draw-Marks $bmp $lx $ly $scale $a.marks $units) }
      $bmp.Save([string]$c.path, [System.Drawing.Imaging.ImageFormat]::Png)
      $bmp.Dispose(); return $out }
    'pixel' {
      $bmp = New-Object System.Drawing.Bitmap 1, 1; $g = [System.Drawing.Graphics]::FromImage($bmp)
      $g.CopyFromScreen([int]$a.x, [int]$a.y, 0, 0, (New-Object System.Drawing.Size 1, 1))
      $px = $bmp.GetPixel(0, 0); $g.Dispose(); $bmp.Dispose()
      return @{ pixel = @([int]$a.x, [int]$a.y); rgb = @($px.R, $px.G, $px.B); hex = ('#{0:X2}{1:X2}{2:X2}' -f $px.R, $px.G, $px.B) } }
    'clipboard_get' { return @{ text = [System.Windows.Forms.Clipboard]::GetText() } }
    'clipboard_set' { [System.Windows.Forms.Clipboard]::SetText([string]$a.text); return @{ length = ([string]$a.text).Length } }
    'ui_tree' {
      Ensure-Uia; $root = Uia-Root $a
      return [PcUia]::Tree($root, (Num $a.max_depth 30), (Num $a.max_nodes 400), (Num $a.timeout_ms 6000),
                           [bool]$a.include_offscreen, [bool]$a.interactive_only) }
    'ui_find' {
      Ensure-Uia; $root = Uia-Root $a
      return [PcUia]::Find($root, [string]$a.name, [string]$a.name_contains, [string]$a.automation_id, [string]$a.type, [string]$a.'class',
                           (Num $a.max_results 20), (Num $a.max_depth 40), (Num $a.max_nodes 6000), (Num $a.timeout_ms 8000),
                           [bool]$a.include_offscreen) }
    'ui_at' { Ensure-Uia; return [PcUia]::At([int]$a.x, [int]$a.y) }
    'ui_focused' { Ensure-Uia; return [PcUia]::Focused() }
    'ui_action' { Ensure-Uia; return Ui-Action $a }
    'ui_scroll' { Ensure-Uia; return Ui-Scroll $a }
    'ui_text' { Ensure-Uia; return Ui-Text $a }
    'ping' { return @{ pong = $true; pid = $PID } }
    default { throw "UNKNOWN_OP: $($c.op)" }
  }
}

[Console]::Out.WriteLine((@{ id = 0; ok = $true; result = @{ ready = $true; pid = $PID } } | ConvertTo-Json -Compress))
[Console]::Out.Flush()
while ($null -ne ($line = [Console]::In.ReadLine())) {
  if (-not $line.Trim()) { continue }
  $id = $null
  try {
    $c = $line | ConvertFrom-Json; $id = $c.id
    $r = Invoke-Cmd $c
    $resp = @{ id = $id; ok = $true; result = $r }
  } catch {
    # .NET exceptions from static calls arrive wrapped ("Exception calling X ..."); report the innermost
    # message so the "CODE: detail" prefix survives for the worker
    $ex = $_.Exception
    while ($null -ne $ex.InnerException) { $ex = $ex.InnerException }
    $resp = @{ id = $id; ok = $false; error = $ex.Message }
  }
  [Console]::Out.WriteLine(($resp | ConvertTo-Json -Compress -Depth 7))
  [Console]::Out.Flush()
}
