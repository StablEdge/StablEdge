import type React from "react";
import { isMacOS } from "../../../platform/os";

/** 输入法正在处理这个按键时浏览器报的 keyCode / which（Windows 上的「Process」键）。 */
export const IME_PROCESS_KEY_CODE = 229;

const ENTER_KEY = "Enter";
/** macOS WKWebView 在输入法处理按键时可能报的 `key`（mac 分支，保护清单 §51）。 */
const IME_PROCESS_KEY = "Process";

/** 编辑区的组字标记：`compositionstart` 置位、`compositionend` 清掉（见 `ComposerEditable`）。 */
export type ComposingRef = { current: boolean };

/**
 * 刚收到 `compositionend`、还没过这一拍的编辑区（按组字标记记）。有的输入法先发
 * `compositionend` 再在同一个任务里发确认用的 Enter keydown，此时 `isComposing` 已是 false、
 * keyCode 也不是 229，只能靠这一拍的标记把它吞掉。
 */
const justEnded = new WeakMap<ComposingRef, number>();
let endToken = 0;

/**
 * 「这一拍」何时结束。macOS WKWebView 上中文输入法确认候选的 Enter keydown 可能落在
 * `compositionend` 之后的下一个任务里（早于下一帧），`setTimeout(0)` 窗口不够，延到下一帧
 * （mac 分支，保护清单 §51）；其它平台与上游一致。
 */
function scheduleEndOfTick(fn: () => void): void {
  if (isMacOS() && typeof requestAnimationFrame === "function") {
    requestAnimationFrame(() => fn());
    return;
  }
  setTimeout(fn, 0);
}

/** 组字结束：清掉组字标记，并在这一拍内继续把回车当作选词。 */
export function markCompositionEnd(composingRef: ComposingRef): void {
  composingRef.current = false;
  const token = ++endToken;
  justEnded.set(composingRef, token);
  scheduleEndOfTick(() => {
    if (justEnded.get(composingRef) === token) justEnded.delete(composingRef);
  });
}

/**
 * 这次按键是否属于输入法（组字中、输入法正在处理、或刚结束组字的同一拍）：此时回车是选词 / 上屏，
 * 不能当发送 / 保存。`isComposing` 在部分输入法下不可靠，keyCode / which 为 229 时同样视为组字。
 */
export function isComposingKey(event: React.KeyboardEvent, composingRef?: ComposingRef): boolean {
  if (event.nativeEvent.isComposing) return true;
  if (event.keyCode === IME_PROCESS_KEY_CODE || event.which === IME_PROCESS_KEY_CODE) return true;
  if (isMacOS() && event.key === IME_PROCESS_KEY) return true;
  if (!composingRef) return false;
  return composingRef.current || justEnded.has(composingRef);
}

/**
 * macOS：组字刚结束（`isComposing` 已是 false、这一拍的标记还在）的确认 Enter 不拦的话，
 * contentEditable 会多插一个换行。组字进行中的 Enter 交给输入法，不能拦。
 * 只在 {@link isComposingKey} 为真时调用；其它平台不做任何事（mac 分支，保护清单 §51）。
 */
export function swallowImeConfirmEnter(
  event: React.KeyboardEvent,
  composingRef?: ComposingRef,
): void {
  if (!isMacOS() || !composingRef) return;
  if (event.key !== ENTER_KEY || event.nativeEvent.isComposing) return;
  if (composingRef.current || justEnded.has(composingRef)) event.preventDefault();
}

/**
 * 触发发送 / 保存的回车：Enter（含 Ctrl/⌘+Enter），不带 Shift，且不在组字中。
 * 对话输入框里所有「回车发送」都走这一个判定。
 */
export function isSubmitEnter(event: React.KeyboardEvent, composingRef?: ComposingRef): boolean {
  return event.key === ENTER_KEY && !event.shiftKey && !isComposingKey(event, composingRef);
}

/**
 * 发送键带 Ctrl / ⌘：主输入框在生成中据此「排队后立即插话」，空闲时与 Enter 相同（0046）。
 * 只在 {@link isSubmitEnter} 为真之后读。
 */
export function hasSubmitModifier(event: React.KeyboardEvent): boolean {
  return event.ctrlKey || event.metaKey;
}
