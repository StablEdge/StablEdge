// pc-control host: UIA ScrollPattern support (pc.ui_scroll). KEEP THIS FILE PURE ASCII.
// Not compiled on its own: Ensure-Uia (host.ps1) appends it to $script:UIA_SRC + uia-walk.cs and compiles them in
// ONE Add-Type call, so this class lives in the same assembly as PcUia and can use its internal members
// (Req/B/Box/Describe/Cached/Walk/RunTimed). The usings sit inside the namespace because this text
// follows the PcUia declaration in the same compilation unit.
namespace PcScroll {
  using System;
  using System.Collections.Generic;
  using System.Threading;
  using System.Windows.Automation;

  public static class PcUiaScroll {
    public const string ActionGet = "get";
    public const string ActionScroll = "scroll";
    public const string ActionSetPercent = "set_percent";
    public const string DirUp = "up";
    public const string DirDown = "down";
    public const string DirLeft = "left";
    public const string DirRight = "right";
    public const string UnitLine = "line";
    public const string UnitPage = "page";
    const string Method = "scroll_pattern";
    const string KeyVPct = "vertical_percent", KeyHPct = "horizontal_percent";
    const string KeyVScrollable = "vertically_scrollable", KeyHScrollable = "horizontally_scrollable";
    const string KeyTop = "at_top", KeyBottom = "at_bottom", KeyLeft = "at_left", KeyRight = "at_right";

    // ScrollPattern percents run 0..100; async providers (Chromium) often stop a hair short of the bound
    const double PercentMin = 0.0;
    const double PercentMax = 100.0;
    const double EdgeTolerancePercent = 0.5;
    // smaller than one line of a very long document, so a real move is never mistaken for "stuck"
    const double MoveEpsilonPercent = 0.000001;
    const int PercentDecimals = 4;
    const int ViewSizeDecimals = 2;
    // lets async providers publish the new position before it is read back
    const int SettleMs = 60;
    const int CallTimeoutMs = 3000;
    // PcUia.RunTimed (uia-walk.cs) never waits less than this (its floor); a budget left below it
    // cannot start a call without overrunning the budget
    const int RunTimedFloorMs = PcUia.RunTimedFloorMs;
    // budget a scroll / set_percent call must leave behind: the settle sleep plus a minimal read-back
    const int ScrollTailMs = SettleMs + RunTimedFloorMs;
    const int NoReserveMs = 0;
    // whole ui_scroll budget (budget_ms): max / default / min. MUST equal host-scroll.ps1
    // UI_SCROLL_BUDGET_MAX_MS / UI_SCROLL_BUDGET_DEFAULT_MS / UI_SCROLL_BUDGET_MIN_MS and scroll-until.mjs
    // UI_SCROLL_BUDGET_MAX_MS / UI_SCROLL_BUDGET_MIN_MS. Every UIA scroll call is started only if the budget
    // left covers it, and its own timeout is clipped to that budget, so a call never runs past the budget;
    // the max keeps the worst case well under the worker's 30 s per-host-call timeout
    public const int ScrollBudgetMs = 15000;
    public const int BudgetDefaultMs = ScrollBudgetMs;
    public const int BudgetMinMs = 500;
    const string KeyBudgetHit = "budget_exhausted";

    // auto-target search budget (no ref/selector, or search_descendants)
    const int SearchMaxDepth = 30;
    const int SearchMaxNodes = 3000;
    const int SearchBudgetMs = 5000;
    const int SearchMaxCandidates = 200;
    // Walk bounds each of its own reads by its budget; the cap leaves room for the area reads after it
    const int SearchCapMs = SearchBudgetMs + CallTimeoutMs;

    const string FallbackHint = "; use pc.scroll (mouse wheel) or pc.scroll_until";

    // pause/stop check between scroll steps (the settle sleep sits right before the next ScrollPattern call, which
    // does not go through PcNative.Send). PcHalt lives in another Add-Type assembly, so Ensure-Uia (host.ps1) sets
    // this to Assert-NotHalted after compiling; null (e.g. tests/check-host.ps1) = no check.
    public static Action HaltCheck;

    // Name of every cross-process call made through Budget.Call; it is put into the timeout error, so a stuck
    // provider can be told apart from a stuck auto-target search. Public: tests/check-host.ps1 checks them.
    public const string CallAutoTarget = "AutoTarget.Walk";
    public const string CallGetPattern = "ScrollPattern.GetPattern";
    public const string CallCacheElement = "ScrollPattern.CacheElement";
    public const string CallReadState = "ScrollPattern.ReadState";
    public const string CallScrollVertical = "ScrollPattern.ScrollVertical";
    public const string CallScrollHorizontal = "ScrollPattern.ScrollHorizontal";
    public const string CallSetPercent = "ScrollPattern.SetScrollPercent";
    // {0} = call name, {1} = the call's own cap in ms
    public const string CallTimeoutTemplate = "UIA_ERROR: {0} call did not return within {1} ms";

    // Budget of one Run. EVERY cross-process UIA call of get / scroll / set_percent goes through Call: it is
    // started only if the budget left (minus reserveMs that must follow it) covers RunTimed's floor, and its
    // timeout is min(capMs, that budget left), so no call runs past budget_ms. Out of budget -> no error:
    // the result carries budget_exhausted:true (Abandoned = a started call was given up, its effect unknown).
    // A call that hits capMs while the budget still had room is a stuck provider -> UIA_ERROR.
    // internal: uia-text.cs (visible text search) bounds its calls with the same Budget
    internal sealed class Budget {
      readonly int ms; readonly Dictionary<string, object> r;
      readonly System.Diagnostics.Stopwatch sw = System.Diagnostics.Stopwatch.StartNew();
      public bool Abandoned;
      public Budget(int budgetMs, Dictionary<string, object> res) { ms = budgetMs; r = res; }
      public long Left(int reserveMs) { return ms - sw.ElapsedMilliseconds - reserveMs; }
      public bool Call(string name, Action a, int capMs, int reserveMs) {
        long left = Left(reserveMs);
        if (left < RunTimedFloorMs) { r[KeyBudgetHit] = true; return false; }
        int callMs = (int)Math.Min(capMs, left);
        if (PcUia.RunTimed(a, callMs)) return true;
        if (callMs < capMs) { r[KeyBudgetHit] = true; Abandoned = true; return false; }
        throw new Exception(string.Format(CallTimeoutTemplate, name, capMs));
      }
    }

    // null = the budget ran out before the state could be read
    static Dictionary<string, object> Read(ScrollPattern sp, Budget b, int reserveMs) {
      Dictionary<string, object> s = null;
      return b.Call(CallReadState, () => s = State(sp), CallTimeoutMs, reserveMs) ? s : null;
    }

    static ScrollPattern Pattern(AutomationElement e) {
      object p;
      if (!e.TryGetCurrentPattern(ScrollPattern.Pattern, out p))
        throw new Exception("NOT_SUPPORTED: element does not support ScrollPattern" + FallbackHint);
      return (ScrollPattern)p;
    }

    static bool HasPattern(AutomationElement e) { return PcUia.B(e, AutomationElement.IsScrollPatternAvailableProperty, true); }

    static bool Scrollable(AutomationElement e) {
      return HasPattern(e) && (PcUia.B(e, ScrollPattern.VerticallyScrollableProperty, true)
                               || PcUia.B(e, ScrollPattern.HorizontallyScrollableProperty, true));
    }

    // root if it is scrollable; else the largest scrollable descendant; else root if it at least has the
    // pattern (nothing to scroll right now); else NOT_SUPPORTED
    public static AutomationElement AutoTarget(AutomationElement root, int budgetMs) {
      AutomationElement r;
      try { r = root.GetUpdatedCache(PcUia.Req()); }
      catch (ElementNotAvailableException) { throw new Exception("STALE_REF: the root element no longer exists"); }
      if (Scrollable(r)) return r;
      bool trunc; int scanned;
      var nodes = PcUia.Walk(root, SearchMaxDepth, SearchMaxNodes, Math.Min(SearchBudgetMs, budgetMs), false, Scrollable,
                             SearchMaxCandidates, out trunc, out scanned);
      AutomationElement best = null; double bestArea = -1;
      foreach (var n in nodes) {
        var b = PcUia.Box(n.E, true);
        double area = b == null ? 0 : (double)b[2] * b[3];
        if (area > bestArea) { best = n.E; bestArea = area; }
      }
      if (best != null) return best;
      if (HasPattern(r)) return r;
      throw new Exception("NOT_SUPPORTED: no element with ScrollPattern found here (scanned " + scanned
                          + ", truncated=" + trunc + ")" + FallbackHint);
    }

    static object Pct(bool scrollable, double v) {
      if (!scrollable || v < PercentMin) return null;   // ScrollPattern.NoScroll == -1
      return Math.Round(v, PercentDecimals);
    }

    public static Dictionary<string, object> State(ScrollPattern sp) {
      var c = sp.Current;
      bool vs = c.VerticallyScrollable, hs = c.HorizontallyScrollable;
      double vp = c.VerticalScrollPercent, hp = c.HorizontalScrollPercent;
      var d = new Dictionary<string, object>();
      d[KeyVPct] = Pct(vs, vp);
      d[KeyHPct] = Pct(hs, hp);
      d["vertical_view_size"] = Math.Round(c.VerticalViewSize, ViewSizeDecimals);
      d["horizontal_view_size"] = Math.Round(c.HorizontalViewSize, ViewSizeDecimals);
      d[KeyVScrollable] = vs;
      d[KeyHScrollable] = hs;
      d[KeyTop] = !vs || vp <= PercentMin + EdgeTolerancePercent;
      d[KeyBottom] = !vs || vp >= PercentMax - EdgeTolerancePercent;
      d[KeyLeft] = !hs || hp <= PercentMin + EdgeTolerancePercent;
      d[KeyRight] = !hs || hp >= PercentMax - EdgeTolerancePercent;
      return d;
    }

    static bool Horizontal(string dir) { return dir == DirLeft || dir == DirRight; }

    static bool AtHardBound(Dictionary<string, object> s, string dir) {
      object p = s[Horizontal(dir) ? KeyHPct : KeyVPct];
      if (p == null) return true;
      bool forward = dir == DirDown || dir == DirRight;
      return forward ? (double)p >= PercentMax : (double)p <= PercentMin;
    }

    static bool Differs(object a, object b) {
      if (a == null || b == null) return (a == null) != (b == null);
      return Math.Abs((double)a - (double)b) > MoveEpsilonPercent;
    }

    static bool Changed(Dictionary<string, object> a, Dictionary<string, object> b) {
      return Differs(a[KeyVPct], b[KeyVPct]) || Differs(a[KeyHPct], b[KeyHPct]);
    }

    // returns how many scroll calls actually moved the view; stops early (no error) at the edge, when stuck,
    // or when the budget left cannot cover one more call (checked BEFORE each call, never after).
    // last: in = state before, out = last read state, or null if the budget ran out with the position unknown
    static int DoScroll(ScrollPattern sp, string dir, string unit, int amount, Budget b,
                        ref Dictionary<string, object> last) {
      bool horizontal = Horizontal(dir);
      bool forward = dir == DirDown || dir == DirRight;
      ScrollAmount step = unit == UnitLine
        ? (forward ? ScrollAmount.SmallIncrement : ScrollAmount.SmallDecrement)
        : (forward ? ScrollAmount.LargeIncrement : ScrollAmount.LargeDecrement);
      // only the hard bound stops us up front: the at_* flags carry a tolerance, and content can still
      // hide inside that last half percent of a long document
      if (!(bool)last[horizontal ? KeyHScrollable : KeyVScrollable]) return 0;
      int done = 0;
      for (int i = 0; i < amount; i++) {
        if (AtHardBound(last, dir)) break;
        // also before the first step: the auto-target walk / pattern reads before it can take seconds
        if (HaltCheck != null) HaltCheck();
        // the call, the settle sleep and a minimal read-back after it must all fit in the budget left
        bool finished;
        try {
          if (horizontal) finished = b.Call(CallScrollHorizontal, () => sp.ScrollHorizontal(step), CallTimeoutMs, ScrollTailMs);
          else finished = b.Call(CallScrollVertical, () => sp.ScrollVertical(step), CallTimeoutMs, ScrollTailMs);
        } catch (InvalidOperationException) { break; }   // provider refuses to go past its bound
        if (!finished) { if (b.Abandoned) last = null; break; }
        Thread.Sleep(SettleMs);
        var now = Read(sp, b, NoReserveMs);
        if (now == null) { last = null; break; }
        if (!Changed(last, now)) break;
        done++;
        last = now;
      }
      return done;
    }

    // false = the budget ran out (the set call was not started, or was abandoned: see b.Abandoned)
    static bool DoSetPercent(ScrollPattern sp, Dictionary<string, object> before, Dictionary<string, object> r,
                             Budget b, bool hasV, double v, bool hasH, double h) {
      bool useV = hasV && (bool)before[KeyVScrollable];
      bool useH = hasH && (bool)before[KeyHScrollable];
      var ignored = new List<string>();
      if (hasV && !useV) ignored.Add(KeyVPct);
      if (hasH && !useH) ignored.Add(KeyHPct);
      if (ignored.Count > 0) r["ignored"] = ignored.ToArray();
      if (!useV && !useH) return true;
      if (HaltCheck != null) HaltCheck();
      double nv = useV ? v : ScrollPattern.NoScroll, nh = useH ? h : ScrollPattern.NoScroll;
      bool finished;
      try { finished = b.Call(CallSetPercent, () => sp.SetScrollPercent(nh, nv), CallTimeoutMs, ScrollTailMs); }
      catch (InvalidOperationException ex) { throw new Exception("UIA_INVALID_OP: " + ex.Message); }
      catch (ArgumentException ex) { throw new Exception("BAD_ARGS: " + ex.Message); }
      if (!finished) return false;
      Thread.Sleep(SettleMs);
      return true;
    }

    // budget ran out before the state was known: budget_exhausted:true (set by Budget.Call), no before/after
    static Dictionary<string, object> Cut(Dictionary<string, object> r) { r["moved"] = false; return r; }

    public static Dictionary<string, object> Run(AutomationElement e, bool searchDescendants, string action, string dir,
                                                 string unit, int amount, bool hasV, double v, bool hasH, double h,
                                                 int budgetMs) {
      if (action != ActionGet && action != ActionScroll && action != ActionSetPercent)
        throw new Exception("BAD_ARGS: ui_scroll action must be get/scroll/set_percent");
      if (budgetMs < BudgetMinMs || budgetMs > ScrollBudgetMs)
        throw new Exception("BAD_ARGS: budget_ms must be " + BudgetMinMs + ".." + ScrollBudgetMs);
      var r = new Dictionary<string, object>();
      var b = new Budget(budgetMs, r);
      r["method"] = Method; r["action"] = action;
      try {
        // every cross-process read below (incl. the get path) is bounded by the budget left, see Budget.Call
        if (searchDescendants) {
          var root = e; int walkMs = (int)Math.Min(SearchBudgetMs, b.Left(NoReserveMs));
          if (!b.Call(CallAutoTarget, () => e = AutoTarget(root, walkMs), SearchCapMs, NoReserveMs)) return Cut(r);
        }
        ScrollPattern sp = null; AutomationElement cached = null;
        if (!b.Call(CallGetPattern, () => sp = Pattern(e), CallTimeoutMs, NoReserveMs)) return Cut(r);
        if (!b.Call(CallCacheElement, () => cached = PcUia.Cached(e), CallTimeoutMs, NoReserveMs)) return Cut(r);
        // Describe(.., true) reads cached properties only: no cross-process call, Register stays on this thread
        r["element"] = PcUia.Describe(cached, -1, true);
        var before = Read(sp, b, NoReserveMs);
        if (before == null) return Cut(r);
        r["before"] = before;
        var after = before; int done = 0;
        if (action == ActionScroll) { done = DoScroll(sp, dir, unit, amount, b, ref after); r["scrolls"] = done; }
        else if (action == ActionSetPercent) {
          if (DoSetPercent(sp, before, r, b, hasV, v, hasH, h)) after = Read(sp, b, NoReserveMs);
          else if (b.Abandoned) after = null;
        }
        // after unknown (budget ran out mid-way): omit it; moved is then only what was verified
        if (after != null) r["after"] = after;
        r["moved"] = after != null ? Changed(before, after) : done > 0;
      }
      catch (ElementNotAvailableException) { throw new Exception("STALE_REF: the scroll element no longer exists; take a fresh ui_find"); }
      catch (ElementNotEnabledException) { throw new Exception("ELEMENT_DISABLED: the scroll element is disabled"); }
      return r;
    }
  }
}
