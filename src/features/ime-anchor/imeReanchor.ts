/**
 * Windows / WebView2：切回窗口或改尺寸后，输入法组字条和候选框跑到窗口 / 屏幕左上角的前端兜底。
 *
 * ## 成因
 * 浏览器进程里的 TSF 文本库丢了 caret 布局（`GetTextExt` 拿不到位置），输入法退回默认位置。
 * 上游：MicrosoftEdge/WebView2Feedback#5675（改尺寸）、tauri-apps/wry#1908（窗口间切换）。
 * 宿主侧补发 `NotifyParentWindowPositionChanged` / `MoveFocus` 对这一类不够（#5675 报告人
 * 0–1100ms 内连发 10 次仍无效），要渲染进程真的发生一次「文本框 → 无可编辑 → 文本框」的
 * 焦点转移，让浏览器进程的 TSF 重新关联文档、重取 caret 位置。
 *
 * ## 触发（只在焦点真的落进渲染进程之后）
 * - window `focus`（主路径）：WebView2 在宿主 `MoveFocus` 或点击把焦点交给页面后才派发，
 *   不再像旧实现那样按 tauri `Focused(true)` 固定等 200ms 去猜宿主何时交还完焦点；
 * - `visibilitychange` 变为可见且页面已有焦点（最小化还原等）；
 * - tauri `Focused(true)` 只作兜底：页面已有焦点（`document.hasFocus()`）却没收到 window `focus`
 *   时才触发（项目里观察到 WebView2 失活时 DOM blur 不可靠，那时也不会有 window `focus`）；
 *   同一次激活里 DOM 事件已经触发过就不重复。一次切回宿主会报 true → false → true，
 *   兜底按「最后一次」为准：前一次重锚还没收尾时记下，收尾后再补一次；
 * - 窗口 `resize` 防抖后。
 * 触发后等 `IME_REANCHOR_TRIGGER_FRAMES` 帧再动手，原因见 `constants.ts`。
 *
 * ## 不打断
 * - 组字中（`compositionTracker.ts`）推迟到组字结束（含 compositionend 丢失的兜底）；
 * - 指针按住中（点击激活时用户可能正在拖选文字）推迟到松开；
 * - 一次重锚的 blur → focus 细节、间隔内按键 / 点击 / 焦点被移走的处理见 `reanchorSession.ts`。
 *
 * 只在 Windows 宿主启用（`index.ts`）。浏览器标签子 WebView 加载的是远端页面，这里管不到，
 * 只靠宿主侧的位置通知。关键节点经 `imeTrace` 进 host.log。
 */
import {
  IME_DOM_FOCUS_REASONS,
  IME_REANCHOR_DEFER,
  IME_REANCHOR_GAP_FALLBACK_MS,
  IME_REANCHOR_GAP_FRAMES,
  IME_REANCHOR_OUTCOME,
  IME_REANCHOR_REASON,
  IME_REANCHOR_RESIZE_DEBOUNCE_MS,
  IME_REANCHOR_TRIGGER_FRAMES,
  type ImeCompositionSettle,
  type ImeReanchorDefer,
  type ImeReanchorReason,
} from "./constants";
import { trackComposition } from "./compositionTracker";
import { isReanchorTarget } from "./editableTarget";
import { afterFrames, frameSchedulerFor, type FrameScheduler } from "./frameScheduler";
import { imeTrace } from "./imeTrace";
import {
  startReanchorSession,
  type ReanchorSession,
  type ReanchorSessionResult,
} from "./reanchorSession";

/** 订阅原生窗口焦点；回调参数为是否获焦。返回注销函数。 */
export type WindowFocusSource = (listener: (focused: boolean) => void) => Promise<() => void>;

export interface ImeReanchorGuardOptions {
  /** 注入用：默认真实 window，测试传 jsdom window。 */
  win?: Window;
  /** 原生窗口焦点来源（兜底触发）；不传则只按 DOM 事件与 `resize` 触发。 */
  focusSource?: WindowFocusSource;
  /** 帧调度；默认 rAF，测试注入可手动推进的实现。 */
  frame?: FrameScheduler;
  /** 毫秒时钟，只用于取证日志里的耗时。 */
  now?: () => number;
  /** 页面是否有焦点；默认 `document.hasFocus()`。 */
  hasFocus?: () => boolean;
  resizeDebounceMs?: number;
  triggerFrames?: number;
  gapFrames?: number;
  gapFallbackMs?: number;
}

interface Trigger {
  reason: ImeReanchorReason;
  /** 触发事件到达的时刻，用于记录「获焦 → 重锚」的延迟。 */
  at: number;
  deferredBy: ImeReanchorDefer | null;
}

interface ActiveSession {
  trigger: Trigger;
  handle: ReanchorSession | null;
}

function isDomReason(reason: ImeReanchorReason | undefined): boolean {
  return reason !== undefined && IME_DOM_FOCUS_REASONS.has(reason);
}

/**
 * 事件是派发给 window 本身的（页面获焦 / 失焦），不是元素的。
 *
 * 不拿 `event.target` 去比 `win`：`win` 可能是 window 的代理（如 vitest 的 jsdom 环境里
 * `window === globalThis`，而事件的 target 是 jsdom 内部的 Window），两者不是同一个对象。
 * 监听挂在 window 上，target 就是 currentTarget 即表示事件本来就是发给 window 的。
 */
function isWindowEvent(event: Event): boolean {
  return event.target === event.currentTarget;
}

function describeTarget(el: Element | null): string {
  return el ? el.tagName.toLowerCase() : "none";
}

/** 装上护栏，返回卸载函数。没有可编辑焦点时触发也是空操作。 */
export function installImeReanchorGuard(opts: ImeReanchorGuardOptions = {}): () => void {
  const win = opts.win ?? window;
  const doc = win.document;
  const frame = opts.frame ?? frameSchedulerFor(win);
  const now = opts.now ?? (() => win.performance.now());
  const hasFocus = opts.hasFocus ?? (() => doc.hasFocus());
  const resizeDebounceMs = opts.resizeDebounceMs ?? IME_REANCHOR_RESIZE_DEBOUNCE_MS;
  const triggerFrames = opts.triggerFrames ?? IME_REANCHOR_TRIGGER_FRAMES;
  const gapFrames = opts.gapFrames ?? IME_REANCHOR_GAP_FRAMES;
  const gapFallbackMs = opts.gapFallbackMs ?? IME_REANCHOR_GAP_FALLBACK_MS;

  let disposed = false;
  let resizeTimer: number | undefined;
  /** 等帧中的触发。 */
  let scheduled: Trigger | null = null;
  let cancelScheduled: (() => void) | null = null;
  /** 因组字 / 指针按住推迟的触发。 */
  let deferred: Trigger | null = null;
  /** 兜底触发在前一次重锚进行中到达：收尾后补一次。 */
  let rerun: Trigger | null = null;
  let session: ActiveSession | null = null;
  let pointerHeld = false;
  /** 这次激活里渲染进程已报过 window `focus`：宿主焦点事件不再重复触发。 */
  let domFocusSeen = false;

  const cancelPending = () => {
    cancelScheduled?.();
    cancelScheduled = null;
    scheduled = null;
    deferred = null;
    rerun = null;
  };

  const composition = trackComposition(win, (cause: ImeCompositionSettle) => {
    if (deferred) imeTrace("composition settled", { cause, resume: deferred.reason });
    resumeDeferred();
  });

  const onSessionDone = (entry: ActiveSession) => (result: ReanchorSessionResult) => {
    if (session === entry) session = null;
    imeTrace("reanchored", {
      reason: entry.trigger.reason,
      deferredBy: entry.trigger.deferredBy,
      outcome: result.outcome,
      refocused: result.refocused,
      gapMs: result.gapMs,
      keyInGap: result.keyInGap,
    });
    const next = rerun;
    rerun = null;
    if (next) request(next);
  };

  const attempt = (trigger: Trigger) => {
    if (disposed) return;
    if (session) {
      // 兜底触发晚于进行中的兜底重锚：那次可能早于宿主交还焦点，收尾后再来一次。
      const nativeAgain =
        trigger.reason === IME_REANCHOR_REASON.NATIVE_FOCUS &&
        session.trigger.reason === IME_REANCHOR_REASON.NATIVE_FOCUS;
      if (nativeAgain) rerun = trigger;
      return;
    }
    const blocker = composition.active()
      ? IME_REANCHOR_DEFER.COMPOSING
      : pointerHeld
        ? IME_REANCHOR_DEFER.POINTER_HELD
        : null;
    if (blocker) {
      deferred = { ...trigger, deferredBy: blocker };
      imeTrace("reanchor deferred", { reason: trigger.reason, by: blocker });
      return;
    }
    const el = doc.activeElement;
    if (!isReanchorTarget(el)) {
      imeTrace("reanchor skipped", { reason: trigger.reason, target: describeTarget(el) });
      return;
    }
    imeTrace("reanchor start", {
      reason: trigger.reason,
      deferredBy: trigger.deferredBy,
      latencyMs: now() - trigger.at,
      target: describeTarget(el),
    });
    const entry: ActiveSession = { trigger, handle: null };
    session = entry;
    entry.handle = startReanchorSession({
      win,
      el,
      frame,
      gapFrames,
      gapFallbackMs,
      now,
      onDone: onSessionDone(entry),
    });
  };

  function request(trigger: Trigger) {
    if (disposed) return;
    cancelScheduled?.();
    scheduled = trigger;
    cancelScheduled = afterFrames(frame, triggerFrames, () => {
      cancelScheduled = null;
      scheduled = null;
      attempt(trigger);
    });
  }

  function resumeDeferred() {
    if (!deferred || composition.active() || pointerHeld) return;
    const next = deferred;
    deferred = null;
    request(next);
  }

  const makeTrigger = (reason: ImeReanchorReason): Trigger => ({
    reason,
    at: now(),
    deferredBy: null,
  });

  const onWindowFocus = (event: FocusEvent) => {
    if (!isWindowEvent(event)) return;
    domFocusSeen = true;
    imeTrace("page focus", { composing: composition.active() });
    request(makeTrigger(IME_REANCHOR_REASON.WINDOW_FOCUS));
  };
  const onWindowBlur = (event: FocusEvent) => {
    if (!isWindowEvent(event)) return;
    domFocusSeen = false;
    pointerHeld = false;
    cancelPending();
    composition.reset();
    session?.handle?.end(IME_REANCHOR_OUTCOME.WINDOW_BLUR);
  };
  const onVisibility = () => {
    if (doc.visibilityState !== "visible" || !hasFocus()) return;
    request(makeTrigger(IME_REANCHOR_REASON.VISIBLE));
  };
  const onPointerDown = () => {
    pointerHeld = true;
  };
  const onPointerUp = () => {
    if (!pointerHeld) return;
    pointerHeld = false;
    resumeDeferred();
  };
  const onResize = () => {
    if (disposed) return;
    if (resizeTimer !== undefined) win.clearTimeout(resizeTimer);
    resizeTimer = win.setTimeout(() => {
      resizeTimer = undefined;
      attempt(makeTrigger(IME_REANCHOR_REASON.RESIZE));
    }, resizeDebounceMs);
  };
  const onNativeFocus = (focused: boolean) => {
    if (disposed) return;
    if (!focused) {
      // 一次切回中途宿主也会报 false（MoveFocus 让顶层失焦），DOM 触发还在途时不算失活。
      if (!isDomReason(scheduled?.reason) && !isDomReason(session?.trigger.reason)) {
        domFocusSeen = false;
      }
      return;
    }
    const pageFocused = hasFocus();
    imeTrace("native focus", { pageFocused, domFocusSeen });
    if (domFocusSeen || !pageFocused) return;
    request(makeTrigger(IME_REANCHOR_REASON.NATIVE_FOCUS));
  };

  win.addEventListener("focus", onWindowFocus);
  win.addEventListener("blur", onWindowBlur);
  win.addEventListener("resize", onResize);
  win.addEventListener("pointerdown", onPointerDown, true);
  win.addEventListener("pointerup", onPointerUp, true);
  win.addEventListener("pointercancel", onPointerUp, true);
  doc.addEventListener("visibilitychange", onVisibility);

  let unsubscribeFocus: (() => void) | null = null;
  void opts.focusSource?.(onNativeFocus).then((off) => {
    if (disposed) off();
    else unsubscribeFocus = off;
  });

  return () => {
    if (disposed) return;
    disposed = true;
    cancelPending();
    if (resizeTimer !== undefined) win.clearTimeout(resizeTimer);
    session?.handle?.end(IME_REANCHOR_OUTCOME.DISPOSED);
    win.removeEventListener("focus", onWindowFocus);
    win.removeEventListener("blur", onWindowBlur);
    win.removeEventListener("resize", onResize);
    win.removeEventListener("pointerdown", onPointerDown, true);
    win.removeEventListener("pointerup", onPointerUp, true);
    win.removeEventListener("pointercancel", onPointerUp, true);
    doc.removeEventListener("visibilitychange", onVisibility);
    composition.dispose();
    unsubscribeFocus?.();
  };
}
