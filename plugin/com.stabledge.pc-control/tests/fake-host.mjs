// pc.scroll_until 单测共用的假宿主（注入假 hostCall / 时钟，不碰真实宿主与输入）。不是测试文件本身。
export const HIT = { ref: "e9", type: "listitem", name: "目标", box: [10, 20, 30, 40] };
export const CONTAINER = { ref: "e2", type: "list", box: [0, 0, 200, 100] };
export const CLOCK_START = 1000;
export const TEXT_HIT = { found: true, method: "text_pattern", box: [12, 34, 56, 18], text: "目标文字", element: { ref: "e5", type: "document" } };

export function hostError(code, message = "x") {
  const e = new Error(`${code}: ${message}`);
  e.code = code;
  return e;
}

/* 可编排的假宿主：visibleAfter = 第几次滚动后目标可见（0 = 开局可见，Infinity = 永不）；
 * textAfter = 第几次滚动后正文文字可见（ui_text） */
export function fakeHost({ visibleAfter = Infinity, pattern = true, movesFor = Infinity, scrollError = null, offscreenHit = false,
  textAfter = Infinity } = {}) {
  const calls = [];
  let scrolls = 0;
  const clock = { t: CLOCK_START };
  const hostCall = async (op, args) => {
    calls.push({ op, args });
    switch (op) {
      case "info": return { active_window: { handle: 4242, title: "记事本" } };
      case "ui_find":
        if (args.name === CONTAINER.type) return { matches: [CONTAINER] };
        if (scrolls >= visibleAfter) return { matches: [HIT] };
        return { matches: offscreenHit ? [{ ...HIT, box: undefined }] : [] };
      case "ui_scroll":
        if (!pattern) throw hostError("NOT_SUPPORTED");
        // get 是只读的：返回当前位置（复查时与滚动后的 after 一致）
        if (args.action === "get") return { element: CONTAINER, before: { vertical_percent: scrolls }, after: { vertical_percent: scrolls }, moved: false };
        if (scrollError) throw scrollError;
        { const moved = scrolls < movesFor; if (moved) scrolls++; return { element: CONTAINER, after: { vertical_percent: scrolls }, moved }; }
      case "scroll":
        if (scrollError) throw scrollError;
        scrolls++; return { scrolled: args.amount, events: 1 };
      case "ui_text": return scrolls >= textAfter ? TEXT_HIT : { found: false };
      case "ui_tree": return { elements: [{ ref: "e1", box: [100, 100, 400, 300] }] };
      case "ui_action": return { box: CONTAINER.box };
      default: throw new Error(`unexpected op ${op}`);
    }
  };
  const deps = { hostCall, now: () => clock.t, sleep: async (ms) => { clock.t += ms; } };
  return { deps, calls, clock, ops: () => calls.map((c) => c.op) };
}

export const pct = (v) => ({ vertical_percent: v });

/* 脚本化宿主：scrolls[i] = 第 i 次 scroll 的 {moved, before, after}，rechecks[j] = 第 j 次复查（get）的 after；
 * 第一次 get 是探测，返回 start；foundAfter = 第几次 scroll 之后目标可见；cost(op, args) = 该调用消耗的模拟时间。
 * calls[].t 是调用发出时的模拟时钟。 */
export function scripted({ scrolls = [], rechecks = [], start = pct(0), foundAfter = Infinity, cost = () => 0 } = {}) {
  const h = fakeHost();
  let n = 0; let g = 0;
  h.deps.hostCall = async (op, args) => {
    h.calls.push({ op, args, t: h.clock.t });
    h.clock.t += cost(op, args);
    if (op === "ui_find") return { matches: n >= foundAfter ? [HIT] : [] };
    if (op !== "ui_scroll") throw new Error(`unexpected op ${op}`);
    if (args.action === "get") {
      const after = h.calls.filter((c) => c.op === "ui_scroll").length === 1 ? start : rechecks[g++];
      return { element: CONTAINER, before: after, after, moved: false };
    }
    const s = scrolls[n++] ?? { moved: false, before: start, after: start };
    return { element: CONTAINER, ...s };
  };
  h.scrollCalls = () => h.calls.filter((c) => c.op === "ui_scroll" && c.args.action === "scroll");
  h.inputCalls = () => h.calls.filter((c) => c.op === "scroll" || (c.op === "ui_scroll" && c.args.action === "scroll"));
  return h;
}
