// pc-control host: visible text search (host op ui_text, used by pc.scroll_until text_contains). KEEP THIS FILE PURE ASCII.
// Not compiled on its own: Ensure-Uia (host.ps1) appends it after uia-scroll.cs in the same Add-Type call, so it can use
// PcUia's internal members and PcUiaScroll.Budget. The usings sit inside the namespace for the same reason as there.
// Read-only: nothing here sends input. Every cross-process UIA call goes through Budget.Call (bounded by budget_ms).
namespace PcScroll {
  using System;
  using System.Collections.Generic;
  using System.Windows;
  using System.Windows.Automation;
  using System.Windows.Automation.Text;

  public static class PcUiaText {
    // names of the Budget.Call sites (reported in the timeout error); distinct from PcUiaScroll's
    public const string CallGetTextPattern = "TextPattern.GetPattern";
    public const string CallVisibleRanges = "TextPattern.GetVisibleRanges";
    public const string CallFindText = "TextPattern.FindText";
    public const string CallBoundingRects = "TextPattern.GetBoundingRectangles";
    public const string CallGetText = "TextPattern.GetText";
    public const string CallTextWalk = "TextSearch.Walk";
    public const string CallCacheElement = "TextSearch.CacheElement";

    public const string MethodTextPattern = "text_pattern";
    public const string MethodName = "name";
    // MUST equal host-scroll.ps1 UI_TEXT_MAX_CHARS / UI_TEXT_BUDGET_MIN_MS / UI_TEXT_BUDGET_MAX_MS and text-match.mjs
    // TEXT_CONTAINS_MAX_CHARS / FIND_MIN_TIMEOUT_MS / FIND_MAX_TIMEOUT_MS
    public const int TextMaxChars = 200;
    public const int BudgetMinMs = 500;
    public const int BudgetMaxMs = 5000;

    const int CallTimeoutMs = 3000;
    const int NoReserveMs = 0;
    // descendant walk (container without TextPattern): same limits as scroll_until's control search
    const int WalkMaxDepth = 40;
    const int WalkMaxNodes = 6000;
    const int WalkMaxCandidates = 200;
    // the walk is told to stop this much before the budget it is waited for, so it is never abandoned with its result
    const int WalkTailMs = 100;
    const int WalkCapMs = BudgetMaxMs + CallTimeoutMs;
    // TextPattern elements searched below the container, and visible ranges searched per element
    const int MaxTextElements = 8;
    const int MaxRangesPerElement = 16;
    const int MatchTextMaxChars = 200;
    const int RootDepth = 0;
    const string KeyBudgetHit = "budget_exhausted";

    static bool Out(Dictionary<string, object> r) { return r.ContainsKey(KeyBudgetHit); }

    static bool HasTextPattern(AutomationElement e) { return PcUia.B(e, AutomationElement.IsTextPatternAvailableProperty, true); }

    static string CachedName(AutomationElement e) {
      try { return e.GetCachedPropertyValue(AutomationElement.NameProperty, true) as string; } catch { return null; }
    }

    static bool NameHas(AutomationElement e, string text) {
      string n = CachedName(e);
      return n != null && n.IndexOf(text, StringComparison.OrdinalIgnoreCase) >= 0;
    }

    // first non-empty rectangle that overlaps the element's own box (view == null: element box unknown, any counts);
    // some providers (Chromium) report rectangles for text scrolled out of the viewport
    static int[] FirstBox(Rect[] rects, int[] view) {
      if (rects == null) return null;
      foreach (var rc in rects) {
        if (rc.IsEmpty || double.IsInfinity(rc.X) || double.IsNaN(rc.X) || rc.Width <= 0 || rc.Height <= 0) continue;
        if (view != null && !rc.IntersectsWith(new Rect(view[0], view[1], view[2], view[3]))) continue;
        return new int[] { (int)Math.Round(rc.X), (int)Math.Round(rc.Y), (int)Math.Round(rc.Width), (int)Math.Round(rc.Height) };
      }
      return null;
    }

    static void Hit(Dictionary<string, object> r, string method, int[] box, string text, Dictionary<string, object> element) {
      r["found"] = true; r["method"] = method; r["box"] = box;
      if (text != null) r["text"] = text;
      if (element != null) r["element"] = element;
    }

    // FindText inside the element's visible ranges. cached: the element's cached copy (null = fetch it first).
    // false = no hit (or the budget ran out: see Out(r))
    static bool SearchRanges(AutomationElement e, AutomationElement cached, int depth, string text, PcUiaScroll.Budget b,
                             Dictionary<string, object> r) {
      try {
        var c = cached;
        if (c == null && !b.Call(CallCacheElement, () => c = PcUia.Cached(e), CallTimeoutMs, NoReserveMs)) return false;
        int[] view = PcUia.Box(c, true);
        TextPattern tp = null;
        if (!b.Call(CallGetTextPattern, () => { object p; tp = e.TryGetCurrentPattern(TextPattern.Pattern, out p) ? (TextPattern)p : null; },
                    CallTimeoutMs, NoReserveMs) || tp == null) return false;
        TextPatternRange[] ranges = null;
        if (!b.Call(CallVisibleRanges, () => ranges = tp.GetVisibleRanges(), CallTimeoutMs, NoReserveMs) || ranges == null) return false;
        for (int i = 0; i < Math.Min(ranges.Length, MaxRangesPerElement); i++) {
          var rg = ranges[i]; TextPatternRange hit = null;
          if (!b.Call(CallFindText, () => hit = rg.FindText(text, false, true), CallTimeoutMs, NoReserveMs)) return false;
          if (hit == null) continue;
          Rect[] rects = null;
          if (!b.Call(CallBoundingRects, () => rects = hit.GetBoundingRectangles(), CallTimeoutMs, NoReserveMs)) return false;
          int[] box = FirstBox(rects, view);
          if (box == null) continue;   // a hit without an on-screen rectangle is not "visible"
          // the box is known: running out of budget below only drops the snippet
          string s = null;
          b.Call(CallGetText, () => s = hit.GetText(MatchTextMaxChars), CallTimeoutMs, NoReserveMs);
          // Describe reads cached properties only and registers the ref on this thread
          Hit(r, MethodTextPattern, box, s, PcUia.Describe(c, depth, true));
          return true;
        }
      }
      // providers that expose TextPattern but refuse range calls (seen in Notepad's non-document parts): no text here
      catch (NotSupportedException) { }
      catch (InvalidOperationException) { }
      catch (ElementNotAvailableException) { }
      return false;
    }

    // Looks for text in what is on screen inside e: e's own TextPattern visible ranges; else (e has no TextPattern)
    // the visible ranges of TextPattern descendants, then descendants whose Name contains text and that have a box.
    // Not found is not an error: {found:false}; budget_exhausted:true when the budget ran out first.
    public static Dictionary<string, object> Find(AutomationElement e, string text, int budgetMs) {
      if (string.IsNullOrEmpty(text) || text.Trim().Length == 0 || text.Length > TextMaxChars)
        throw new Exception("BAD_ARGS: text must be a non-blank string of at most " + TextMaxChars + " chars");
      if (budgetMs < BudgetMinMs || budgetMs > BudgetMaxMs)
        throw new Exception("BAD_ARGS: budget_ms must be " + BudgetMinMs + ".." + BudgetMaxMs);
      var r = new Dictionary<string, object>();
      r["found"] = false;
      var b = new PcUiaScroll.Budget(budgetMs, r);
      bool rootHasText = false;
      if (!b.Call(CallGetTextPattern, () => { object p; rootHasText = e.TryGetCurrentPattern(TextPattern.Pattern, out p); },
                  CallTimeoutMs, NoReserveMs)) return r;
      if (rootHasText) { SearchRanges(e, null, RootDepth, text, b, r); return r; }
      int walkMs = (int)Math.Min(BudgetMaxMs, b.Left(WalkTailMs));
      if (walkMs <= 0) { r[KeyBudgetHit] = true; return r; }
      List<PcUia.Node> nodes = null; bool trunc = false; int scanned = 0;
      try {
        if (!b.Call(CallTextWalk, () => {
              bool t; int s;
              nodes = PcUia.Walk(e, WalkMaxDepth, WalkMaxNodes, walkMs, false, el => HasTextPattern(el) || NameHas(el, text),
                                 WalkMaxCandidates, out t, out s);
              trunc = t; scanned = s;
            }, WalkCapMs, NoReserveMs)) return r;
      }
      catch (ElementNotAvailableException) { throw new Exception("STALE_REF: the search root no longer exists"); }
      r["scanned"] = scanned; r["truncated"] = trunc;
      int searched = 0;
      foreach (var n in nodes) {
        if (n.D == RootDepth || !HasTextPattern(n.E) || searched++ >= MaxTextElements) continue;
        if (SearchRanges(n.E, n.E, n.D, text, b, r) || Out(r)) return r;
      }
      // Name matches: cached properties only (no cross-process call). Documents (TextPattern) are skipped: their Name
      // is a title, not visible body text
      foreach (var n in nodes) {
        if (n.D == RootDepth || HasTextPattern(n.E) || !NameHas(n.E, text)) continue;
        var box = PcUia.Box(n.E, true);
        if (box == null) continue;
        Hit(r, MethodName, box, CachedName(n.E), PcUia.Describe(n.E, n.D, true));
        return r;
      }
      return r;
    }
  }
}
