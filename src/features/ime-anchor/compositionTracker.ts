/**
 * 跟踪「是否正在组字」：组字中不打断（blur 会让输入法丢掉正在拼的字）。
 *
 * 判定组字中的信号：`compositionstart` 之后、`compositionend` 之前；或刚来了一个输入法正在处理的
 * 按键（`isComposing` / keyCode 229，`compositionstart` 紧随其后，先占住免得夹在两者之间 blur）。
 *
 * `compositionend` 可能丢（切走时正在组字、输入法被强制关闭），标记卡死会让之后每次重锚都被推迟
 * （报告 R4）。兜底按事件而不是按时间：
 * - 来了一个 `isComposing === false` 且不是 229 的 keydown：Chromium 的 `isComposing` 取自渲染进程
 *   是否真有组字，它为假就说明组字早已结束；
 * - 来了一个 `isComposing === false` 的 input：输入法已直接上屏；
 * - 页面失焦：由护栏调用 {@link CompositionTracker.reset}（组字不会跨过一次失焦）。
 */
import {
  IME_COMPOSITION_SETTLE,
  IME_KEY_CLASS,
  IME_PROCESS_KEY_CODE,
  type ImeCompositionSettle,
  type ImeKeyClass,
} from "./constants";

export interface CompositionTracker {
  active: () => boolean;
  /** 静默清掉标记（不回调）：页面失焦时用。 */
  reset: () => void;
  dispose: () => void;
}

/** 这个按键是否正由输入法处理（组字中，或输入法即将开始组字）。 */
export function isImeKeyEvent(event: KeyboardEvent): boolean {
  return event.isComposing || event.keyCode === IME_PROCESS_KEY_CODE;
}

/** 按键分类，供取证日志判断「间隔内按键是否可能冒出英文字母」。 */
export function classifyKey(event: KeyboardEvent): ImeKeyClass {
  if (isImeKeyEvent(event)) return IME_KEY_CLASS.IME;
  const chord = event.ctrlKey || event.metaKey || event.altKey;
  if (!chord && event.key.length === 1) return IME_KEY_CLASS.PRINTABLE;
  return IME_KEY_CLASS.OTHER;
}

function isSettledInput(event: Event): boolean {
  return "isComposing" in event && event.isComposing === false;
}

/** 在 window 捕获阶段跟踪组字；组字结束（含兜底判定）时回调 `onSettled`。 */
export function trackComposition(
  win: Window,
  onSettled: (cause: ImeCompositionSettle) => void,
): CompositionTracker {
  let composing = false;

  const settleStale = (cause: ImeCompositionSettle) => {
    if (!composing) return;
    composing = false;
    onSettled(cause);
  };
  const onStart = () => {
    composing = true;
  };
  const onEnd = () => {
    composing = false;
    onSettled(IME_COMPOSITION_SETTLE.END);
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (isImeKeyEvent(event)) {
      composing = true;
      return;
    }
    settleStale(IME_COMPOSITION_SETTLE.STALE_KEYDOWN);
  };
  const onInput = (event: Event) => {
    if (isSettledInput(event)) settleStale(IME_COMPOSITION_SETTLE.STALE_INPUT);
  };

  win.addEventListener("compositionstart", onStart, true);
  win.addEventListener("compositionend", onEnd, true);
  win.addEventListener("keydown", onKeyDown, true);
  win.addEventListener("input", onInput, true);

  return {
    active: () => composing,
    reset: () => {
      composing = false;
    },
    dispose: () => {
      win.removeEventListener("compositionstart", onStart, true);
      win.removeEventListener("compositionend", onEnd, true);
      win.removeEventListener("keydown", onKeyDown, true);
      win.removeEventListener("input", onInput, true);
    },
  };
}
