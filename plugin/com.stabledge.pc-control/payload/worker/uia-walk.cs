// pc-control host: UIA tree walk (ui_tree / ui_find), get_value read and the timed-call primitive. KEEP THIS FILE
// PURE ASCII. Not compiled on its own: Ensure-Uia (host.ps1) appends it to $script:UIA_SRC (with uia-scroll.cs) in ONE
// Add-Type call; it is the second part of the partial class PcUia. Like halt-native.cs it carries no using directives
// (they would land after PcUia and fail to compile), so every type name is fully qualified.
//
// Time bounds: every cross-process UIA call of a walk (the root GetUpdatedCache, each node's FindAll) runs on a
// background thread (a reusable Lane, see below) and is given at most the time left of the walk's budget. A provider stuck on one
// node no longer holds the walk past timeout_ms: the call is abandoned and the walk returns what it found so far with
// truncated:true + timeout:true. get_value runs its reads the same way and fails with UIA_TIMEOUT. Abandoned threads
// only ever read (FindAll, GetUpdatedCache, property and pattern getters): they cannot send input, and their results
// are written to a per-call holder the caller no longer looks at. host.ps1 lives as long as the worker, so an app that
// keeps hanging would pile abandoned readers up: they are counted until their call returns, and while
// MAX_ABANDONED_READERS are pending no new read thread is started (walks and get_value fail fast instead).
public static partial class PcUia {
  // RunTimed never waits less than this: an Invoke that opens a modal dialog needs a moment to return.
  // uia-scroll.cs Budget refers to it (a budget left below it cannot start a call without overrunning)
  internal const int RunTimedFloorMs = 200;
  const int ReadDefaultMaxChars = 4000;
  const string KeyTimeout = "timeout";
  const string TreeBudgetHint = "budget hit: narrow with ui_find, or ui_tree {ref} on a sub-element, or raise max_nodes/timeout_ms";
  const string TimeoutHint = "the app's UI Automation stopped answering; the result is partial, retry or switch to screenshots";
  // {0} = ms waited
  const string ReadTimeoutTemplate = "UIA_TIMEOUT: get_value did not return within {0} ms (the app's UI Automation is not responding)";
  const string StaleRoot = "STALE_REF: the root element no longer exists";
  internal const int MAX_ABANDONED_READERS = 4;
  // {0} = abandoned reads still pending
  const string SaturatedTemplate = "the app's UI Automation is persistently unresponsive: {0} earlier reads are still stuck, "
                                 + "no new read was started; wait and retry, or switch to screenshots";
  const string ReadSaturatedPrefix = "UIA_TIMEOUT: get_value not started, ";
  const int TicketRunning = 0, TicketDone = 1, TicketAbandoned = 2;
  static int abandonedReaders;

  // state of one read call, shared by the reader thread and the waiter
  sealed class Ticket { public int State; }

  internal static int AbandonedReaders() { return System.Threading.Interlocked.CompareExchange(ref abandonedReaders, 0, 0); }
  static bool Saturated() { return AbandonedReaders() >= MAX_ABANDONED_READERS; }
  static string SaturatedText() { return string.Format(SaturatedTemplate, AbandonedReaders()); }

  // reader thread, once its call has returned: an abandoned reader leaves the count
  static void Finish(Ticket t) {
    if (System.Threading.Interlocked.CompareExchange(ref t.State, TicketDone, TicketRunning) == TicketAbandoned)
      System.Threading.Interlocked.Decrement(ref abandonedReaders);
  }

  // waiter, on timeout. Counted first, so the count never goes below 0; false = the call returned meanwhile
  static bool GiveUp(Ticket t) {
    System.Threading.Interlocked.Increment(ref abandonedReaders);
    if (System.Threading.Interlocked.CompareExchange(ref t.State, TicketAbandoned, TicketRunning) == TicketRunning) return true;
    System.Threading.Interlocked.Decrement(ref abandonedReaders);
    return false;
  }

  // RunFor for reads: an abandoned reader is counted until it returns. false = still running, given up
  static bool RunRead(System.Action a, int ms) {
    var tk = new Ticket();
    System.Exception err = null;
    var t = new System.Threading.Thread(() => { try { a(); } catch (System.Exception ex) { err = ex; } finally { Finish(tk); } });
    t.IsBackground = true; t.Start();
    if (!t.Join(System.Math.Max(0, ms)) && GiveUp(tk)) return false;
    if (err != null) throw err;
    return true;
  }

  // Runs a on a background thread and waits at most ms (no floor). false = still running, given up.
  internal static bool RunFor(System.Action a, int ms) {
    System.Exception err = null;
    var t = new System.Threading.Thread(() => { try { a(); } catch (System.Exception ex) { err = ex; } });
    t.IsBackground = true; t.Start();
    if (!t.Join(System.Math.Max(0, ms))) return false;
    if (err != null) throw err;
    return true;
  }

  // Some providers (Win32 buttons that open modal dialogs) block inside Invoke until the dialog closes.
  internal static bool RunTimed(System.Action a, int ms) { return RunFor(a, System.Math.Max(RunTimedFloorMs, ms)); }

  // One reusable background thread for the many short calls of a walk (a new thread per node costs ~0.15 ms, i.e.
  // ~1 s for a 6000-node walk). A call that does not return in time is abandoned together with its thread: Quit makes
  // that thread exit as soon as the stuck call comes back, and the next call starts a fresh lane.
  sealed class Lane : System.IDisposable {
    sealed class Slot {
      public readonly System.Threading.AutoResetEvent Go = new System.Threading.AutoResetEvent(false);
      public readonly System.Threading.AutoResetEvent Done = new System.Threading.AutoResetEvent(false);
      public System.Action Work; public System.Exception Err; public Ticket Tk; public volatile bool Quit;
    }
    Slot cur;

    static void Loop(Slot s) {
      while (true) {
        s.Go.WaitOne();
        if (s.Quit) return;
        try { s.Work(); } catch (System.Exception ex) { s.Err = ex; }
        Finish(s.Tk);
        s.Done.Set();
        if (s.Quit) return;
      }
    }

    // false = a still running, given up (its thread is retired), or not started: no time left / too many
    // abandoned readers pending
    public bool Run(System.Action a, int ms) {
      if (ms <= 0 || Saturated()) return false;
      if (cur == null) {
        var s = new Slot(); cur = s;
        var t = new System.Threading.Thread(() => Loop(s)); t.IsBackground = true; t.Start();
      }
      var c = cur; c.Work = a; c.Err = null; c.Tk = new Ticket(); c.Go.Set();
      if (!c.Done.WaitOne(System.Math.Max(0, ms))) {
        // retire the lane either way; Go wakes the thread if it already went back to waiting, so it exits
        c.Quit = true; cur = null; c.Go.Set();
        if (GiveUp(c.Tk)) return false;
        c.Done.WaitOne();   // returned meanwhile: Finish ran, Done is set right after it
      }
      if (c.Err != null) throw c.Err;
      return true;
    }

    public void Dispose() { if (cur != null) { cur.Quit = true; cur.Go.Set(); cur = null; } }
  }

  internal class Node { public System.Windows.Automation.AutomationElement E; public int D; }

  sealed class Kids { public System.Windows.Automation.AutomationElementCollection C; }

  // ms left of a budget; <= 0 means no further call may start
  static int Left(System.Diagnostics.Stopwatch sw, int budgetMs) {
    return (int)System.Math.Max(0, System.Math.Min(int.MaxValue, budgetMs - sw.ElapsedMilliseconds));
  }

  internal static System.Collections.Generic.List<Node> Walk(System.Windows.Automation.AutomationElement root, int maxDepth,
      int maxNodes, int budgetMs, bool offscreen, System.Func<System.Windows.Automation.AutomationElement, bool> keep,
      int keepLimit, out bool truncated, out int scanned) {
    bool timedOut;
    return Walk(root, maxDepth, maxNodes, budgetMs, offscreen, keep, keepLimit, out truncated, out scanned, out timedOut);
  }

  // Depth-first walk in document order with node/time budgets. keep==null collects every node.
  // timedOut = stopped by the time budget (between nodes, or a call given up); truncated is then true as well.
  internal static System.Collections.Generic.List<Node> Walk(System.Windows.Automation.AutomationElement root, int maxDepth,
      int maxNodes, int budgetMs, bool offscreen, System.Func<System.Windows.Automation.AutomationElement, bool> keep,
      int keepLimit, out bool truncated, out int scanned, out bool timedOut) {
    var sw = System.Diagnostics.Stopwatch.StartNew();
    truncated = false; scanned = 0; timedOut = false;
    var outl = new System.Collections.Generic.List<Node>();
    using (var lane = new Lane()) {
      var holder = new Node[1];
      var req = Req();
      bool done;
      try { done = lane.Run(() => holder[0] = new Node { E = root.GetUpdatedCache(req), D = 0 }, Left(sw, budgetMs)); }
      catch (System.Windows.Automation.ElementNotAvailableException) { throw new System.Exception(StaleRoot); }
      if (!done) { truncated = true; timedOut = true; return outl; }
      var stack = new System.Collections.Generic.Stack<Node>();
      stack.Push(holder[0]);
      while (stack.Count > 0) {
        if (scanned >= maxNodes) { truncated = true; break; }
        if (sw.ElapsedMilliseconds >= budgetMs) { truncated = true; timedOut = true; break; }
        var n = stack.Pop();
        scanned++;
        // keep / B below read cached properties only (no cross-process call)
        if (keep == null || keep(n.E)) {
          outl.Add(n);
          if (keep != null && outl.Count >= keepLimit) break;
        }
        if (n.D >= maxDepth) continue;
        // a cache request is activated per thread, so it is activated on the lane thread that runs FindAll
        var kids = new Kids(); var parent = n.E;
        try {
          done = lane.Run(() => {
            using (req.Activate())
              kids.C = parent.FindAll(System.Windows.Automation.TreeScope.Children, System.Windows.Automation.Automation.ControlViewCondition);
          }, Left(sw, budgetMs));
        } catch { continue; }
        if (!done) { truncated = true; timedOut = true; break; }
        for (int i = kids.C.Count - 1; i >= 0; i--) {
          var k = kids.C[i];
          if (!offscreen && B(k, System.Windows.Automation.AutomationElement.IsOffscreenProperty, true)) continue;
          stack.Push(new Node { E = k, D = n.D + 1 });
        }
      }
    }
    return outl;
  }

  static System.Collections.Generic.Dictionary<string, object> WalkResult(string listKey, System.Collections.Generic.List<object> list,
      int scanned, bool trunc, bool timedOut, System.Diagnostics.Stopwatch sw) {
    var res = new System.Collections.Generic.Dictionary<string, object>();
    res[listKey] = list; res["count"] = list.Count; res["scanned"] = scanned;
    res["truncated"] = trunc; res["elapsed_ms"] = sw.ElapsedMilliseconds;
    if (timedOut) res[KeyTimeout] = true;
    return res;
  }

  public static System.Collections.Generic.Dictionary<string, object> Tree(System.Windows.Automation.AutomationElement root,
      int maxDepth, int maxNodes, int budgetMs, bool offscreen, bool interactiveOnly) {
    var sw = System.Diagnostics.Stopwatch.StartNew();
    bool trunc, timedOut; int scanned;
    var nodes = Walk(root, maxDepth, maxNodes, budgetMs, offscreen, null, 0, out trunc, out scanned, out timedOut);
    var list = new System.Collections.Generic.List<object>();
    foreach (var n in nodes) {
      if (interactiveOnly && n.D > 0 && !Interactive(n.E)) continue;
      list.Add(Describe(n.E, n.D, true));
    }
    var res = WalkResult("elements", list, scanned, trunc, timedOut, sw);
    if (trunc) res["hint"] = timedOut ? TreeBudgetHint + "; " + WalkTimeoutHint() : TreeBudgetHint;
    return res;
  }

  static string WalkTimeoutHint() { return Saturated() ? SaturatedText() : TimeoutHint; }

  static bool Same(string a, string b) { return string.Equals(a, b, System.StringComparison.OrdinalIgnoreCase); }

  static bool Match(System.Windows.Automation.AutomationElement e, string name, string nameContains, string aid, string type, string cls) {
    string n = S(e, System.Windows.Automation.AutomationElement.NameProperty, true) ?? "";
    if (!string.IsNullOrEmpty(name) && !Same(n.Trim(), name.Trim())) return false;
    if (!string.IsNullOrEmpty(nameContains) && n.IndexOf(nameContains, System.StringComparison.OrdinalIgnoreCase) < 0) return false;
    if (!string.IsNullOrEmpty(aid) && !Same(S(e, System.Windows.Automation.AutomationElement.AutomationIdProperty, true) ?? "", aid)) return false;
    if (!string.IsNullOrEmpty(cls) && !Same(S(e, System.Windows.Automation.AutomationElement.ClassNameProperty, true) ?? "", cls)) return false;
    if (!string.IsNullOrEmpty(type) && !Same(TypeName(e, true), type)) return false;
    return true;
  }

  public static System.Collections.Generic.Dictionary<string, object> Find(System.Windows.Automation.AutomationElement root,
      string name, string nameContains, string aid, string type, string cls,
      int maxResults, int maxDepth, int maxNodes, int budgetMs, bool offscreen) {
    if (string.IsNullOrEmpty(name) && string.IsNullOrEmpty(nameContains) && string.IsNullOrEmpty(aid)
        && string.IsNullOrEmpty(type) && string.IsNullOrEmpty(cls))
      throw new System.Exception("BAD_ARGS: give at least one of name/name_contains/automation_id/type/class");
    var sw = System.Diagnostics.Stopwatch.StartNew();
    bool trunc, timedOut; int scanned;
    var nodes = Walk(root, maxDepth, maxNodes, budgetMs, offscreen,
                     el => Match(el, name, nameContains, aid, type, cls), System.Math.Max(1, maxResults),
                     out trunc, out scanned, out timedOut);
    var list = new System.Collections.Generic.List<object>();
    foreach (var n in nodes) list.Add(Describe(n.E, n.D, true));
    var res = WalkResult("matches", list, scanned, trunc, timedOut, sw);
    if (timedOut) res["hint"] = WalkTimeoutHint();
    return res;
  }

  // get_value: all reads run on one background thread into a private dictionary, copied into r only if they finished
  // within timeoutMs (RunTimed floor applies). Abandoned -> UIA_TIMEOUT, r is left untouched.
  static void Read(System.Windows.Automation.AutomationElement e, System.Collections.Generic.Dictionary<string, object> r,
                   int maxChars, int timeoutMs) {
    var got = new System.Collections.Generic.Dictionary<string, object>();
    ReadBounded(() => ReadNow(e, got, maxChars), timeoutMs);
    foreach (var kv in got) r[kv.Key] = kv.Value;
  }

  // the time bound of Read, separate so tests/check-host.ps1 can drive it with a stuck action (no UIA needed)
  static void ReadBounded(System.Action read, int timeoutMs) {
    if (Saturated()) throw new System.Exception(ReadSaturatedPrefix + SaturatedText());
    int waitMs = System.Math.Max(RunTimedFloorMs, timeoutMs);
    if (!RunRead(read, waitMs)) throw new System.Exception(string.Format(ReadTimeoutTemplate, waitMs));
  }

  static void ReadNow(System.Windows.Automation.AutomationElement e, System.Collections.Generic.Dictionary<string, object> r, int maxChars) {
    if (maxChars <= 0) maxChars = ReadDefaultMaxChars;
    r["type"] = TypeName(e, false);
    string n = S(e, System.Windows.Automation.AutomationElement.NameProperty, false); if (!string.IsNullOrEmpty(n)) r["name"] = n;
    object p;
    if (e.TryGetCurrentPattern(System.Windows.Automation.ValuePattern.Pattern, out p)) {
      var vp = (System.Windows.Automation.ValuePattern)p; string v = vp.Current.Value ?? "";
      r["value"] = v.Length > maxChars ? v.Substring(0, maxChars) : v;
      r["value_length"] = v.Length; r["readonly"] = vp.Current.IsReadOnly;
    }
    if (e.TryGetCurrentPattern(System.Windows.Automation.TextPattern.Pattern, out p)) {
      try { r["text"] = ((System.Windows.Automation.TextPattern)p).DocumentRange.GetText(maxChars); } catch { }
    }
    if (e.TryGetCurrentPattern(System.Windows.Automation.TogglePattern.Pattern, out p))
      r["toggle"] = ((System.Windows.Automation.TogglePattern)p).Current.ToggleState.ToString().ToLowerInvariant();
    if (e.TryGetCurrentPattern(System.Windows.Automation.SelectionItemPattern.Pattern, out p))
      r["selected"] = ((System.Windows.Automation.SelectionItemPattern)p).Current.IsSelected;
    if (e.TryGetCurrentPattern(System.Windows.Automation.SelectionPattern.Pattern, out p)) {
      try {
        var names = new System.Collections.Generic.List<string>();
        foreach (System.Windows.Automation.AutomationElement s in ((System.Windows.Automation.SelectionPattern)p).Current.GetSelection())
          names.Add(s.Current.Name);
        r["selection"] = names.ToArray();
      } catch { }
    }
    if (e.TryGetCurrentPattern(System.Windows.Automation.ExpandCollapsePattern.Pattern, out p))
      r["expand"] = ((System.Windows.Automation.ExpandCollapsePattern)p).Current.ExpandCollapseState.ToString().ToLowerInvariant();
    var box = Box(e, false); if (box != null) r["box"] = box;
  }
}
