/**
 * 一次重锚：记下现场 → `blur()` → 隔 `IME_REANCHOR_GAP_FRAMES` 帧（依据见 `constants.ts`）→
 * `focus({ preventScroll })` → 还原光标与滚动。
 *
 * 间隔内：
 * - 在 window 捕获阶段拦下该元素的 blur / focusout / focus / focusin，各处 onBlur（/ 菜单、@ 提及、
 *   改名提交、草稿等）看不到这次转移；同时置「重锚中」标记，供岛的自动收起跳过；
 * - 用户按键：立刻把焦点还回去（keydown 捕获阶段同步完成，随后的字符照常落进输入框，不丢字，
 *   也不 `preventDefault`）；
 * - 用户按下指针、或应用代码把焦点移到了别的元素：不再抢回，并给原元素补发一次 blur / focusout，
 *   让它的 onBlur（草稿保存、改名提交）照常执行——那次失焦是真的；
 * - 页面又失焦：立刻还原，不让输入框带着「失焦」状态切到后台。
 */
import {
  IME_REANCHOR_NO_REFOCUS,
  IME_REANCHOR_OUTCOME,
  IME_REANCHOR_REPLAYED_BLUR_EVENTS,
  IME_REANCHOR_SUPPRESSED_EVENTS,
  type ImeKeyClass,
  type ImeReanchorOutcome,
} from "./constants";
import { classifyKey } from "./compositionTracker";
import { restoreEditing, snapshotEditing } from "./editableTarget";
import { afterFrames, type FrameScheduler } from "./frameScheduler";
import { setImeReanchoring } from "./reanchorFlag";

export interface ReanchorSessionResult {
  outcome: ImeReanchorOutcome;
  /** 焦点是否还回了原元素。 */
  refocused: boolean;
  /** blur 到收尾的耗时（毫秒）。 */
  gapMs: number;
  /** 间隔内按到的第一个键的类别；没按为 `null`。 */
  keyInGap: ImeKeyClass | null;
}

export interface ReanchorSessionOptions {
  win: Window;
  el: HTMLElement;
  frame: FrameScheduler;
  gapFrames: number;
  gapFallbackMs: number;
  now: () => number;
  /** 收尾时恰好回调一次。 */
  onDone: (result: ReanchorSessionResult) => void;
}

export interface ReanchorSession {
  /** 提前收尾（卸载、页面失焦）。 */
  end: (outcome: ImeReanchorOutcome) => void;
}

/** 焦点没被别人拿走：还停在 blur 后的 body（或文档没有焦点元素）。 */
function focusIsFree(doc: Document): boolean {
  const active = doc.activeElement;
  return active === null || active === doc.body || active === doc.documentElement;
}

function replayBlur(el: HTMLElement, doc: Document): void {
  const next = doc.activeElement;
  const relatedTarget = next instanceof HTMLElement && next !== doc.body ? next : null;
  for (const { type, bubbles } of IME_REANCHOR_REPLAYED_BLUR_EVENTS) {
    el.dispatchEvent(new FocusEvent(type, { bubbles, relatedTarget }));
  }
}

export function startReanchorSession(opts: ReanchorSessionOptions): ReanchorSession {
  const { win, el } = opts;
  const doc = win.document;
  const snapshot = snapshotEditing(el, win);
  const startedAt = opts.now();
  let done = false;
  let keyInGap: ImeKeyClass | null = null;
  let cancelFrames: (() => void) | null = null;
  let fallbackTimer: number | undefined;

  const swallow = (event: Event) => {
    if (event.target === el) event.stopImmediatePropagation();
  };
  const detachGapListeners = () => {
    cancelFrames?.();
    cancelFrames = null;
    if (fallbackTimer !== undefined) win.clearTimeout(fallbackTimer);
    win.removeEventListener("keydown", onKeyDown, true);
    win.removeEventListener("pointerdown", onPointerDown, true);
    win.removeEventListener("focusin", onFocusIn, true);
  };
  const finish = (outcome: ImeReanchorOutcome) => {
    if (done) return;
    done = true;
    detachGapListeners();
    const refocus = !IME_REANCHOR_NO_REFOCUS.has(outcome) && el.isConnected && focusIsFree(doc);
    if (refocus) {
      el.focus({ preventScroll: true });
      restoreEditing(el, snapshot, win);
    }
    for (const type of IME_REANCHOR_SUPPRESSED_EVENTS) {
      win.removeEventListener(type, swallow, true);
    }
    // 焦点真的离开了原元素：被拦下的那次 blur 要补给它，否则 onBlur 提交永远不会发生。
    if (!refocus && el.isConnected && doc.activeElement !== el) replayBlur(el, doc);
    setImeReanchoring(false);
    opts.onDone({ outcome, refocused: refocus, gapMs: opts.now() - startedAt, keyInGap });
  };
  function onKeyDown(event: KeyboardEvent) {
    keyInGap = classifyKey(event);
    finish(IME_REANCHOR_OUTCOME.KEY);
  }
  function onPointerDown() {
    finish(IME_REANCHOR_OUTCOME.POINTER);
  }
  function onFocusIn(event: FocusEvent) {
    if (event.target !== el) finish(IME_REANCHOR_OUTCOME.FOCUS_MOVED);
  }

  setImeReanchoring(true);
  for (const type of IME_REANCHOR_SUPPRESSED_EVENTS) {
    win.addEventListener(type, swallow, true);
  }
  win.addEventListener("keydown", onKeyDown, true);
  win.addEventListener("pointerdown", onPointerDown, true);
  win.addEventListener("focusin", onFocusIn, true);
  el.blur();
  // blur 的同步回调里可能已经收尾（如应用代码在 blur 时把焦点挪走），就不再排帧和兜底。
  if (!done) {
    cancelFrames = afterFrames(opts.frame, opts.gapFrames, () =>
      finish(IME_REANCHOR_OUTCOME.REFOCUSED),
    );
  }
  if (!done) {
    fallbackTimer = win.setTimeout(() => finish(IME_REANCHOR_OUTCOME.FALLBACK), opts.gapFallbackMs);
  }
  return { end: finish };
}
